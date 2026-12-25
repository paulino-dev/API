import { once } from 'node:events';
import http, { type IncomingHttpHeaders, type IncomingMessage, type OutgoingHttpHeaders, type ServerResponse } from 'node:http';
import https from 'node:https';
import { buffer } from 'node:stream/consumers';
import { eObjeto } from '../json.js';
import { custoMaximoUsd, custoProvavelUsd, type CorpoPronto } from './corpo.ts';
import type { Prazos } from './portao.js';
import { ContadorDeUso } from './uso.js';

export interface DadosDaChamada extends Omit<CorpoPronto, 'corpo'> {
  corpo?: Uint8Array; // some daqui quando é entregue ao envio
  salaId: string;
  url: string;
  cabecalhos: IncomingHttpHeaders;
  chave: string;
  cobrada: boolean;
  prazos: Prazos;
  gravar: (usd: number) => Promise<void>; // soma ao gasto da sala; negativo corrige uma estimativa
  aoEnviar: () => void;
  aoContarEntrada: () => void;
}

const LIMITE_SEM_LER = 1024 * 1024; // do que a sala ainda não leu, antes de o prazo dela começar
const MAXIMO_SEM_LER = 8 * LIMITE_SEM_LER;
const ESTIMATIVA_DO_PENSAMENTO = 'thinking-token-count-2026-05-13'; // o cabeçalho beta que a traz

const DA_CONEXAO = [
  'connection', 'keep-alive', 'proxy-connection', 'proxy-authenticate', 'proxy-authorization', 'te', 'trailer',
  'transfer-encoding', 'upgrade', 'expect', 'host', 'content-length', 'content-encoding',
];
const CREDENCIAIS = ['authorization', 'x-api-key', 'accept-encoding'];

/** Uma chamada à Anthropic: leva o pedido, traz a resposta e conta o que ela custou, mesmo que a sala desista. */
export class Chamada {
  private readonly contador: ContadorDeUso;
  private pedido?: http.ClientRequest;
  private resposta?: IncomingMessage;
  private somado = 0;
  private abandonada = false;
  private cortada?: { motivo: string; entrada: 'máxima' | 'provável' }; // sem dizer o que custou
  private readonly esperas: { leitura?: NodeJS.Timeout; uso?: NodeJS.Timeout } = {};

  constructor(private readonly d: DadosDaChamada, private readonly res: ServerResponse) {
    this.contador = new ContadorDeUso(d.modelo, d.maiorSaida);
  }

  /** Termina com a conta fechada. */
  async levar(): Promise<void> {
    const { d, res } = this;
    const pedido = (this.pedido = this.abrirPedido());
    pedido.on('error', () => {}); // quem espera a resposta, ou a lê, recebe a falha
    pedido.on('timeout', () => this.cancelar('a Anthropic parou de responder', 'máxima'));
    pedido.once('finish', () => {
      d.aoEnviar();
      if (!d.emFluxo) this.contador.marcar();
    }).once('close', d.aoEnviar);
    if (res.destroyed) return void pedido.destroy();
    res.once('close', () => !res.writableFinished && this.abandonar());
    this.enviarCorpo(pedido);

    try {
      const [resposta] = (await once(pedido, 'response')) as [IncomingMessage];
      this.resposta = resposta;
      await this.receber(resposta);
    } catch (erro) {
      // Sem streaming, ela pode ter gerado tudo antes de a conexão cair.
      if (!d.emFluxo && !this.resposta && pedido.writableFinished) this.cortada ??= { motivo: 'a conexão caiu', entrada: 'provável' };
      if (res.destroyed) return;
      console.error('Sala %s: não foi possível falar com a Anthropic: %s', d.salaId, limpar(mensagemDe(erro), d.chave));
      if (res.headersSent) res.destroy(); // a sala precisa perceber que a resposta não veio inteira
      else recusar(res, 502, 'api_error', 'Não foi possível falar com a Anthropic.');
    } finally {
      for (const espera of Object.values(this.esperas)) clearTimeout(espera);
      await this.fecharConta();
    }
  }

