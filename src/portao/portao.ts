import { once } from 'node:events';
import http, { type IncomingHttpHeaders, type IncomingMessage, type OutgoingHttpHeaders, type ServerResponse } from 'node:http';
import https from 'node:https';
import type { Socket } from 'node:net';
import { buffer } from 'node:stream/consumers';
import { comLimite } from '../com-limite.js';
import { lerCorpo } from '../corpo-do-pedido.js';
import { eObjeto } from '../json.js';
import { Livro } from './livro.js';
import { motivoDaRecusa } from './regras.js';
import { ContadorDeUso } from './uso.js';

export interface ContaDaSala { modelo: string; tetoUsd: number; gastoUsd: number; chave: string }

export interface DependenciasDoPortao {
  sala: (id: string) => Promise<ContaDaSala | undefined>; // `undefined` se ela já foi encerrada
  registrarGasto: (salaId: string, usd: number) => Promise<void>;
  destino?: string;
  esperaParaRegravarMs?: number; // a inicial, quando o banco falha
}

export interface SaldoDaSala { tetoUsd: number; gastoUsd: number }

export interface Portao {
  /** Passa a atender o que a sala mandar por esta conexão, que é quem diz de que sala é. */
  receber(socket: Socket, salaId: string): void;
  /** O gasto inclui o que ainda não pôde ser gravado. */
  conta(salaId: string): Promise<SaldoDaSala | undefined>;
  /** O mesmo, depois de esperar, por um prazo curto, as chamadas da sala que ainda estão terminando. */
  fecharConta(salaId: string, prazoMs?: number): Promise<SaldoDaSala | undefined>;
  fechar(): void;
}

const DESTINO = 'https://api.anthropic.com';
const MENSAGENS = '/v1/messages';
const CAMINHOS = [MENSAGENS, `${MENSAGENS}/count_tokens`];
const LIMITE_DO_CORPO = 32 * 1024 * 1024; // o da própria Anthropic
const PRAZO_DO_CORPO_MS = 60_000;
const PRAZO_DO_SILENCIO_MS = 15 * 60_000; // sem streaming, a resposta longa só chega no fim
const PRAZO_DO_USO_MS = 30_000; // da interrompida, até a Anthropic dizer o que a entrada custou
const PRAZO_DO_FECHAMENTO_MS = 5000;

const DA_CONEXAO = [
  'connection', 'keep-alive', 'proxy-connection', 'proxy-authenticate', 'proxy-authorization', 'te', 'trailer',
  'transfer-encoding', 'upgrade', 'expect', 'host', 'content-length', 'content-encoding',
];
const CREDENCIAIS = ['authorization', 'x-api-key', 'accept-encoding'];

/**
 * Por onde o agente das salas fala com a Anthropic. A chave só entra aqui, e o gasto é contado aqui. Qualquer processo
 * da VM alcança o portão, inclusive a aplicação: nada do que chega é confiável, e o pior que se consegue é gastar o
 * teto da própria sala.
 */
