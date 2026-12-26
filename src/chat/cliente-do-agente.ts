import { createHmac } from 'node:crypto';
import { request, type RequestOptions } from 'node:http';
import { setTimeout as esperar } from 'node:timers/promises';
import { conferirDesfecho, type DesfechoDoPreparo } from '../../agente/src/entrega.ts';
import type { Momento } from '../../agente/src/imagens.ts';
import { LIMITES_DOS_PONTOS } from '../../agente/src/pontos.ts';
import type { Anotacao, Atividade, Evento, OperacaoDePonto, Situacao } from '../../agente/src/protocolo.ts';
import type { ExtrasDoPedido } from '../../agente/src/servidor.ts';
import { eNumero } from '../conhecimento/filtro.js';
import { eObjeto } from '../json.js';
import type { Endereco } from '../salas/gerente.js';

export type RespostaDoPedido = 'aceito' | 'ocupado' | 'teto' | 'indisponivel';

export interface PrazosDoCliente {
  respostaMs: number;
  silencioMs: number; // o serviço manda uma linha vazia a cada 15 s
  esperaInicialMs: number;
  esperaMaximaMs: number;
}

export interface Acompanhamento {
  ultimo(): number; // o `n` de onde retomar
  receber(evento: Evento): void;
  aoMudarConexao(conectado: boolean): void; // começa desconectado
}

const PRAZOS: PrazosDoCliente = {
  respostaMs: 10_000, silencioMs: 40_000, esperaInicialMs: 1000, esperaMaximaMs: 10_000,
};
const PRAZO_DA_SAUDE_MS = 2000;
const LIMITE_DA_LINHA = 4 * 1024 * 1024;
const LIMITE_DAS_LINHAS = 1024 * 1024; // anotações ou operações de uma vez, em bytes
const LIMITE_DO_DESFECHO = 1024 * 1024; // em bytes; a receita tem até 500 KB
const LINHAS_POR_VEZ = 50;

const SITUACOES: Record<Situacao, true> = { concluido: true, interrompido: true, falhou: true, teto: true };
const ATIVIDADES: Record<Atividade, true> = {
  pensando: true, alterando: true, publicando: true, conferindo: true, desfazendo: true, voltando: true,
};

type Campos = Record<string, unknown>;
const eTexto = (valor: unknown) => typeof valor === 'string';
const eUmDe = (opcoes: object, valor: unknown) => typeof valor === 'string' && Object.hasOwn(opcoes, valor);
const eGuardado = ({ n, quando }: Campos) => Number.isSafeInteger(n) && (n as number) > 0 && eTexto(quando);

const VALIDACOES: Record<Evento['tipo'], (evento: Campos) => boolean> = {
  pedido: (e) => eGuardado(e) && eTexto(e.texto) && (e.autor === undefined || eTexto(e.autor)),
  resposta: (e) => eGuardado(e) && eTexto(e.texto),
  publicada: eGuardado,
  desfeita: eGuardado,
  fim: (e) =>
    eGuardado(e) && eUmDe(SITUACOES, e.situacao) && (e.aviso === undefined || eTexto(e.aviso)) &&
    [e.custoUsd, e.custoDaSalaUsd, e.duracaoMs].every(Number.isFinite),
  parcial: (e) => e.n === undefined && eTexto(e.texto),
  atividade: (e) => e.n === undefined && eUmDe(ATIVIDADES, e.atividade),
  entrar: (e) => e.n === undefined && eTexto(e.perfil),
  pontos: (e) => e.n === undefined,
};

/** O agente respondeu, e pedir de novo não adiantaria. */
export class RespostaInvalida extends Error {}

/** Sai sempre igual para a mesma sala: a plataforma pode reiniciar sem guardar os tokens. */
export function tokenDoAgente(segredo: Buffer, salaId: string): string {
  return createHmac('sha256', segredo).update(`agente:${salaId}`).digest('hex');
}

/** Fala com o serviço do agente de uma sala. O que vem de lá não é confiável: a VM é do agente. */
export class ClienteDoAgente {
  private readonly prazos: PrazosDoCliente;

  constructor(private readonly endereco: Endereco, private readonly token: string, prazos: Partial<PrazosDoCliente> = {}) {
    this.prazos = { ...PRAZOS, ...prazos };
  }

  async pedir(texto: string, saldoUsd: number, extras: ExtrasDoPedido = {}): Promise<RespostaDoPedido> {
    const status = await this.solicitar('POST', '/pedidos', this.prazos.respostaMs, JSON.stringify({ texto, saldoUsd, ...extras }));
    if (status === 202) return 'aceito';
    if (status === 409) return 'ocupado';
    return status === 402 ? 'teto' : 'indisponivel';
  }