  private abrirPedido(): http.ClientRequest {
    const { d } = this;
    const beta = d.cabecalhos['anthropic-beta'];
    const betas = [beta ?? []].flat().join(',');
    const { request } = d.url.startsWith('https:') ? https : http;
    return request(d.url, {
      method: 'POST',
      timeout: d.prazos.silencioMs,
      headers: {
        ...semOsDaConexao(d.cabecalhos, CREDENCIAIS),
        'x-api-key': d.chave, 'accept-encoding': 'identity', 'content-length': d.corpo!.length,
        // Sem ela, quem interrompe um pensamento não deixa saber quanto ele custou.
        ...(d.cobrada && !betas.includes(ESTIMATIVA_DO_PENSAMENTO) && {
          'anthropic-beta': betas ? `${betas},${ESTIMATIVA_DO_PENSAMENTO}` : ESTIMATIVA_DO_PENSAMENTO,
        }),
      },
    });
  }

  /** Fora de `levar`, como `abrirPedido`: suspensa até o fim da resposta, ela guardaria o corpo na memória. */
  private enviarCorpo(pedido: http.ClientRequest): void {
    const { corpo } = this.d;
    this.d.corpo = undefined;
    pedido.end(corpo);
  }

  /** A sala não quer mais a resposta. O que ela já custou ainda precisa ser conhecido. */
  abandonar(): void {
    if (this.abandonada) return;
    this.abandonada = true;
    this.res.destroy();
    const { cobrada, emFluxo, prazos } = this.d;
    if (!cobrada) return void this.pedido?.destroy();
    // A entrada já foi enviada, e só a resposta diz o que ela custou. Sem streaming, isso vem no fim.
    if (emFluxo) this.esperas.uso = setTimeout(() => this.cancelar('ela não começou a responder', 'máxima'), prazos.usoMs);
    this.cancelarSePuder();
  }

  /** Não espera mais nada. Se nem o custo da entrada se sabe, ele é estimado. */
  cancelar(motivo: string, entrada: 'máxima' | 'provável'): void {
    this.cortada ??= { motivo, entrada };
    this.pedido?.destroy();
  }

  private cancelarSePuder(): void {
    if (this.contador.comecou && this.resposta!.readableLength === 0) this.pedido!.destroy(); // o que já chegou também conta
  }

  private async receber(resposta: IncomingMessage): Promise<void> {
    const { res, d } = this;
    const status = resposta.statusCode!;
    const cabecalhos = { ...semOsDaConexao(resposta.headers, ['set-cookie'], d.chave), connection: 'close' };
    const contar = status === 200 && d.cobrada;
    if (contar && String(resposta.headers['content-type']).startsWith('text/event-stream')) {
      if (!res.destroyed) res.writeHead(status, cabecalhos).flushHeaders();
      return this.receberFluxo(resposta);
    }
    const inteira = await buffer(resposta).catch((erro: unknown) => {
      if (contar) this.cortada ??= { motivo: 'a resposta não veio inteira', entrada: 'provável' };
      throw erro;
    });
    if (contar) {
      this.contador.mensagem(lerObjeto(inteira.toString()) ?? {});
      if (!this.contador.comecou) this.avisarSemUso();
      await this.acertar(this.contador.totalUsd());
    }
    if (res.destroyed) return;
    const limpa = Buffer.from(limpar(inteira.toString(), d.chave));
    res.writeHead(status, { ...cabecalhos, 'content-length': limpa.length }).end(limpa);
  }

  /**
   * Entrega cada evento assim que ele chega inteiro, menos o último, que espera a conta ser gravada. A leitura não
   * espera a sala: o que ficasse parado no caminho não seria contado se ela desistisse.
   */
  private async receberFluxo(resposta: IncomingMessage): Promise<void> {
    const { contador, d } = this;
    let parcialEm = performance.now();
    let resto = Buffer.alloc(0);
    for await (const pedaco of resposta as AsyncIterable<Buffer>) {
      resto = Buffer.concat([resto, pedaco]);
      for (let fim = fimDoEvento(resto); fim > 0; fim = fimDoEvento(resto)) {
        const bloco = resto.subarray(0, fim);
        resto = resto.subarray(fim);
        const evento = lerEvento(bloco.toString());
        if (evento) contador.evento(evento);
        // Se a plataforma cair durante a resposta, só se perde o que veio depois da última parcial.
        if (evento?.type === 'message_start') {
          void this.acertar(contador.entradaUsd()).then(d.aoContarEntrada);
        } else if (evento?.type === 'message_stop') await this.acertar(contador.totalUsd());
        else if (performance.now() - parcialEm >= d.prazos.parcialMs) {
          parcialEm = performance.now();
          void this.acertar(contador.totalUsd());
        }
        this.entregar(bloco);
      }
      if (this.abandonada) this.cancelarSePuder();
    }
    if (!contador.comecou) this.avisarSemUso();
    await this.acertar(contador.totalUsd());
    this.entregar(resto);
    this.res.end();
  }

