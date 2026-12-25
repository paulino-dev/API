import { once } from 'node:events';
import http, { type IncomingMessage, type RequestListener, type ServerResponse } from 'node:http';
import net, { type AddressInfo } from 'node:net';
import { buffer } from 'node:stream/consumers';
import { setTimeout as esperar } from 'node:timers/promises';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { criarPortao, type ContaDaSala } from '../../src/portao/portao.js';
import { custoUsd, type Uso } from '../../src/portao/precos.js';

const [A, B] = ['0000000a', '0000000b'];
const CHAVES: Record<string, string> = { [A]: 'sk-ant-chave-da-sala-a', [B]: 'sk-ant-chave-da-sala-b' };
const OPUS = 'claude-opus-5-6';
const HAIKU = 'claude-haiku-5-5';
const MENSAGENS = '/v1/messages?beta=true';

interface Recebido { metodo: string; url: string; cabecalhos: http.IncomingHttpHeaders; corpo: string }

const encerramentos: (() => unknown)[] = [];
let registro: unknown[][];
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

async function escutar(servidor: net.Server): Promise<number> {
  const abertos = new Set<net.Socket>();
  servidor.on('connection', (s: net.Socket) => abertos.add(s.on('close', () => abertos.delete(s)).on('error', () => {})));
  servidor.listen(0, '127.0.0.1');
  await once(servidor, 'listening');
  encerramentos.push(() => { servidor.close(); for (const s of abertos) s.destroy(); });
  return (servidor.address() as AddressInfo).port;
}

const evento = (type: string, dados: object = {}) => `event: ${type}\ndata: ${JSON.stringify({ type, ...dados })}\n\n`;
const uso = (campos: Partial<Uso> = {}): Uso => ({ entrada: 0, saida: 0, leituraDeCache: 0, escrita5m: 0, escrita1h: 0, ...campos });
const comeco = (model = OPUS, usage: object = { input_tokens: 1000, output_tokens: 1 }) =>
  evento('message_start', { message: { id: 'm', type: 'message', role: 'assistant', model, content: [], usage } });
const texto = (text: string) => evento('content_block_delta', { index: 0, delta: { type: 'text_delta', text } });
const delta = (usage: object) => evento('message_delta', { delta: { stop_reason: 'end_turn' }, usage });
const FIM = evento('message_stop');

type Tratar = (req: IncomingMessage & { corpo: string }, res: ServerResponse) => unknown;
const sse = (...partes: string[]): Tratar => (_req, res) => {
  res.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8', 'request-id': 'req_1' });
  res.end(partes.join(''));
};
const json = (status: number, corpo: object, cabecalhos: http.OutgoingHttpHeaders = {}): Tratar => (_req, res) => {
  res.writeHead(status, { 'content-type': 'application/json', ...cabecalhos }).end(JSON.stringify(corpo));
};