  async interromper(): Promise<void> {
    const status = await this.solicitar('POST', '/interromper', this.prazos.respostaMs);
    if (status !== 204) throw new Error('O serviço do agente não confirmou a interrupção.');
  }

  async responde(): Promise<boolean> {
    return (await this.solicitar('GET', '/saude', Math.min(PRAZO_DA_SAUDE_MS, this.prazos.respostaMs))) === 200;
  }

  /** As primeiras com `n` maior que `desde`, em ordem; o conteúdo não foi conferido. Lança, sem citar o que veio, se a resposta não servir. */
  anotacoes(desde: number, desistir?: AbortSignal): Promise<Anotacao[]> {
    return this.numeradas('/anotacoes', 'anotações', desde, desistir);
  }

  /** Como `anotacoes`, do que aconteceu com as mudanças e os pontos. */
  pontos(desde: number, desistir?: AbortSignal): Promise<OperacaoDePonto[]> {
    return this.numeradas('/pontos', 'operações dos pontos', desde, desistir);
  }

  /** `undefined` se não há imagem que sirva; não se sabe se é mesmo uma. Lança se a falha puder ser passageira. */
  async imagem(mudanca: number, tela: number, momento: Momento, desistir?: AbortSignal): Promise<Buffer | undefined> {
    try {
      const caminho = `/imagens?mudanca=${mudanca}&tela=${tela}&momento=${momento}`;
      const { status, corpo } = await this.baixar(caminho, LIMITES_DOS_PONTOS.bytesDaImagem, desistir);
      if (status === 200) return corpo;
      if (status === 404) return undefined;
      throw new Error(`O serviço do agente respondeu ${status} ao pedido de uma imagem.`);
    } catch (erro) {
      if (erro instanceof RespostaInvalida) return undefined; // passou do limite
      throw erro;
    }
  }

  /**
   * Como terminou o último pedido do preparo, já conferido; `null` se ele não disse. Lança `RespostaInvalida`, com o motivo e sem o
   * conteúdo, se o que veio não servir. O filtro da VM não garante que os textos vêm sem segredos, porque nela o agente é root e
   * pode forjar o arquivo: quem chama os oculta antes de guardar ou mostrar.
   */
  async desfecho(desistir?: AbortSignal): Promise<DesfechoDoPreparo | null> {
    const { status, corpo } = await this.baixar('/desfecho', LIMITE_DO_DESFECHO, desistir);
    if (status !== 200) throw new Error(`O serviço do agente respondeu ${status} ao pedido do desfecho.`);
    const dados = lerJson(corpo.toString());
    if (dados === undefined) throw new RespostaInvalida('O serviço do agente mandou o desfecho num formato inválido.');
    if (dados === null) return null;
    try {
      return conferirDesfecho(dados);
    } catch (erro) {
      throw new RespostaInvalida((erro as Error).message);
    }
  }

  private async numeradas<T extends { n: number }>(rota: string, quais: string, desde: number, desistir?: AbortSignal): Promise<T[]> {
    const { status, corpo } = await this.baixar(`${rota}?desde=${desde}`, LIMITE_DAS_LINHAS, desistir);
    if (status === 404) return []; // a sala é de antes delas
    if (status !== 200) throw new Error(`O serviço do agente respondeu ${status} ao pedido das ${quais}.`);
    const dados = lerJson(corpo.toString());
    if (!Array.isArray(dados)) throw new RespostaInvalida(`O serviço do agente mandou ${quais} num formato inválido.`);
    const numeradas = dados.filter((item): item is T => eObjeto(item) && eNumero(item.n));
    if (numeradas.length < dados.length) console.error(`O serviço do agente mandou ${quais} sem número válido, que foram ignoradas.`);
    // O cursor passa a ser o maior número recebido: as que ficam para a próxima vez têm de ser as últimas.
    return numeradas.filter(({ n }) => n > desde).sort((a, b) => a.n - b.n).slice(0, LINHAS_POR_VEZ);
  }

  /** Recebe os eventos, reconectando sempre que a conexão cai, até a função devolvida ser chamada. */
  acompanhar(acompanhamento: Acompanhamento): () => void {
    const parada = new AbortController();
    void this.manterConexao(acompanhamento, parada.signal);
    return () => parada.abort();
  }