  private entregar(bloco: Buffer): void {
    const { res, d } = this;
    if (res.destroyed) return;
    res.write(bloco.includes(d.chave) ? Buffer.from(limpar(bloco.toString('latin1'), d.chave), 'latin1') : bloco);
    if (res.writableLength <= LIMITE_SEM_LER) return;
    if (res.writableLength > MAXIMO_SEM_LER) return void res.destroy();
    this.esperas.leitura ??= setTimeout(() => {
      this.esperas.leitura = undefined;
      if (res.writableLength > LIMITE_SEM_LER) res.destroy();
    }, d.prazos.leituraMs);
  }

  /** Até `usd`, contando o que já foi somado: assim o total termina no valor real, mesmo depois de uma parcial maior. */
  private async acertar(usd: number): Promise<void> {
    const falta = usd - this.somado;
    this.somado = usd;
    await this.d.gravar(falta);
  }

  private async fecharConta(): Promise<void> {
    const { contador, cortada, d } = this;
    if (!d.cobrada) return;
    const semPreco = contador.modeloSemPreco();
    if (semPreco) {
      console.warn('Sala %s: o modelo "%s" não está na tabela de preços, e foi cobrado pelo mais caro dela.', d.salaId, semPreco);
    }
    if (contador.comecou) return this.acertar(contador.totalUsd());
    const recusada = this.resposta !== undefined && this.resposta.statusCode !== 200;
    if (!cortada || recusada) return this.acertar(0);
    const custar = cortada.entrada === 'máxima' ? custoMaximoUsd : custoProvavelUsd;
    const total = custar(d.modelo, cortada.entrada === 'máxima' ? d.entradaMaxima : d.entradaProvavel, contador.saida());
    console.warn('Sala %s: chamada cortada (%s). O custo foi estimado, com a entrada %s: US$ %s.', d.salaId, cortada.motivo, cortada.entrada, total.toFixed(6));
    return this.acertar(total);
  }

  private avisarSemUso(): void {
    console.warn('Sala %s: uma resposta da Anthropic veio sem o uso, e não foi cobrada.', this.d.salaId);
  }
}

/** No formato de erro da Anthropic, que é o que o SDK entende. */
export function recusar(res: ServerResponse, status: number, type: string, message: string, cabecalhos: OutgoingHttpHeaders = {}): void {
  if (res.destroyed) return;
  res.writeHead(status, { 'content-type': 'application/json', connection: 'close', ...cabecalhos });
  res.end(JSON.stringify({ type: 'error', error: { type, message } }));
}

function semOsDaConexao(cabecalhos: IncomingHttpHeaders, outros: string[], segredo = ''): OutgoingHttpHeaders {
  const citados = String(cabecalhos.connection ?? '').toLowerCase().split(',').map((nome) => nome.trim());
  const fora = new Set([...DA_CONEXAO, ...citados, ...outros]);
  return Object.fromEntries(Object.entries(cabecalhos).flatMap(([nome, valor]) =>
    fora.has(nome) || valor === undefined ? [] : [[nome, typeof valor === 'string' ? limpar(valor, segredo) : valor]]));
}

function limpar(texto: string, segredo: string): string {
  return segredo ? texto.replaceAll(segredo, '[removido]') : texto;
}

/** Onde termina o primeiro evento inteiro, contando a linha vazia que o fecha, ou 0. */
function fimDoEvento(dados: Buffer): number {
  const fins = [['\n\n', 2], ['\n\r\n', 3]] as const;
  const achados = fins.map(([marca, tamanho]) => dados.indexOf(marca) + tamanho).filter((fim, i) => fim >= fins[i]![1]);
  return achados.length > 0 ? Math.min(...achados) : 0;
}

function lerEvento(bloco: string): Record<string, unknown> | undefined {
  const dados = bloco.split(/\r?\n/).flatMap((linha) => (linha.startsWith('data:') ? [linha.slice(5)] : []));
  return lerObjeto(dados.join('\n'));
}

function lerObjeto(texto: string): Record<string, unknown> | undefined {
  try {
    const dados: unknown = JSON.parse(texto);
    return eObjeto(dados) ? dados : undefined;
  } catch {
    return undefined;
  }
}

export const mensagemDe = (erro: unknown) => (erro instanceof Error ? erro.message : String(erro));
