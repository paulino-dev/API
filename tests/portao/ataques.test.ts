import { once } from 'node:events';
import type { IncomingMessage } from 'node:http';
import net from 'node:net';
import { buffer } from 'node:stream/consumers';
import { setTimeout as esperar } from 'node:timers/promises';
import { describe, expect, it, vi } from 'vitest';
import { criarPortaLocal } from '../../agente/src/portao.ts';
import { custoUsd } from '../../src/portao/precos.js';
import {
  A, B, CHAVES, comeco, delta, encerramentos, escutar, evento, FIM, json, montar, OPUS, registro, sse, texto, uso, type Tratar,
} from '../apoio/portao-falso.js';

const log = () => registro.flat().map(String).join('\n');
const preso = () => Promise.withResolvers<void>();
/** Responde só quando liberada. */
const quando = (liberada: Promise<void>, depois: Tratar = sse(comeco(), delta({ output_tokens: 10 }), FIM)): Tratar =>
  async (req, res) => { await liberada; return depois(req, res); };
const abrirFluxo = (...partes: string[]): Tratar => (_req, res) => {
  res.writeHead(200, { 'content-type': 'text/event-stream' }).write(partes.join(''));
};
/** Um pedaço de texto que ocupa mais do que os tokens que tem. */
const comEnchimento = (text: string, bytes: number) =>
  evento('content_block_delta', { index: 0, delta: { type: 'text_delta', text }, enchimento: 'x'.repeat(bytes) });
/** Tokens de saída cobrados além do que a entrada custou. */
const saidaDe = (gastoUsd: number) => (gastoUsd - custoUsd(OPUS, uso({ entrada: 1000 }))) / custoUsd(OPUS, uso({ saida: 1 }));
const corpoMinimo = (campos: object = {}) => JSON.stringify({ model: OPUS, stream: true, max_tokens: 100, messages: [], ...campos });
const bruto = (corpo: string) => `POST /v1/messages HTTP/1.1\r\nHost: x\r\nContent-Length: ${Buffer.byteLength(corpo)}\r\n\r\n${corpo}`;

