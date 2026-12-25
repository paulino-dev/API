import { createHmac } from 'node:crypto';
import { request, type RequestOptions } from 'node:http';
import { setTimeout as esperar } from 'node:timers/promises';
import type { Atividade, Evento, Situacao } from '../../agente/src/protocolo.ts';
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

const SITUACOES: Record<Situacao, true> = { concluido: true, interrompido: true, falhou: true, teto: true };
const ATIVIDADES: Record<Atividade, true> = {
  pensando: true, alterando: true, publicando: true, conferindo: true, desfazendo: true,
};

type Campos = Record<string, unknown>;
const eTexto = (valor: unknown) => typeof valor === 'string';
const eUmDe = (opcoes: object, valor: unknown) => typeof valor === 'string' && Object.hasOwn(opcoes, valor);
const eGuardado = ({ n, quando }: Campos) => Number.isSafeInteger(n) && (n as number) > 0 && eTexto(quando);

const VALIDACOES: Record<Evento['tipo'], (evento: Campos) => boolean> = {
  pedido: (e) => eGuardado(e) && eTexto(e.texto),
  resposta: (e) => eGuardado(e) && eTexto(e.texto),
  publicada: eGuardado,
  desfeita: eGuardado,
  fim: (e) =>
    eGuardado(e) && eUmDe(SITUACOES, e.situacao) && (e.aviso === undefined || eTexto(e.aviso)) &&
    [e.custoUsd, e.custoDaSalaUsd, e.duracaoMs].every(Number.isFinite),
  parcial: (e) => e.n === undefined && eTexto(e.texto),
  atividade: (e) => e.n === undefined && eUmDe(ATIVIDADES, e.atividade),
  entrar: (e) => e.n === undefined && eTexto(e.perfil),
};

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

  async pedir(texto: string, saldoUsd: number): Promise<RespostaDoPedido> {
    const status = await this.solicitar('POST', '/pedidos', this.prazos.respostaMs, JSON.stringify({ texto, saldoUsd }));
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

  private opcoes(method: string, path: string): RequestOptions {
    const { host, porta } = this.endereco;
    return { host, port: porta, method, path, agent: false, headers: { authorization: `Bearer ${this.token}` } };
  }
}

function lerEvento(linha: string): Evento | undefined {
  let dados: unknown;
  try {
    dados = JSON.parse(linha);
  } catch {
    return undefined;
  }
  if (!eObjeto(dados) || !eUmDe(VALIDACOES, dados.tipo)) return undefined;
  return VALIDACOES[dados.tipo as Evento['tipo']](dados) ? (dados as unknown as Evento) : undefined;
}