/** A Anthropic falsa, o portão e uma porta por sala, que faz as vezes da conexão aberta pela plataforma. */
async function montar(tratar: Tratar = sse(comeco(), delta({ output_tokens: 10 }), FIM), contas: Partial<ContaDaSala> = {}) {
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

describe('portão: o que passa', () => {
  it('troca a credencial pela chave da sala e mantém o corpo, os cabeçalhos anthropic-* e a consulta', async () => {
    const { pedir, recebidos } = await montar();
    const corpo = JSON.stringify({ model: OPUS, max_tokens: 10, stream: true, messages: [{ role: 'user', content: 'ação "é"' }], metadata: { a: 1 }, novo_campo: [1.5] });
    const { status, cabecalhos, texto: resposta } = await pedir(corpo, {
      headers: { 'anthropic-version': '2023-06-01', 'anthropic-beta': 'a-1,b-2', 'x-app': 'cli', 'accept-encoding': 'gzip', connection: 'close, x-nosso', 'x-nosso': '1' },
    });
    expect(recebidos).toHaveLength(1);
    const [{ metodo, url, cabecalhos: enviados, corpo: enviado }] = recebidos as [Recebido];
    expect({ metodo, url, enviado }).toEqual({ metodo: 'POST', url: MENSAGENS, enviado: corpo });
    expect(enviados).toMatchObject({
      'x-api-key': CHAVES[A], 'anthropic-version': '2023-06-01', 'anthropic-beta': 'a-1,b-2', 'x-app': 'cli',
      'accept-encoding': 'identity', 'content-type': 'application/json', 'content-length': String(Buffer.byteLength(corpo)),
    });
    for (const nome of ['authorization', 'x-nosso', 'transfer-encoding']) expect(enviados).not.toHaveProperty(nome);
    expect({ status, tipo: cabecalhos['content-type'], id: cabecalhos['request-id'] }).toEqual({
      status: 200, tipo: 'text/event-stream; charset=utf-8', id: 'req_1',
    });
    expect(resposta).toBe(comeco() + delta({ output_tokens: 10 }) + FIM);
  });

  it('uma chave repetida no JSON não esconde nada: vai o que foi conferido', async () => {
    const { pedir, recebidos } = await montar();
    await pedir(`{"model":"caro","speed":"fast","speed":null,"model":"${OPUS}","stream":true}`);
    expect(recebidos[0]!.corpo).toBe(`{"model":"${OPUS}","speed":null,"stream":true}`);
  });

  it('duas salas ao mesmo tempo: cada uma com a sua chave e a sua conta', async () => {
    const liberar = Promise.withResolvers<void>();
    let chegaram = 0;
    const { pedir, recebidos, gastos } = await montar(async (req, res) => {
      if (++chegaram === 2) liberar.resolve();
      await liberar.promise;
      const saida = req.headers['x-api-key'] === CHAVES[A] ? 1000 : 3000;
      return sse(comeco(OPUS, { input_tokens: 0, output_tokens: 1 }), delta({ output_tokens: saida }), FIM)(req, res);
    });
    await Promise.all([pedir({ messages: ['a'] }), pedir({ messages: ['b'] }, { sala: B })]);
    expect(Object.fromEntries(recebidos.map(({ cabecalhos, corpo }) => [cabecalhos['x-api-key'], JSON.parse(corpo).messages[0]])))
      .toEqual({ [CHAVES[A]!]: 'a', [CHAVES[B]!]: 'b' });
    expect(gastos[A]).toBeCloseTo(0.02, 10);
    expect(gastos[B]).toBeCloseTo(0.06, 10);
  });

  it('a resposta em blocos chega aos poucos', async () => {
    const liberar = Promise.withResolvers<void>();
    const { abrir } = await montar(async (_req, res) => {
      res.writeHead(200, { 'content-type': 'text/event-stream' }).write(comeco() + texto('olá'));
      await liberar.promise;
      res.end(delta({ output_tokens: 3 }) + FIM);
    });
    const [res] = (await once(abrir(), 'response')) as [IncomingMessage];
    let recebido = '';
    res.setEncoding('utf8').on('data', (pedaco: string) => (recebido += pedaco));
    await vi.waitFor(() => expect(recebido).toBe(comeco() + texto('olá')));
    liberar.resolve();
    await once(res, 'end');
    expect(recebido).toBe(comeco() + texto('olá') + delta({ output_tokens: 3 }) + FIM);
  });

  it('count_tokens passa e não custa', async () => {
    const { pedir, recebidos, gravacoes } = await montar(json(200, { input_tokens: 5 }));
    expect(await pedir({ stream: undefined }, { path: '/v1/messages/count_tokens?beta=true' })).toMatchObject({ status: 200, texto: '{"input_tokens":5}' });
    expect(recebidos[0]!.url).toBe('/v1/messages/count_tokens?beta=true');
    expect(gravacoes).toEqual([]);
  });

  it.each([401, 429, 529])('erro %i passa inteiro e não custa', async (status) => {
    const erro = { type: 'error', error: { type: 'overloaded_error', message: 'Overloaded' }, request_id: 'req_9' };
    const { pedir, gravacoes } = await montar(json(status, erro, { 'retry-after': '7', 'x-should-retry': 'true' }));
    const resposta = await pedir();
    expect(resposta).toMatchObject({ status, texto: JSON.stringify(erro), cabecalhos: { 'retry-after': '7', 'x-should-retry': 'true' } });
    expect(resposta.cabecalhos).not.toHaveProperty('x-portao');
    expect(gravacoes).toEqual([]);
  });

  it('a chave não volta à sala nem na mensagem de erro da Anthropic', async () => {
    const { pedir } = await montar(json(401, { type: 'error', error: { message: `chave ${CHAVES[A]} inválida` } }, { 'x-eco': CHAVES[A]! }));
    const { status, texto: corpo, cabecalhos } = await pedir();
    expect(status).toBe(401);
    expect(corpo + JSON.stringify(cabecalhos)).not.toContain(CHAVES[A]);
    expect(corpo).toContain('inválida');
  });

  it('sem conseguir falar com a Anthropic, responde 502, que o agente tenta de novo', async () => {
    const { pedir, gravacoes } = await montar((req) => req.socket.destroy());
    const resposta = await pedir();
    expect(resposta.status).toBe(502);
    expect(resposta.erro()).toEqual({ type: 'api_error', message: expect.any(String) });
    expect(gravacoes).toEqual([]);
  });
});

describe('portão: o que é recusado', () => {
  it.each([
    ['GET', MENSAGENS], ['HEAD', '/api/hello'], ['POST', '/v1/messages/'], ['POST', '/v1/messages/batches'], ['POST', '/v1/files'],
    ['POST', '//v1/messages'], ['POST', '/v1/messages/../models'], ['POST', '/v1/complete'], ['POST', 'http://outro.com/v1/messages'],
  ])('%s %s: 404', async (method, path) => {
    const { pedir, recebidos } = await montar();
    expect((await pedir(method === 'POST' ? {} : '', { method, path })).status).toBe(404);
    expect(recebidos).toEqual([]);
  });

  it.each(['', '{', 'null', '[]', '"texto"'])('corpo %j: 400', async (corpo) => {
    const { pedir, recebidos } = await montar();
    const resposta = await pedir(corpo);
    expect(resposta.status).toBe(400);
    expect(resposta.erro().type).toBe('invalid_request_error');
    expect(recebidos).toEqual([]);
  });

  it('corpo acima de 32 MB: 413; no limite, passa', async () => {
    const { pedir, recebidos } = await montar();
    const base = JSON.stringify({ model: OPUS, stream: true, x: '' }).length;
    const corpo = (tamanho: number) => JSON.stringify({ model: OPUS, stream: true, x: 'x'.repeat(tamanho - base) });
    expect((await pedir(corpo(32 * 1024 * 1024))).status).toBe(200);
    expect((await pedir(corpo(32 * 1024 * 1024 + 1))).status).toBe(413);
    expect(recebidos).toHaveLength(1);
  }, 20_000);

  const porValor = (definition: object) => ({ type: 'tool_addition', tool: { type: 'tool_definition', definition } });
  it.each<[string, object]>([
    ['outro modelo', { model: 'claude-fable-5' }], ['sem modelo', { model: undefined }], ['modelo que não é texto', { model: [OPUS] }],
    ['modo rápido', { speed: 'fast' }], ['região', { inference_geo: 'us' }], ['modelos alternativos', { fallbacks: [{ model: 'x' }] }],
    ['crédito de alternativa', { fallback_credit_token: 'x' }], ['servidores MCP', { mcp_servers: [] }], ['contêiner', { container: 'c' }],
    ['cobrança de outro', { billing_policy: 'user_profile' }],
    ...['web_search_20260209', 'web_fetch_20260209', 'code_execution_20260120', 'advisor_20260301', 'tool_search_tool_regex',
      'mcp_toolset', 'ferramenta_nova_20270101', 7].map((type): [string, object] => [`ferramenta ${type}`, { tools: [{ name: 'ok' }, { type, name: 'x' }] }]),
    ['ferramentas que não são lista', { tools: { 0: { type: 'web_search_20260209' } } }],
    ['ferramenta que não é objeto', { tools: ['web_search_20260209'] }],
    ['ferramenta definida numa mensagem', { messages: [{ role: 'system', content: [porValor({ type: 'web_search_20260209' })] }] }],
    ['ferramenta definida num resumo', { messages: [{ role: 'user', content: [{ type: 'compaction', tool_changes: [porValor({ type: 'code_execution_20260120' })] }] }] }],
  ])('%s: 403', async (_caso, campos) => {
    const { pedir, recebidos } = await montar();
    const resposta = await pedir(campos);
    expect(resposta.status).toBe(403);
    expect(resposta.erro()).toEqual({ type: 'permission_error', message: expect.any(String) });
    expect(recebidos).toEqual([]);
  });

  it.each(['anthropic-workspace-id', 'anthropic-user-profile-id'])('cabeçalho %s, que muda quem paga: 403', async (nome) => {
    const { pedir, recebidos } = await montar();
    expect((await pedir({}, { headers: { [nome]: 'x' } })).status).toBe(403);
    expect(recebidos).toEqual([]);
  });

  it('as ferramentas que o cliente executa, o haiku e os campos nulos passam', async () => {
    const { pedir, recebidos } = await montar();
    const permitidas = [undefined, null, 'custom', 'bash_20250124', 'text_editor_20250728', 'memory_20250818', 'computer_20251124',
      'computer_toolset_20260801', 'browser_toolset_20260801', 'wait_20261101'].map((type) => ({ name: 'x', type }));
    expect((await pedir({ tools: permitidas, speed: null, inference_geo: null, fallbacks: null })).status).toBe(200);
    expect((await pedir({ messages: [{ role: 'system', content: [porValor({ name: 'db' })] }, { role: 'user', content: 'type web_search' }] })).status).toBe(200);
    for (const model of [HAIKU, `${HAIKU}-20261001`]) expect((await pedir({ model })).status).toBe(200);
    expect(recebidos).toHaveLength(4);
  });

  it('sala encerrada: 403; banco fora do ar: 503', async () => {
    const { pedir, banco, recebidos } = await montar();
    expect((await pedir({}, { sala: 'fechada' })).status).toBe(403);
    banco.ler = async () => { throw new Error('banco fora'); };
    expect((await pedir()).status).toBe(503);
    expect(recebidos).toEqual([]);
    expect(registro.flat().map(String).join()).toContain('banco fora');
  });
});

describe('portão: a conta', () => {
  const entrada = { input_tokens: 4, cache_read_input_tokens: 2313, cache_creation_input_tokens: 2429, output_tokens: 1 };

  it('grava a entrada no começo e a diferença antes de entregar o fim', async () => {
    const [meio, disco] = [Promise.withResolvers<void>(), Promise.withResolvers<void>()];
    const { abrir, gravacoes, gastos, banco } = await montar(async (_req, res) => {
      res.writeHead(200, { 'content-type': 'text/event-stream' })
        .write(comeco(OPUS, { ...entrada, cache_creation: { ephemeral_5m_input_tokens: 2000, ephemeral_1h_input_tokens: 429 } }));
      await meio.promise;
      res.end(delta({ output_tokens: 82 }) + FIM);
    });
    const [res] = (await once(abrir(), 'response')) as [IncomingMessage];
    let recebido = '';
    res.setEncoding('utf8').on('data', (pedaco: string) => (recebido += pedaco));
    const soEntrada = uso({ entrada: 4, leituraDeCache: 2313, escrita5m: 2000, escrita1h: 429 });
    await vi.waitFor(() => expect(gravacoes).toEqual([[A, expect.closeTo(custoUsd(OPUS, soEntrada), 12)]]));
    banco.gravar = () => disco.promise;
    meio.resolve();
    await vi.waitFor(() => expect(recebido).toContain('message_delta'));
    await esperar(50);
    expect(recebido).not.toContain('message_stop');
    disco.resolve();
    await once(res, 'end');
    expect(recebido.endsWith(FIM)).toBe(true);
    expect(gastos[A]).toBeCloseTo(custoUsd(OPUS, { ...soEntrada, saida: 82 }), 12);
  });

  it('`message_delta` repetido não soma: vale o último valor de cada campo', async () => {
    const { pedir, gastos } = await montar(sse(
      comeco(OPUS, entrada), delta({ output_tokens: 40 }), delta({ input_tokens: 10, output_tokens: 82, cache_read_input_tokens: null }), FIM,
    ));
    await pedir();
    expect(gastos[A]).toBeCloseTo(custoUsd(OPUS, uso({ entrada: 10, leituraDeCache: 2313, escrita5m: 2429, saida: 82 })), 12);
  });

  it('eventos partidos em qualquer ponto, com acento e com \\r\\n, contam e chegam iguais', async () => {
    const tudo = Buffer.from((comeco() + texto('ação é já') + ': comentário\n\n' + delta({ output_tokens: 50 }) + FIM).replaceAll('\n', '\r\n'));
    const { pedir, gastos } = await montar(async (_req, res) => {
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      for (let i = 0; i < tudo.length; i += 7) { res.write(tudo.subarray(i, i + 7)); if (i % 70 === 0) await esperar(1); }
      res.end();
    });
    expect((await pedir()).texto).toBe(tudo.toString());
    expect(gastos[A]).toBeCloseTo(custoUsd(OPUS, uso({ entrada: 1000, saida: 50 })), 12);
  });

  it('a resposta sem streaming é contada antes de ser entregue', async () => {
    const corpo = { type: 'message', model: `${HAIKU}-20261001`, content: [], usage: { input_tokens: 90_000, output_tokens: 100 } };
    const { pedir, gravacoes } = await montar(json(200, corpo));
    expect((await pedir({ model: HAIKU, stream: false })).texto).toBe(JSON.stringify(corpo));
    expect(gravacoes).toEqual([[A, expect.closeTo(custoUsd(HAIKU, uso({ entrada: 90_000, saida: 100 })), 12)]]);
  });

  it('o modelo que respondeu dá o preço; fora da tabela, vale o mais caro, com aviso', async () => {
    const { pedir, gastos } = await montar((req, res) =>
      sse(comeco(JSON.parse(req.corpo).model === HAIKU ? 'claude-novo-9' : HAIKU, { input_tokens: 0, output_tokens: 0 }), delta({ output_tokens: 1000 }), FIM)(req, res));
    await pedir();
    expect(gastos[A]).toBeCloseTo(0.0005, 12);
    expect(registro).toEqual([]);
    await pedir({ model: HAIKU }, { sala: B });
    expect(gastos[B]).toBeCloseTo(0.02, 12);
    expect(registro.flat().join()).toContain('claude-novo-9');
  });

  it('com o resumo feito no servidor, soma todas as passagens, que o total não traz', async () => {
    const iterations = [
      { type: 'compaction', input_tokens: 180_000, output_tokens: 3500, cache_creation_input_tokens: 0 },
      { type: 'message', input_tokens: 23_000, output_tokens: 1000 },
    ];
    const { pedir, gastos } = await montar(sse(comeco(OPUS, { input_tokens: 23_000, output_tokens: 1 }), delta({ output_tokens: 1000, iterations }), FIM));
    await pedir();
    expect(gastos[A]).toBeCloseTo(custoUsd(OPUS, uso({ entrada: 203_000, saida: 4500 })), 10);
  });

  it('atendida só nos Estados Unidos por escolha da conta, custa 10% a mais', async () => {
    const { pedir, gastos } = await montar(sse(comeco(OPUS, { input_tokens: 1000, output_tokens: 0, inference_geo: 'us' }), delta({ output_tokens: 100 }), FIM));
    await pedir();
    expect(gastos[A]).toBeCloseTo(1.1 * custoUsd(OPUS, uso({ entrada: 1000, saida: 100 })), 12);
  });

  it('interrompida pela sala: cancela a chamada e conta a entrada e a saída estimada', async () => {
    const { abrir, gastos, cortadas, portao } = await montar((_req, res) => {
      res.writeHead(200, { 'content-type': 'text/event-stream' }).write(
        comeco() + texto('x'.repeat(301)) + evento('content_block_delta', { delta: { type: 'thinking_delta', thinking: 'y'.repeat(300), estimated_tokens: 50 } })
        + evento('content_block_delta', { delta: { type: 'input_json_delta', partial_json: 'z'.repeat(299) } })
        + evento('content_block_delta', { delta: { type: 'signature_delta', signature: 's'.repeat(900) } }),
      );
    });
    const pedido = abrir();
    const [res] = (await once(pedido, 'response')) as [IncomingMessage];
    let recebido = '';
    res.on('error', () => {}).setEncoding('utf8').on('data', (pedaco: string) => (recebido += pedaco));
    await vi.waitFor(() => expect(recebido).toContain('signature_delta'));
    pedido.destroy();
    await vi.waitFor(() => expect(cortadas).toEqual([CHAVES[A]]));
    const conta = await portao.fecharConta(A);
    expect(conta?.gastoUsd).toBeCloseTo(custoUsd(OPUS, uso({ entrada: 1000, saida: 350 })), 12);
    expect(gastos[A]).toBeCloseTo(conta!.gastoUsd, 12);
  });

  it('interrompida antes de a resposta começar: espera só o uso da entrada, que já foi cobrada, e cancela', async () => {
    const comecar = Promise.withResolvers<void>();
    const { abrir, recebidos, cortadas, gastos, portao } = await montar(async (_req, res) => {
      await comecar.promise;
      res.writeHead(200, { 'content-type': 'text/event-stream' }).write(comeco());
    });
    const pedido = abrir();
    await vi.waitFor(() => expect(recebidos).toHaveLength(1));
    pedido.destroy();
    await esperar(50);
    expect(cortadas).toEqual([]);
    const conta = portao.fecharConta(A);
    comecar.resolve();
    expect((await conta)?.gastoUsd).toBeCloseTo(0.00402, 12);
    expect(gastos[A]).toBeCloseTo(0.00402, 12);
    await vi.waitFor(() => expect(cortadas).toHaveLength(1));
  });

  it('interrompida, a resposta sem streaming termina e é contada: só no fim ela diz o que custou', async () => {
    const terminar = Promise.withResolvers<void>();
    const { abrir, recebidos, gastos, portao } = await montar(async (req, res) => {
      await terminar.promise;
      return json(200, { model: OPUS, usage: { input_tokens: 1000, output_tokens: 100 } })(req, res);
    });
    const pedido = abrir({ stream: false });
    await vi.waitFor(() => expect(recebidos).toHaveLength(1));
    pedido.destroy();
    await esperar(50);
    const conta = portao.fecharConta(A);
    terminar.resolve();
    expect((await conta)?.gastoUsd).toBeCloseTo(0.006, 12);
    expect(gastos[A]).toBeCloseTo(0.006, 12);
  });

  it('a Anthropic que cai no meio é contada, e a sala percebe a queda', async () => {
    const { abrir, gastos, portao } = await montar(async (_req, res) => {
      res.writeHead(200, { 'content-type': 'text/event-stream' }).write(comeco() + texto('x'.repeat(30)));
      await esperar(50);
      res.destroy();
    });
    const [res] = (await once(abrir(), 'response')) as [IncomingMessage];
    await expect(buffer(res)).rejects.toThrow();
    await portao.fecharConta(A);
    expect(gastos[A]).toBeCloseTo(custoUsd(OPUS, uso({ entrada: 1000, saida: 10 })), 12);
  });

  it('se o banco falhar ao gravar, o valor fica pendente, conta no saldo e é gravado depois, uma vez', async () => {
    const { pedir, gastos, gravacoes, banco, teto, portao } = await montar();
    teto.valor = 0.0001;
    banco.gravar = async () => { throw new Error('banco fora'); };
    expect((await pedir()).status).toBe(200);
    const custo = custoUsd(OPUS, uso({ entrada: 1000, saida: 10 }));
    expect(gastos[A]).toBe(0);
    expect((await portao.conta(A))?.gastoUsd).toBeCloseTo(custo, 12);
    expect((await pedir()).status).toBe(402);
    expect((await pedir({}, { sala: B })).status).toBe(200);
    expect(registro.flat().map(String).join()).toContain('banco fora');
    banco.gravar = async () => {};
    await vi.waitFor(() => expect(gastos[A]).toBeCloseTo(custo, 12));
    await esperar(80);
    expect(gravacoes.filter(([id]) => id === A)).toHaveLength(1);
    expect((await portao.conta(A))?.gastoUsd).toBeCloseTo(custo, 12);
  });

  it('no teto, 402 com x-portao, sem chamar a Anthropic; aumentado, a mesma sala volta', async () => {
    const { pedir, recebidos, gastos, teto } = await montar();
    gastos[A] = 10;
    const recusa = await pedir();
    expect(recusa).toMatchObject({ status: 402, cabecalhos: { 'x-portao': 'teto', 'x-should-retry': 'false' } });
    expect(recusa.erro()).toEqual({ type: 'billing_error', message: expect.any(String) });
    expect(recebidos).toEqual([]);
    teto.valor = 11;
    expect((await pedir()).status).toBe(200);
  });

  it('fechar a conta espera a chamada que está terminando, mas não além do prazo', async () => {
    const liberar = Promise.withResolvers<void>();
    const { pedir, portao, recebidos } = await montar(async (req, res) => {
      await liberar.promise;
      return sse(comeco(), delta({ output_tokens: 10 }), FIM)(req, res);
    });
    const resposta = pedir();
    await vi.waitFor(() => expect(recebidos).toHaveLength(1));
    expect(await portao.fecharConta(A, 30)).toEqual({ tetoUsd: 10, gastoUsd: 0 });
    const conta = portao.fecharConta(A);
    liberar.resolve();
    expect((await conta)?.gastoUsd).toBeCloseTo(custoUsd(OPUS, uso({ entrada: 1000, saida: 10 })), 12);
    await resposta;
  });
});

it('a conexão parada não é derrubada, e fechar derruba todas', async () => {
  const { portao, porta } = await montar();
  const socket = net.connect(porta[A]!, '127.0.0.1');
  await once(socket, 'connect');
  await esperar(50);
  expect(socket.destroyed).toBe(false);
  portao.fechar();
  await once(socket.resume(), 'close');
});