describe('chamadas ao mesmo tempo', () => {
  it('200 pedidos em sequência numa conexão são uma chamada, e a conexão fecha depois dela', async () => {
    const { porta, recebidos } = await montar();
    const socket = net.connect(porta[A]!, '127.0.0.1').on('error', () => {});
    let lido = '';
    socket.setEncoding('utf8').on('data', (p: string) => (lido += p));
    socket.write(bruto(corpoMinimo()).repeat(200));
    await once(socket, 'close');
    expect(recebidos).toHaveLength(1);
    expect(lido.split('HTTP/1.1 ')).toHaveLength(2);
  });

  it('também em HTTP/1.0 com keep-alive', async () => {
    const liberar = preso();
    const { porta, recebidos } = await montar(quando(liberar.promise));
    const socket = net.connect(porta[A]!, '127.0.0.1').on('error', () => {});
    socket.resume().write(bruto(corpoMinimo()).replace('1.1\r\n', '1.0\r\nConnection: keep-alive\r\n').repeat(20));
    await vi.waitFor(() => expect(recebidos).toHaveLength(1));
    await esperar(100);
    liberar.resolve();
    await once(socket, 'close');
    expect(recebidos).toHaveLength(1);
  });

  it('as abandonadas ocupam lugar até a conta fechar: a quinta recebe 429, e a outra sala não sente', async () => {
    const liberar = preso();
    const { abrir, pedir, recebidos, gastos, portao } = await montar(
      quando(liberar.promise, json(200, { model: OPUS, usage: { input_tokens: 1000, output_tokens: 100 } })));
    const menor = { stream: false, max_tokens: 100 };
    for (let i = 1; i <= 4; i++) {
      const pedido = abrir(menor);
      await vi.waitFor(() => expect(recebidos).toHaveLength(i));
      pedido.destroy();
    }
    for (let i = 0; i < 20; i++) {
      const recusa = await pedir(menor);
      expect(recusa).toMatchObject({ status: 429, cabecalhos: { 'retry-after': expect.stringMatching(/^\d+$/), 'x-should-retry': 'true' } });
      expect(recusa.erro().type).toBe('rate_limit_error');
      expect(recusa.cabecalhos).not.toHaveProperty('x-portao');
    }
    expect(recebidos).toHaveLength(4);
    const outra = pedir(menor, { sala: B });
    await vi.waitFor(() => expect(recebidos).toHaveLength(5));
    liberar.resolve();
    expect((await outra).status).toBe(200);
    await portao.fecharConta(A);
    expect(gastos[A]).toBeCloseTo(4 * 0.006, 12);
    expect((await pedir(menor)).status).toBe(200);
  });

  it('com saldo baixo passa uma só, mesmo com todas chegando juntas; as outras recebem 429, e 402 quando ele acaba', async () => {
    const liberar = preso();
    const { pedir, recebidos, teto } = await montar(quando(liberar.promise, sse(comeco(), delta({ output_tokens: 1000 }), FIM)));
    teto.valor = 0.01;
    const respostas = [1, 2, 3, 4].map(() => pedir({ max_tokens: 1000 }));
    await vi.waitFor(() => expect(recebidos).toHaveLength(1));
    const recusadas: number[] = [];
    for (const resposta of respostas) void resposta.then(({ status }) => status !== 200 && recusadas.push(status!));
    await vi.waitFor(() => expect(recusadas).toEqual([429, 429, 429]));
    liberar.resolve();
    await Promise.all(respostas);
    expect(recebidos).toHaveLength(1);
    expect((await pedir()).status).toBe(402);
  });

  it('com saldo para todas, as chamadas paralelas passam; a reserva é trocada pelo valor real', async () => {
    const liberar = preso();
    const { pedir, recebidos, teto } = await montar(quando(liberar.promise));
    teto.valor = 1;
    const quatro = [1, 2, 3, 4].map(() => pedir({ max_tokens: 1000 }));
    await vi.waitFor(() => expect(recebidos).toHaveLength(4));
    liberar.resolve();
    for (const resposta of quatro) expect((await resposta).status).toBe(200);
    const mais = await Promise.all([1, 2, 3].map(() => pedir({ max_tokens: 1000 })));
    expect(mais.map(({ status }) => status)).toEqual([200, 200, 200]);
  });

  it('a entrada que o corpo não mostra conta inteira na reserva', async () => {
    const liberar = preso();
    const { pedir, recebidos, teto } = await montar(quando(liberar.promise));
    teto.valor = 5;
    const primeira = pedir({ max_tokens: 10 });
    await vi.waitFor(() => expect(recebidos).toHaveLength(1));
    const documento = { type: 'document', source: { type: 'url', url: 'https://x/a.pdf' } };
    expect((await pedir({ max_tokens: 10, messages: [{ role: 'user', content: [documento] }] })).status).toBe(429);
    const segunda = pedir({ max_tokens: 10, messages: [{ role: 'user', content: '"type":"document"' }] });
    await vi.waitFor(() => expect(recebidos).toHaveLength(2));
    liberar.resolve();
    expect([(await primeira).status, (await segunda).status]).toEqual([200, 200]);
  });

  it('depois que a entrada é contada, só a saída continua reservada', async () => {
    const m = await montar(abrirFluxo(comeco()));
    m.teto.valor = 1.9;
    const grande = { max_tokens: 10, messages: [{ role: 'user', content: 'x'.repeat(200_000) }] }; // reserva perto de 1,85
    await once(m.abrir(grande), 'response');
    await vi.waitFor(() => expect(m.gastos[A]).toBeGreaterThan(0));
    const [segunda] = (await once(m.abrir({ max_tokens: 10 }), 'response')) as [IncomingMessage];
    expect(segunda.statusCode).toBe(200);
  });
});

