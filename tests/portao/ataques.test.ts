import { once } from 'node:events';
import type { IncomingMessage } from 'node:http';
import net from 'node:net';
import { buffer } from 'node:stream/consumers';
import { setTimeout as esperar } from 'node:timers/promises';
import { describe, expect, it, vi } from 'vitest';
import { custoUsd } from '../../src/portao/precos.js';
import {
  A, B, CHAVES, comeco, delta, evento, FIM, json, montar, OPUS, registro, sse, texto, uso, type Tratar,
} from '../apoio/portao-falso.js';

const log = () => registro.flat().map(String).join('\n');
const preso = () => Promise.withResolvers<void>();
/** Responde só quando liberada. */
const quando = (liberada: Promise<void>, depois: Tratar = sse(comeco(), delta({ output_tokens: 10 }), FIM)): Tratar =>
  async (req, res) => { await liberada; return depois(req, res); };
const abrirFluxo = (...partes: string[]): Tratar => (_req, res) => {
  res.writeHead(200, { 'content-type': 'text/event-stream' }).write(partes.join(''));
};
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
    let maior = 0;
    let ultimo = performance.now();
    const relogio = setInterval(() => { const agora = performance.now(); maior = Math.max(maior, agora - ultimo); ultimo = agora; }, 5);
    await esperar(20);
    maior = 0;
    const respostas = await Promise.all([1, 2, 3, 4, 5, 6].map((i) => pedir(corpo, { sala: i % 2 ? A : B })));
    clearInterval(relogio);
    expect(respostas.map(({ status }) => status)).toEqual([413, 413, 413, 413, 413, 413]);
    expect(respostas[0]!.erro().type).toBe('request_too_large');
    expect(maior).toBeLessThan(1000); // folga para a máquina carregada: antes eram vários segundos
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

  it('depois de enviado, o corpo não fica na memória enquanto a resposta não vem', async () => {
    const { setFlagsFromString } = await import('node:v8');
    const { runInNewContext } = await import('node:vm');
    setFlagsFromString('--expose-gc');
    const coletar = runInNewContext('gc') as () => void;
    const liberar = preso();
    let chegou = false;
    const { abrir, recebidos } = await montar(async (req, res) => {
      req.corpo = ''; // o da Anthropic falsa também ocupa
      chegou = true;
      return quando(liberar.promise)(req, res);
    }, {}, {});
    const antes = process.memoryUsage();
    const pedido = abrir({ x: 'x'.repeat(25 * 1024 * 1024) });
    const resposta = once(pedido, 'response');
    await vi.waitFor(() => expect(chegou).toBe(true), 10_000);
    recebidos.length = 0;
    await esperar(100);
    coletar();
    await esperar(50);
    coletar();
    const depois = process.memoryUsage();
    expect(depois.heapUsed + depois.external - antes.heapUsed - antes.external).toBeLessThan(10 * 1024 * 1024);
    liberar.resolve();
    ((await resposta) as [IncomingMessage])[0].resume();
  }, 20_000);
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

  it('no pensamento com estimativa, cancela e conta a estimativa e o que ela ainda não dizia', async () => {
    const m = await montar(abrirFluxo(comeco(), pensando, pensou({ estimated_tokens: 500 }), pensou({ estimated_tokens: 700 })));
    await abandonar(m, '700');
    expect((await m.portao.fecharConta(A))?.gastoUsd).toBeCloseTo(custoUsd(OPUS, uso({ entrada: 1000, saida: 1200 + 200 })), 12);
    await vi.waitFor(() => expect(m.cortadas).toHaveLength(1));
  });

  it('no pensamento sem estimativa, deixa terminar e conta o real', async () => {
    const liberar = preso();
    const m = await montar(async (_req, res) => {
      res.writeHead(200, { 'content-type': 'text/event-stream' }).write(comeco() + pensando + pensou({}));
      await liberar.promise;
      res.end(delta({ output_tokens: 5000 }) + FIM);
    });
    await abandonar(m, 'thinking_delta');
    await esperar(80);
    expect(m.cortadas).toEqual([]);
    liberar.resolve();
    expect((await m.portao.fecharConta(A))?.gastoUsd).toBeCloseTo(custoUsd(OPUS, uso({ entrada: 1000, saida: 5000 })), 12);
  });

  it('se ele não terminar no prazo, cancela e cobra a saída inteira, com aviso', async () => {
    const m = await montar(abrirFluxo(comeco(), pensando, pensou({})), {}, { prazos: { pensamentoMs: 100 } });
    const pedido = m.abrir({ max_tokens: 2000 });
    const [res] = (await once(pedido, 'response')) as [IncomingMessage];
    await once(res.on('error', () => {}), 'data');
    pedido.destroy();
    expect((await m.portao.fecharConta(A))?.gastoUsd).toBeCloseTo(
      custoUsd(OPUS, uso({ entrada: 1000 })) + 1.1 * custoUsd(OPUS, uso({ saida: 2000 })), 12);
    await vi.waitFor(() => expect(m.cortadas).toHaveLength(1));
    expect(log()).toMatch(/pensamento/);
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
      for (let i = 0; i < TOTAL; i++) if (!res.write(texto('x'.repeat(3000)))) await once(res, 'drain');
    });
    const pedido = m.abrir();
    const [res] = (await once(pedido, 'response')) as [IncomingMessage];
    res.on('error', () => {}).pause();
    await esperar(1000);
    pedido.destroy();
    const { gastoUsd } = (await m.portao.fecharConta(A))!;
    expect(gastoUsd).toBeGreaterThan(0.99 * custoUsd(OPUS, uso({ entrada: 1000, saida: TOTAL * 1000 })));
  }, 20_000);

  it('a que fica sem ler é cancelada depois de um prazo curto, sem encher a memória', async () => {
    const m = await montar(async (_req, res) => {
      res.writeHead(200, { 'content-type': 'text/event-stream' }).write(comeco() + texto('x'.repeat(6 * 1024 * 1024)));
    }, {}, { prazos: { leituraMs: 100 } });
    const pedido = m.abrir();
    const [res] = (await once(pedido, 'response')) as [IncomingMessage];
    res.on('error', () => {}).pause();
    await vi.waitFor(() => expect(m.cortadas).toHaveLength(1), 3000);
    expect((await m.portao.fecharConta(A))?.gastoUsd).toBeCloseTo(custoUsd(OPUS, uso({ entrada: 1000, saida: 2 * 1024 * 1024 })), 6);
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
    const [res] = (await once(m.abrir(), 'response')) as [IncomingMessage];
    await once(res.on('error', () => {}), 'data');
    await vi.waitFor(() => expect(log()).toContain('banco fora'));
    m.banco.gravar = async () => {};
    await m.portao.encerrar(2000);
    expect(m.gastos[A]).toBeCloseTo(custoUsd(OPUS, uso({ entrada: 1000, saida: 1000 })), 12);
    await vi.waitFor(() => expect(m.cortadas).toHaveLength(1));
    const pedido = m.abrir();
    const [fim] = await Promise.race([once(pedido, 'response'), once(pedido, 'close')]) as [IncomingMessage | undefined];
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
