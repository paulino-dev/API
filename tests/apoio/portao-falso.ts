import { once } from 'node:events';
import http, { type IncomingMessage, type RequestListener, type ServerResponse } from 'node:http';
import net, { type AddressInfo } from 'node:net';
import { buffer } from 'node:stream/consumers';
import { afterEach, beforeEach, expect, vi } from 'vitest';
import { criarPortao, type ContaDaSala, type DependenciasDoPortao } from '../../src/portao/portao.js';
import type { Uso } from '../../src/portao/precos.js';

export const [A, B] = ['0000000a', '0000000b'];
export const CHAVES: Record<string, string> = { [A]: 'sk-ant-chave-da-sala-a', [B]: 'sk-ant-chave-da-sala-b' };
export const OPUS = 'claude-opus-5-6';
export const HAIKU = 'claude-haiku-5-5';
export const MENSAGENS = '/v1/messages?beta=true';

export interface Recebido { metodo: string; url: string; cabecalhos: http.IncomingHttpHeaders; corpo: string }

export const encerramentos: (() => unknown)[] = [];
export let registro: unknown[][];
beforeEach(() => {
  registro = [];
  for (const nivel of ['error', 'warn', 'log'] as const) vi.spyOn(console, nivel).mockImplementation((...a) => void registro.push(a));
});
afterEach(async () => {
  for (const encerrar of encerramentos.splice(0).reverse()) await encerrar();
  vi.restoreAllMocks();
  const texto = registro.flat().map((a) => (a instanceof Error ? `${a.stack} ${JSON.stringify(a.cause)}` : JSON.stringify(a))).join('\n');
  for (const chave of Object.values(CHAVES)) expect(texto).not.toContain(chave);
});

export async function escutar(servidor: net.Server): Promise<number> {
  const abertos = new Set<net.Socket>();
  servidor.on('connection', (s: net.Socket) => abertos.add(s.on('close', () => abertos.delete(s)).on('error', () => {})));
  servidor.listen(0, '127.0.0.1');
  await once(servidor, 'listening');
  encerramentos.push(() => { servidor.close(); for (const s of abertos) s.destroy(); });
  return (servidor.address() as AddressInfo).port;
}

export const evento = (type: string, dados: object = {}) => `event: ${type}\ndata: ${JSON.stringify({ type, ...dados })}\n\n`;
export const uso = (campos: Partial<Uso> = {}): Uso => ({ entrada: 0, saida: 0, leituraDeCache: 0, escrita5m: 0, escrita1h: 0, ...campos });
export const comeco = (model = OPUS, usage: object = { input_tokens: 1000, output_tokens: 1 }) =>
  evento('message_start', { message: { id: 'm', type: 'message', role: 'assistant', model, content: [], usage } });
export const texto = (text: string) => evento('content_block_delta', { index: 0, delta: { type: 'text_delta', text } });
export const delta = (usage: object) => evento('message_delta', { delta: { stop_reason: 'end_turn' }, usage });
export const FIM = evento('message_stop');

export type Tratar = (req: IncomingMessage & { corpo: string }, res: ServerResponse) => unknown;
export const sse = (...partes: string[]): Tratar => (_req, res) => {
  res.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8', 'request-id': 'req_1' });
  res.end(partes.join(''));
};
export const json = (status: number, corpo: object, cabecalhos: http.OutgoingHttpHeaders = {}): Tratar => (_req, res) => {
  res.writeHead(status, { 'content-type': 'application/json', ...cabecalhos }).end(JSON.stringify(corpo));
};

/** A Anthropic falsa, o portão e uma porta por sala, que faz as vezes da conexão aberta pela plataforma. */
export async function montar(tratar: Tratar = sse(comeco(), delta({ output_tokens: 10 }), FIM), contas: Partial<ContaDaSala> = {}, opcoes: Partial<DependenciasDoPortao> = {}) {
  const recebidos: Recebido[] = [];
  const cortadas: string[] = [];
  const falsa = http.createServer((async (req, res) => {
    const corpo = (await buffer(req)).toString();
    recebidos.push({ metodo: req.method!, url: req.url!, cabecalhos: req.headers, corpo });
    res.on('close', () => { if (!res.writableFinished) cortadas.push(req.headers['x-api-key'] as string); });
    res.on('error', () => {});
    await tratar(Object.assign(req, { corpo }), res);
  }) as RequestListener);
  const destino = `http://127.0.0.1:${await escutar(falsa)}`;
  const gastos: Record<string, number> = { [A]: 0, [B]: 0 };
  const gravacoes: [string, number][] = [];
  const teto = { valor: 10 };
  const banco = { ler: async () => {}, gravar: async () => {} };
  const portao = criarPortao({
    destino, esperaParaRegravarMs: 20,
    sala: async (id) => {
      await banco.ler();
      return id in CHAVES ? { modelo: OPUS, tetoUsd: teto.valor, gastoUsd: gastos[id]!, chave: CHAVES[id]!, ...contas } : undefined;
    },
    registrarGasto: async (id, usd) => {
      await banco.gravar();
      gravacoes.push([id, usd]);
      gastos[id]! += usd;
    },
    ...opcoes,
  });
  encerramentos.push(() => portao.fechar());
  const porta: Record<string, number> = {};
  for (const id of [A, B, 'fechada']) porta[id] = await escutar(net.createServer({ allowHalfOpen: true }, (s) => portao.receber(s, id)));

  function abrir(corpo: unknown = {}, { sala = A, path = MENSAGENS, method = 'POST', headers = {} }: {
    sala?: string; path?: string; method?: string; headers?: http.OutgoingHttpHeaders;
  } = {}) {
    const pedido = http.request({
      host: '127.0.0.1', port: porta[sala], path, method, agent: false,
      headers: { 'content-type': 'application/json', authorization: 'Bearer sala', 'x-api-key': 'outra', ...headers },
    });
    pedido.on('error', () => {});
    pedido.end(typeof corpo === 'string' ? corpo : JSON.stringify({ model: OPUS, stream: true, messages: [], ...(corpo as object) }));
    return pedido;
  }
  async function pedir(...argumentos: Parameters<typeof abrir>) {
    const [res] = (await once(abrir(...argumentos), 'response')) as [IncomingMessage];
    const recebido = (await buffer(res)).toString();
    return { status: res.statusCode, cabecalhos: res.headers, texto: recebido, erro: () => JSON.parse(recebido).error };
  }
  return { portao, recebidos, cortadas, gastos, gravacoes, teto, banco, porta, abrir, pedir };
}