describe('corpos que pesam', () => {
  it('com elementos demais, 413, sem travar a plataforma nem chamar a Anthropic', async () => {
    const { pedir, recebidos } = await montar();
    const corpo = `{"model":"${OPUS}","a":[${'[],'.repeat(10_000_000)}0]}`;
    // Em tempo de processador desta linha de execução: por fora, com a máquina carregada, a espera pela vez também conta.
    const trabalhado = () => { const { user, system } = process.threadCpuUsage(); return (user + system) / 1000; };
    let maior = 0;
    let ultimo = trabalhado();
    const relogio = setInterval(() => { const agora = trabalhado(); maior = Math.max(maior, agora - ultimo); ultimo = agora; }, 5);
    await esperar(20);
    maior = 0;
    const respostas = await Promise.all([1, 2, 3, 4, 5, 6].map((i) => pedir(corpo, { sala: i % 2 ? A : B })));
    clearInterval(relogio);
    expect(respostas.map(({ status }) => status)).toEqual([413, 413, 413, 413, 413, 413]);
    expect(respostas[0]!.erro().type).toBe('request_too_large');
    expect(maior).toBeLessThan(1000); // conferidos aqui, os seis levam vários segundos
    expect(recebidos).toEqual([]);
    expect((await pedir()).status).toBe(200);
  }, 60_000);

  it('uma conversa longa de verdade passa', async () => {
    const { pedir } = await montar();
    const rodada = [
      { role: 'assistant', content: [{ type: 'tool_use', id: 'x', name: 'Edit', input: { file_path: 'a', old_string: '{[,]}'.repeat(20), new_string: 'b' } }] },
      { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'x', content: [{ type: 'text', text: '{"a":[1,2,3]}'.repeat(50) }] }] },
    ];
    expect((await pedir({ messages: Array(3000).fill(rodada).flat() })).status).toBe(200);
  });

  it('fundo demais: 400', async () => {
    const { pedir, recebidos } = await montar();
    expect((await pedir(`{"model":"${OPUS}","a":${'['.repeat(90_000)}${']'.repeat(90_000)}}`)).status).toBe(400);
    expect(recebidos).toEqual([]);
  });

  it('sala no teto ou encerrada: a recusa vem sem olhar o corpo, e chega mesmo quando ele é grande', async () => {
    const { pedir, gastos } = await montar(undefined, {}, { limiteDosCorpos: 1 });
    gastos[A] = 10;
    for (const corpo of ['isto não é JSON', 'x'.repeat(30 * 1024 * 1024)]) {
      expect((await pedir(corpo)).status).toBe(402);
      expect((await pedir(corpo, { sala: 'fechada' })).status).toBe(403);
    }
  }, 20_000);

  it('um corpo por vez em cada sala', async () => {
    const { porta, pedir, recebidos } = await montar();
    const lento = net.connect(porta[A]!, '127.0.0.1').on('error', () => {});
    lento.write(bruto(corpoMinimo()).slice(0, -5));
    await esperar(50);
    const seguinte = pedir();
    expect((await pedir({}, { sala: B })).status).toBe(200);
    await esperar(50);
    expect(recebidos).toHaveLength(1);
    lento.end();
    expect((await seguinte).status).toBe(200);
  });

  it('acima do limite de bytes de todas as salas, 503 para tentar de novo; o lugar volta depois', async () => {
    const { porta, pedir } = await montar(undefined, {}, { limiteDosCorpos: 1000 });
    const lento = net.connect(porta[A]!, '127.0.0.1').on('error', () => {});
    lento.write(`POST /v1/messages HTTP/1.1\r\nHost: x\r\nContent-Length: 990\r\n\r\n{`);
    await esperar(50);
    expect(await pedir({}, { sala: B })).toMatchObject({ status: 503, cabecalhos: { 'retry-after': expect.any(String) } });
    lento.destroy();
    await vi.waitFor(async () => expect((await pedir({}, { sala: B })).status).toBe(200));
  });

  it('o corpo que não termina de chegar é derrubado no prazo, e devolve o lugar', async () => {
    const { porta, pedir } = await montar(undefined, {}, { prazos: { corpoMs: 100 } });
    const lento = net.connect(porta[A]!, '127.0.0.1').on('error', () => {});
    lento.write(bruto(corpoMinimo({ a: 'x'.repeat(5000) })).slice(0, -5000));
    const pingos = setInterval(() => lento.write(' '), 30);
    const inicio = performance.now();
    await once(lento.resume(), 'close');
    clearInterval(pingos);
    expect(lento.bytesRead).toBe(0);
    expect(performance.now() - inicio).toBeGreaterThan(90);
    expect((await pedir()).status).toBe(200);
  }, 10_000);

  it('depois de enviados, os corpos não ficam na memória enquanto as respostas não vêm', async () => {
    const { setFlagsFromString } = await import('node:v8');
    const { runInNewContext } = await import('node:vm');
    const { Worker } = await import('node:worker_threads');
    setFlagsFromString('--expose-gc');
    const coletar = runInNewContext('gc') as () => void;
    const ocupada = () => { coletar(); const { heapUsed, external } = process.memoryUsage(); return heapUsed + external; };
    const TAMANHO = 30 * 1024 * 1024;
    // Quem pede e a Anthropic, que nunca responde, ficam noutra linha de execução: a memória medida é só a do portão.
    const deFora = new Worker(`
      const http = require('node:http');
      const { parentPort, workerData: { model, tamanho } } = require('node:worker_threads');
      const anthropic = http.createServer((req) => req.resume().on('end', () => parentPort.postMessage('chegou')));
      anthropic.listen(0, '127.0.0.1', () => parentPort.postMessage(anthropic.address().port));
      parentPort.on('message', (port) => {
        const corpo = JSON.stringify({ model, stream: true, messages: [], x: 'x'.repeat(tamanho) });
        http.request({ host: '127.0.0.1', port, path: '/v1/messages', method: 'POST', agent: false }).on('error', () => {}).end(corpo);
      });
    `, { eval: true, workerData: { model: OPUS, tamanho: TAMANHO } });
    encerramentos.push(() => deFora.terminate());
    const [anthropic] = await once(deFora, 'message');
    const { porta } = await montar(undefined, { tetoUsd: 1e6 }, { destino: `http://127.0.0.1:${anthropic}` });
    const antes = ocupada();
    for (let i = 0; i < 8; i++) {
      deFora.postMessage(porta[i % 2 ? A : B]);
      await once(deFora, 'message');
    }
    // A coleta não tem hora certa: espera, e só os corpos ainda presos fazem passar do prazo.
    await vi.waitFor(() => expect(ocupada() - antes).toBeLessThan(TAMANHO / 2), { timeout: 15_000, interval: 100 });
  }, 60_000);
});