export function criarPortao(d: DependenciasDoPortao): Portao {
  const destino = d.destino ?? DESTINO;
  const { request } = destino.startsWith('https:') ? https : http;
  const livro = new Livro(d.registrarGasto, d.esperaParaRegravarMs);
  const salas = new Map<Socket, string>(); // as conexões abertas
  const emAndamento = new Map<string, Set<Promise<void>>>();

  const ler = (salaId: string) => livro.ler(salaId, () => d.sala(salaId));

  async function atender(req: IncomingMessage, res: ServerResponse, salaId: string): Promise<void> {
    const prazo = setTimeout(() => req.destroy(), PRAZO_DO_CORPO_MS);
    const corpo = await lerCorpo(req, LIMITE_DO_CORPO).finally(() => clearTimeout(prazo));
    const caminho = req.url!.replace(/\?.*$/s, '');
    if (req.method !== 'POST' || !CAMINHOS.includes(caminho)) return recusar(res, 404, 'not_found_error', 'Não encontrado.');
    if (corpo === undefined) return recusar(res, 413, 'request_too_large', 'O pedido passa de 32 MB.');
    const dados = lerObjeto(corpo);
    if (!dados) return recusar(res, 400, 'invalid_request_error', 'O corpo não é um objeto JSON.');

    const conta = await ler(salaId);
    if (!conta) return recusar(res, 403, 'permission_error', 'Esta sala foi encerrada.');
    const motivo = motivoDaRecusa(dados, req.headers, conta.modelo);
    if (motivo) return recusar(res, 403, 'permission_error', motivo);
    if (conta.gastoUsd >= conta.tetoUsd) {
      return recusar(res, 402, 'billing_error', 'O limite de uso desta sala foi atingido.', { 'x-portao': 'teto', 'x-should-retry': 'false' });
    }
    if (res.destroyed) return;
    await repassar(req, res, dados, salaId, conta.chave, caminho === MENSAGENS);
  }

  async function repassar(
    req: IncomingMessage, res: ServerResponse, dados: Record<string, unknown>, salaId: string, chave: string, cobrada: boolean,
  ): Promise<void> {
    // Escrito de novo a partir do que foi conferido: uma chave repetida no JSON original poderia dizer outra coisa.
    const corpo = JSON.stringify(dados);
    const pedido = request(destino + req.url, {
      method: 'POST',
      timeout: PRAZO_DO_SILENCIO_MS,
      headers: {
        ...semOsDaConexao(req.headers, CREDENCIAIS),
        'x-api-key': chave, 'accept-encoding': 'identity', 'content-length': Buffer.byteLength(corpo),
      },
    });
    pedido.on('error', () => {}); // quem espera a resposta, ou a lê, recebe a falha
    pedido.on('timeout', () => pedido.destroy(new Error('a Anthropic parou de responder')));
    const contador = new ContadorDeUso(String(dados.model));
    res.once('close', () => {
      if (res.writableFinished) return;
      if (!cobrada || contador.comecou) return void pedido.destroy();
      // A entrada já foi enviada, e só a resposta diz o que ela custou. Sem streaming, isso vem no fim.
      if (dados.stream === true) setTimeout(() => pedido.destroy(), PRAZO_DO_USO_MS).unref();
    });
    pedido.end(corpo);

    let resposta: IncomingMessage;
    try {
      [resposta] = (await once(pedido, 'response')) as [IncomingMessage];
    } catch (erro) {
      if (res.destroyed) return;
      console.error('Sala %s: não foi possível falar com a Anthropic: %s', salaId, limpar(mensagemDe(erro), chave));
      return recusar(res, 502, 'api_error', 'Não foi possível falar com a Anthropic.');
    }
    const status = resposta.statusCode!;
    const cabecalhos = { ...semOsDaConexao(resposta.headers, ['set-cookie'], chave), connection: 'close' };
    const emFluxo = String(resposta.headers['content-type']).startsWith('text/event-stream');
    if (status === 200 && cobrada && emFluxo) {
      res.writeHead(status, cabecalhos).flushHeaders();
      return repassarFluxo(resposta, res, contador, salaId);
    }
    const inteira = await buffer(resposta);
    if (status === 200 && cobrada) {
      contador.mensagem(lerObjeto(inteira.toString()) ?? {});
      conferir(contador, salaId);
      await livro.somar(salaId, contador.totalUsd());
    }
    if (res.destroyed) return;
    const limpa = Buffer.from(limpar(inteira.toString(), chave));
    res.writeHead(status, { ...cabecalhos, 'content-length': limpa.length }).end(limpa);
  }

  /** Entrega cada evento assim que ele chega inteiro, menos o último, que espera a conta ser gravada. */
  async function repassarFluxo(resposta: IncomingMessage, res: ServerResponse, contador: ContadorDeUso, salaId: string): Promise<void> {
    let somado = 0;
    const acertar = async (usd: number) => {
      const falta = usd - somado;
      if (falta <= 0) return;
      somado = usd;
      await livro.somar(salaId, falta);
    };
    let resto = Buffer.alloc(0);
    let caiu = false;
    try {
      for await (const pedaco of resposta as AsyncIterable<Buffer>) {
        resto = Buffer.concat([resto, pedaco]);
        for (let fim = fimDoEvento(resto); fim > 0; fim = fimDoEvento(resto)) {
          const bloco = resto.subarray(0, fim);
          resto = resto.subarray(fim);
          const evento = lerEvento(bloco.toString());
          if (evento) contador.evento(evento);
          // Já no começo: se a plataforma cair durante a resposta, a parte maior da conta não se perde.
          if (evento?.type === 'message_start') void acertar(contador.entradaUsd());
          if (evento?.type === 'message_stop') await acertar(contador.totalUsd());
          if (res.destroyed) {
            if (contador.comecou) return; // sair do laço cancela a chamada; o `finally` acerta a conta
          } else if (!res.write(bloco)) await escoar(res);
        }
      }
    } catch {
      caiu = true;
    } finally {
      conferir(contador, salaId);
      await acertar(contador.totalUsd());
    }
    if (caiu) res.destroy(); // a sala precisa perceber que a resposta não veio inteira
    else res.end(resto);
  }

  const servidor = http.createServer({
    // As conexões ficam abertas à espera de uma chamada, e o Node derrubaria as paradas.
    headersTimeout: 0, requestTimeout: 0,
  }, (req, res) => {
    const salaId = salas.get(req.socket)!;
    res.on('error', () => {});
    const chamada = atender(req, res, salaId).catch((erro: unknown) => {
      if (res.destroyed) return;
      console.error('Falha no portão da sala %s: %s', salaId, mensagemDe(erro));
      if (res.headersSent) res.destroy();
      else recusar(res, 503, 'api_error', 'A plataforma não pôde atender agora.');
    });
    const chamadas = emAndamento.get(salaId) ?? new Set();
    emAndamento.set(salaId, chamadas.add(chamada));
    void chamada.then(() => {
      chamadas.delete(chamada);
      if (chamadas.size === 0) emAndamento.delete(salaId);
    });
  });

  async function conta(salaId: string): Promise<SaldoDaSala | undefined> {
    const lida = await ler(salaId);
    return lida && { tetoUsd: lida.tetoUsd, gastoUsd: lida.gastoUsd };
  }

  return {
    receber(socket, salaId) {
      salas.set(socket, salaId);
      socket.on('error', () => {}).once('close', () => salas.delete(socket));
      servidor.emit('connection', socket);
    },
    conta,
    async fecharConta(salaId, prazoMs = PRAZO_DO_FECHAMENTO_MS) {
      await comLimite<unknown>(prazoMs, () => Promise.all(emAndamento.get(salaId) ?? []), () => undefined);
      return conta(salaId);
    },
    fechar() {
      for (const socket of salas.keys()) socket.destroy();
    },
  };
}

function conferir(contador: ContadorDeUso, salaId: string): void {
  const semPreco = contador.modeloSemPreco();
  if (semPreco) {
    console.warn('Sala %s: o modelo "%s" não está na tabela de preços, e foi cobrado pelo mais caro dela.', salaId, semPreco);
  }
  if (!contador.comecou) console.warn('Sala %s: uma resposta da Anthropic veio sem o uso, e não foi cobrada.', salaId);
}

/** No formato de erro da Anthropic, que é o que o SDK entende. */
function recusar(res: ServerResponse, status: number, type: string, message: string, cabecalhos: OutgoingHttpHeaders = {}): void {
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

/** Espera a sala ler o que já foi escrito, ou desistir. */
function escoar(res: ServerResponse): Promise<void> {
  return new Promise((resolver) => {
    const seguir = () => {
      res.off('drain', seguir).off('close', seguir);
      resolver();
    };
    res.on('drain', seguir).on('close', seguir);
  });
}

const mensagemDe = (erro: unknown) => (erro instanceof Error ? erro.message : String(erro));