  private async manterConexao(a: Acompanhamento, parada: AbortSignal): Promise<void> {
    let espera = this.prazos.esperaInicialMs;
    while (!parada.aborted) {
      let conectou = false;
      await this.lerEventos(a, parada, () => {
        conectou = true;
        a.aoMudarConexao(true);
      });
      if (parada.aborted) return;
      if (conectou) {
        espera = this.prazos.esperaInicialMs;
        a.aoMudarConexao(false);
      }
      await esperar(espera, undefined, { signal: parada }).catch(() => {});
      espera = Math.min(espera * 2, this.prazos.esperaMaximaMs);
    }
  }

  /** Termina quando a conexão acaba, por qualquer motivo. Nunca rejeita. */
  private lerEventos(a: Acompanhamento, parada: AbortSignal, aoConectar: () => void): Promise<void> {
    return new Promise((resolver) => {
      const pedido = request({
        ...this.opcoes('GET', `/eventos?desde=${a.ultimo()}`),
        signal: parada,
        timeout: this.prazos.silencioMs, // conta desde o último byte
      });
      pedido.on('timeout', () => pedido.destroy());
      pedido.on('error', () => {});
      pedido.on('close', resolver);
      pedido.on('response', (resposta) => {
        resposta.on('error', () => {});
        if (resposta.statusCode !== 200) return void pedido.destroy();
        aoConectar();
        resposta.setEncoding('utf8'); // junta o caractere que veio partido entre dois pedaços
        let resto = '';
        let avisou = false;
        resposta.on('data', (pedaco: string) => {
          const linhas = (resto + pedaco).split('\n');
          resto = linhas.pop()!;
          for (const linha of linhas) {
            if (parada.aborted) return;
            if (!linha) continue;
            const evento = lerEvento(linha);
            if (evento) a.receber(evento);
            else if (!avisou) {
              avisou = true;
              console.error('O serviço do agente mandou um evento inválido, que foi ignorado.');
            }
          }
          if (resto.length > LIMITE_DA_LINHA) pedido.destroy();
        });
      });
      pedido.end();
    });
  }

  /** Status da resposta, ou `undefined` se ela não veio no prazo. Nunca rejeita. */
  private solicitar(metodo: string, caminho: string, prazoMs: number, corpo = ''): Promise<number | undefined> {
    return new Promise((resolver) => {
      const pedido = request({ ...this.opcoes(metodo, caminho), signal: AbortSignal.timeout(prazoMs) });
      pedido.on('response', (resposta) => {
        resolver(resposta.statusCode);
        resposta.on('error', () => {});
        resposta.resume();
      });
      pedido.on('error', () => {});
      pedido.on('close', () => resolver(undefined));
      pedido.end(corpo);
    });
  }

  /** Lança se a resposta não chegar inteira no prazo, ou se passar do limite. */
  private baixar(caminho: string, limite: number, desistir?: AbortSignal): Promise<{ status: number; corpo: Buffer }> {
    const prazo = AbortSignal.timeout(this.prazos.respostaMs);
    return new Promise((resolver, rejeitar) => {
      const falhou = () => rejeitar(new Error('O serviço do agente não respondeu.'));
      const pedido = request({ ...this.opcoes('GET', caminho), signal: desistir ? AbortSignal.any([prazo, desistir]) : prazo });
      pedido.on('error', falhou);
      pedido.on('close', falhou); // depois de resolvida, não faz nada
      pedido.on('response', (resposta) => {
        const partes: Buffer[] = [];
        let tamanho = 0;
        resposta.on('error', falhou);
        resposta.on('data', (parte: Buffer) => {
          tamanho += parte.length;
          if (tamanho <= limite) return void partes.push(parte);
          rejeitar(new RespostaInvalida(`A resposta do serviço do agente passou de ${limite} bytes.`));
          pedido.destroy();
        });
        resposta.on('end', () => resolver({ status: resposta.statusCode!, corpo: Buffer.concat(partes) }));
      });
      pedido.end();
    });
  }

  private opcoes(method: string, path: string): RequestOptions {
    const { host, porta } = this.endereco;
    return { host, port: porta, method, path, agent: false, headers: { authorization: `Bearer ${this.token}` } };
  }
}

/** `undefined` se não for um JSON: a mensagem original mostraria um pedaço do que veio. */
function lerJson(texto: string): unknown {
  try {
    return JSON.parse(texto);
  } catch {
    return undefined;
  }
}

function lerEvento(linha: string): Evento | undefined {
  const dados = lerJson(linha);
  if (!eObjeto(dados) || !eUmDe(VALIDACOES, dados.tipo)) return undefined;
  return VALIDACOES[dados.tipo as Evento['tipo']](dados) ? (dados as unknown as Evento) : undefined;
}