describe('bytes que não são um pedido', () => {
  const CHUNKED = 'POST /v1/messages HTTP/1.1\r\nHost: x\r\nTransfer-Encoding: chunked\r\n\r\n';

  /** Escreve sem parar até a conexão cair; devolve o que voltou e a maior trava da linha principal. */
  async function despejar(porta: number, inicio: string, pedaco: string) {
    const { Worker } = await import('node:worker_threads'); // fora daqui, para não medir quem ataca
    const trabalhador = new Worker(`
      const { parentPort, workerData: { porta, inicio, pedaco } } = require('node:worker_threads');
      const s = require('node:net').connect(porta, '127.0.0.1');
      const lote = Buffer.from(pedaco.repeat(Math.ceil(1e6 / pedaco.length)));
      let lido = '', enviados = 0;
      const mandar = () => { while (!s.destroyed && enviados < 40e6) { enviados += lote.length; if (!s.write(lote)) return s.once('drain', mandar); } };
      s.on('error', () => {}).on('data', (d) => (lido += d)).on('close', () => parentPort.postMessage(lido));
      s.write(inicio); mandar();
    `, { eval: true, workerData: { porta, inicio, pedaco } });
    let maior = 0;
    let ultimo = performance.now();
    const relogio = setInterval(() => { const agora = performance.now(); maior = Math.max(maior, agora - ultimo); ultimo = agora; }, 5);
    const [lido] = (await once(trabalhador, 'message')) as [string];
    clearInterval(relogio);
    await trabalhador.terminate();
    return { status: lido.slice(9, 12), maior };
  }

  it.each([[0, 'com saldo'], [10, 'no teto']])('em pedaços de 1 byte sem `Content-Length`: 411, sem ler o resto (%s, %s)', async (gasto) => {
    const m = await montar();
    m.gastos[A] = gasto;
    const { status, maior } = await despejar(m.porta[A]!, CHUNKED, '1\r\n \r\n');
    expect(status).toBe('411');
    expect(maior).toBeLessThan(300); // antes, segundos
    expect(m.recebidos).toEqual([]);
  }, 60_000);

  it('blocos minúsculos depois do pedido não são lidos, e o pedido é atendido', async () => {
    const m = await montar(async (req, res) => { await esperar(300); return sse(comeco(), delta({ output_tokens: 10 }), FIM)(req, res); });
    const { status, maior } = await despejar(m.porta[A]!, bruto(corpoMinimo()) + CHUNKED, '1\r\n \r\n');
    expect(status).toBe('200');
    expect(maior).toBeLessThan(300);
    expect(m.recebidos).toHaveLength(1);
  }, 60_000);

  it('a recusa chega a quem ainda está enviando, pela porta local da sala, e o resto não é lido', async () => {
    const m = await montar();
    m.gastos[A] = 10;
    const local = await criarPortaLocal();
    encerramentos.push(() => local.fechar());
    let daPlataforma: net.Socket | undefined;
    const porta = await escutar(net.createServer({ allowHalfOpen: true }, (s) => m.portao.receber((daPlataforma = s), A)));
    for (let i = 0; i < 5; i++) {
      const socket = net.connect(porta, '127.0.0.1');
      await once(socket, 'connect');
      local.aceitar(socket);
      const resposta = await fetch(`http://127.0.0.1:${local.porta}/v1/messages`, { method: 'POST', body: 'x'.repeat(20 * 1024 * 1024) });
      expect(resposta.status).toBe(402);
      expect(resposta.headers.get('x-portao')).toBe('teto');
      expect(((await resposta.json()) as { error: { type: string } }).error.type).toBe('billing_error');
      expect(local.tetoAtingido()).toBe(true);
      expect(daPlataforma!.bytesRead).toBeLessThan(5 * 1024 * 1024);
    }
  }, 30_000);

  it('de byte em byte, o corpo é lido aos poucos, e chega certo', async () => {
    const m = await montar();
    let leituras = 0;
    const porta = await escutar(net.createServer({ allowHalfOpen: true }, (s) => { m.portao.receber(s, A); s.on('data', () => leituras++); }));
    const socket = net.connect(porta, '127.0.0.1').setNoDelay(true);
    const resposta = buffer(socket);
    const inicio = performance.now();
    for (const byte of Buffer.from(bruto(corpoMinimo({ system: 'x'.repeat(5000) })))) {
      socket.write(Buffer.from([byte]));
      await new Promise(setImmediate); // cada byte num envio
    }
    expect((await resposta).toString()).toMatch(/^HTTP\/1.1 200 /);
    expect(leituras).toBeLessThan(20 + (performance.now() - inicio) / 5);
    expect(JSON.parse(m.recebidos[0]!.corpo).system).toHaveLength(5000);
  });

  it('UTF-8 inválido: 400', async () => {
    const m = await montar();
    const socket = net.connect(m.porta[A]!, '127.0.0.1').on('error', () => {});
    const corpo = Buffer.concat([Buffer.from(`{"model":"${OPUS}","a":"`), Buffer.alloc(1000, 0xff), Buffer.from('"}')]);
    socket.write(`POST /v1/messages HTTP/1.1\r\nHost: x\r\nContent-Length: ${corpo.length}\r\n\r\n`);
    socket.write(corpo);
    expect((await buffer(socket)).toString()).toMatch(/^HTTP\/1.1 400 /);
    expect(m.recebidos).toEqual([]);
  });
});

describe('abandonadas', () => {
  const pensando = evento('content_block_start', { index: 0, content_block: { type: 'thinking', thinking: '', signature: '' } });
  const pensou = (delta: object) => evento('content_block_delta', { index: 0, delta: { type: 'thinking_delta', thinking: '', ...delta } });
  const BETA = 'thinking-token-count-2026-05-13';

  it.each([
    [undefined, BETA], ['a-1, b-2', `a-1, b-2,${BETA}`], [`a-1,${BETA}`, `a-1,${BETA}`],
  ])('a estimativa do pensamento é sempre pedida: %s', async (mandado, esperado) => {
    const { pedir, recebidos } = await montar();
    await pedir({}, { headers: mandado === undefined ? {} : { 'anthropic-beta': mandado } });
    expect(recebidos[0]!.cabecalhos['anthropic-beta']).toBe(esperado);
  });

  async function abandonar(m: Awaited<ReturnType<typeof montar>>, ate: string) {
    const pedido = m.abrir();
    const [res] = (await once(pedido, 'response')) as [IncomingMessage];
    let lido = '';
    res.on('error', () => {}).setEncoding('utf8').on('data', (p: string) => (lido += p));
    await vi.waitFor(() => expect(lido).toContain(ate));
    pedido.destroy();
  }

  const ferramenta = evento('content_block_start', { index: 1, content_block: { type: 'tool_use', id: 't', name: 'Write', input: {} } })
    + evento('content_block_delta', { index: 1, delta: { type: 'input_json_delta', partial_json: '' } });

  it('no pensamento com estimativa, cancela e conta a estimativa e o que ela ainda não dizia', async () => {
    const m = await montar(abrirFluxo(comeco(), pensando, pensou({ estimated_tokens: 500 }), pensou({ estimated_tokens: 700 })));
    await abandonar(m, '700');
    const saida = saidaDe((await m.portao.fecharConta(A))!.gastoUsd);
    expect(saida).toBeGreaterThan(1200);
    expect(saida).toBeLessThan(1700);
    await vi.waitFor(() => expect(m.cortadas).toHaveLength(1));
  });

  it.each([
    ['um pensamento sem estimativa', pensando + pensou({})], ['um parâmetro grande, que só chega pronto', texto('vou escrever') + ferramenta],
  ])('durante %s: cancela na hora e cobra pelo tempo', async (_caso, eventos) => {
    const m = await montar(abrirFluxo(comeco(), eventos));
    const pedido = m.abrir({ max_tokens: 5000 });
    const [res] = (await once(pedido, 'response')) as [IncomingMessage];
    const inicio = performance.now();
    await once(res.on('error', () => {}), 'data');
    await esperar(1000);
    pedido.destroy();
    const { gastoUsd } = (await m.portao.fecharConta(A, 1000))!;
    const segundos = (performance.now() - inicio) / 1000;
    await vi.waitFor(() => expect(m.cortadas).toHaveLength(1));
    expect(saidaDe(gastoUsd)).toBeGreaterThan(200); // a velocidade medida é de até 185 por segundo
    expect(saidaDe(gastoUsd)).toBeLessThan(400 * segundos + 10);
  });

  it('o tempo nunca cobra mais do que `max_tokens`', async () => {
    const m = await montar(abrirFluxo(comeco(), ferramenta));
    const pedido = m.abrir({ max_tokens: 50 });
    const [res] = (await once(pedido, 'response')) as [IncomingMessage];
    await once(res.on('error', () => {}), 'data');
    await esperar(600);
    pedido.destroy();
    expect(saidaDe((await m.portao.fecharConta(A))!.gastoUsd)).toBeCloseTo(50, 6);
  });

  it('sem streaming, calada até o prazo: cobra a entrada e a saída pelo tempo', async () => {
    const m = await montar(() => {}, {}, { prazos: { silencioMs: 700 } });
    const resposta = m.pedir({ stream: false, max_tokens: 100 });
    expect((await resposta).status).toBe(502);
    const { gastoUsd } = (await m.portao.fecharConta(A))!;
    const soEntrada = 1.1 * custoUsd(OPUS, uso({ escrita1h: 10_000 }));
    expect(gastoUsd - soEntrada).toBeGreaterThan(custoUsd(OPUS, uso({ saida: 100 })));
    expect(gastoUsd - soEntrada).toBeLessThan(0.01);
    expect(log()).toMatch(/estimad/);
  });

  it('sem streaming, um erro da Anthropic não custa nada, por mais que demore', async () => {
    const m = await montar(async (req, res) => { await esperar(300); return json(529, { type: 'error' })(req, res); });
    expect((await m.pedir({ stream: false })).status).toBe(529);
    expect((await m.portao.fecharConta(A))?.gastoUsd).toBe(0);
  });

  it('sem streaming, a conexão que cai depois do envio é cobrada: a entrada provável e o tempo', async () => {
    const m = await montar(async (_req, res) => { await esperar(300); res.destroy(); });
    expect((await m.pedir({ stream: false, max_tokens: 50 })).status).toBe(502);
    const { gastoUsd } = (await m.portao.fecharConta(A))!;
    expect(gastoUsd).toBeGreaterThan(custoUsd(OPUS, uso({ entrada: 10, saida: 50 })));
    expect(gastoUsd).toBeLessThan(custoUsd(OPUS, uso({ entrada: 1000, saida: 50 })));
  });

  it('sem streaming, cortada por encerrar: a entrada provável e a saída pelo tempo', async () => {
    const m = await montar(() => {});
    void m.abrir({ stream: false, max_tokens: 100, messages: [{ role: 'user', content: 'a'.repeat(100_000) }] });
    await vi.waitFor(() => expect(m.recebidos).toHaveLength(1));
    await esperar(500);
    await m.portao.encerrar(400);
    expect(m.gastos[A]).toBeCloseTo(custoUsd(OPUS, uso({ entrada: 40_000, saida: 100 })), 2);
  });

  it('encerrar antes do `message_start`: cobra a entrada provável, sem contar a imagem como texto', async () => {
    const m = await montar(() => {});
    const imagem = { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'A'.repeat(500_000) } };
    void m.abrir({ messages: [{ role: 'user', content: [{ type: 'tool_result', tool_use_id: 'x', content: [imagem] }, { type: 'text', text: 'a'.repeat(100_000) }] }] });
    await vi.waitFor(() => expect(m.recebidos).toHaveLength(1));
    await m.portao.encerrar(200);
    expect(m.gastos[A]).toBeGreaterThan(custoUsd(OPUS, uso({ entrada: 40_000 })));
    expect(m.gastos[A]).toBeLessThan(custoUsd(OPUS, uso({ entrada: 50_000 })));
  });

  it('a Anthropic lenta para começar não faz o "Parar" cobrar o máximo: espera até 5 minutos', async () => {
    const liberar = preso();
    const m = await montar(async (_req, res) => { await liberar.promise; abrirFluxo(comeco())(_req, res); });
    const pedido = m.abrir({ messages: [{ role: 'user', content: 'a'.repeat(100_000) }] });
    await vi.waitFor(() => expect(m.recebidos).toHaveLength(1));
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      pedido.destroy();
      await esperar(100);
      vi.advanceTimersByTime(290_000);
      await esperar(100);
      expect(m.cortadas).toEqual([]);
    } finally {
      vi.useRealTimers();
    }
    liberar.resolve();
    expect((await m.portao.fecharConta(A))?.gastoUsd).toBeLessThan(0.01);
  });

  it('sem `message_start` no prazo, cancela, cobra a entrada estimada pelo corpo e avisa', async () => {
    const m = await montar(() => {}, {}, { prazos: { usoMs: 100 } });
    const pedido = m.abrir({ messages: [{ role: 'user', content: 'a'.repeat(100_000) }] });
    await vi.waitFor(() => expect(m.recebidos).toHaveLength(1));
    pedido.destroy();
    const { gastoUsd } = (await m.portao.fecharConta(A))!;
    await vi.waitFor(() => expect(m.cortadas).toHaveLength(1));
    expect(gastoUsd).toBeGreaterThanOrEqual(custoUsd(OPUS, uso({ entrada: 100_000 })));
    expect(gastoUsd).toBeLessThan(1.1);
    expect(log()).toContain(A);
    expect(log()).toMatch(/estimad/);
  });

  it('a sala que para de ler não atrasa a conta: tudo o que a Anthropic mandou é contado', async () => {
    const TOTAL = 2400;
    const m = await montar(async (_req, res) => {
      res.writeHead(200, { 'content-type': 'text/event-stream' }).write(comeco());
      for (let i = 0; i < TOTAL; i++) if (!res.write(comEnchimento('xxx', 3000))) await once(res, 'drain');
    });
    const pedido = m.abrir();
    const [res] = (await once(pedido, 'response')) as [IncomingMessage];
    res.on('error', () => {}).pause();
    await esperar(1000);
    pedido.destroy();
    const { gastoUsd } = (await m.portao.fecharConta(A))!;
    expect(gastoUsd).toBeGreaterThan(0.99 * custoUsd(OPUS, uso({ entrada: 1000, saida: TOTAL })));
  }, 20_000);

  it('a que fica sem ler é cancelada depois de um prazo curto, sem encher a memória', async () => {
    const m = await montar(abrirFluxo(comeco(), comEnchimento('x'.repeat(3000), 6 * 1024 * 1024)), {}, { prazos: { leituraMs: 100 } });
    const inicio = performance.now();
    const pedido = m.abrir();
    const [res] = (await once(pedido, 'response')) as [IncomingMessage];
    res.on('error', () => {}).pause();
    await vi.waitFor(() => expect(m.cortadas).toHaveLength(1), 3000);
    const saida = saidaDe((await m.portao.fecharConta(A))!.gastoUsd);
    expect(saida).toBeGreaterThan(999);
    expect(saida).toBeLessThan(1002 + 0.3 * (performance.now() - inicio));
  });
});

describe('o que já foi gerado não se perde', () => {
  it('grava a parcial de tempos em tempos, e o total termina no valor real, mesmo que ela passe dele', async () => {
    const liberar = preso();
    const m = await montar(async (_req, res) => {
      res.writeHead(200, { 'content-type': 'text/event-stream' }).write(comeco());
      for (let i = 0; i < 5; i++) { res.write(texto('x'.repeat(3000))); await esperar(40); }
      await liberar.promise;
      res.end(delta({ output_tokens: 2000 }) + FIM);
    }, {}, { prazos: { parcialMs: 50 } });
    const resposta = m.pedir();
    await vi.waitFor(() => expect(m.gastos[A]).toBeGreaterThan(custoUsd(OPUS, uso({ entrada: 1000, saida: 3000 }))));
    expect(m.gravacoes.length).toBeLessThanOrEqual(6);
    liberar.resolve();
    await resposta;
    expect(m.gastos[A]).toBeCloseTo(custoUsd(OPUS, uso({ entrada: 1000, saida: 2000 })), 12);
  });

  it('encerrar fecha as chamadas, grava as contas e o que estava pendente, e recusa as novas', async () => {
    const m = await montar(abrirFluxo(comeco(), texto('x'.repeat(3000))), {}, { esperaParaRegravarMs: 60_000 });
    m.banco.gravar = async () => { throw new Error('banco fora'); };
    const inicio = performance.now();
    const [res] = (await once(m.abrir(), 'response')) as [IncomingMessage];
    await once(res.on('error', () => {}), 'data');
    await vi.waitFor(() => expect(log()).toContain('banco fora'));
    m.banco.gravar = async () => {};
    await m.portao.encerrar(2000);
    expect(saidaDe(m.gastos[A]!)).toBeGreaterThan(999);
    expect(saidaDe(m.gastos[A]!)).toBeLessThan(1002 + 0.3 * (performance.now() - inicio));
    await vi.waitFor(() => expect(m.cortadas).toHaveLength(1));
    const pedido = m.abrir();
    // A queda também serve: `once` a tomaria por falha, porque o cliente a informa com 'error'.
    const fim = await new Promise<IncomingMessage | undefined>((resolver) => {
      pedido.once('response', resolver).once('close', () => resolver(undefined));
    });
    if (fim) expect(fim.statusCode).toBe(503);
    expect(m.recebidos).toHaveLength(1);
  });

  it('encerrar não passa do prazo, com a Anthropic calada e o banco parado', async () => {
    const m = await montar(() => {});
    void m.abrir();
    await vi.waitFor(() => expect(m.recebidos).toHaveLength(1));
    m.banco.gravar = () => new Promise(() => {});
    const inicio = performance.now();
    await m.portao.encerrar(300);
    expect(performance.now() - inicio).toBeLessThan(1500);
    await vi.waitFor(() => expect(m.cortadas).toHaveLength(1));
  });
});

it('encerrar no meio de uma conferência ainda grava o pendente', async () => {
  const m = await montar(undefined, {}, { esperaParaRegravarMs: 60_000 });
  m.banco.gravar = async () => { throw new Error('banco fora'); };
  await m.pedir({}, { sala: B });
  m.banco.gravar = async () => {};
  const pesado = `{"model":"${OPUS}","a":[${'["é"],'.repeat(60_000)}"${'\\n'.repeat(14 * 1024 * 1024)}"]}`;
  m.abrir(pesado);
  await esperar(150);
  const inicio = performance.now();
  await m.portao.encerrar(200);
  expect(performance.now() - inicio).toBeLessThan(1500);
  expect(m.gastos[B]).toBeGreaterThan(0);
  expect(log()).not.toMatch(/Falha no portão|parando/);
}, 20_000);

describe('a chave num fluxo', () => {
  it.each([1, 7, 64])('não chega à sala, mesmo partida em pedaços de %i', async (tamanho) => {
    const tudo = Buffer.from(comeco() + evento('error', { error: { type: 'api_error', message: `ação com ${CHAVES[A]} recusada` } }));
    const { abrir } = await montar(async (_req, res) => {
      res.socket!.setNoDelay(true);
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      for (let i = 0; i < tudo.length; i += tamanho) { res.write(tudo.subarray(i, i + tamanho)); await new Promise(setImmediate); }
      res.end();
    });
    const [res] = (await once(abrir(), 'response')) as [IncomingMessage];
    const lido = (await buffer(res)).toString();
    expect(lido).not.toContain(CHAVES[A]);
    expect(lido).toContain('ação com [removido] recusada');
  });

  it('nem quando o fluxo acaba sem fechar o evento', async () => {
    const { pedir } = await montar(sse(comeco(), `data: ${CHAVES[A]}`));
    const { texto: lido } = await pedir();
    expect(lido).not.toContain(CHAVES[A]);
    expect(lido).toContain('data: [removido]');
  });
});
