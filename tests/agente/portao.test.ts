import { once } from 'node:events';
import http, { type IncomingMessage } from 'node:http';
import net, { type AddressInfo } from 'node:net';
import { buffer } from 'node:stream/consumers';
import { setTimeout as esperar } from 'node:timers/promises';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ambienteDoSdk, criarPortaLocal } from '../../agente/src/portao.ts';
import { criarServidorDoAgente } from '../../agente/src/servidor.ts';
import { ConversaFalsa, escutar, TOKEN } from '../apoio/servico-falso.js';

const encerramentos: (() => unknown)[] = [];
afterEach(async () => { for (const encerrar of encerramentos.splice(0).reverse()) await encerrar(); });

/** O lado da plataforma: um HTTP que atende por conexões que ele mesmo abre. */
async function montar(tratar: http.RequestListener, prazoDaConexaoMs?: number) {
  const local = await criarPortaLocal({ prazoDaConexaoMs });
  const plataforma = http.createServer(tratar);
  const ponte = net.createServer((s) => local.aceitar(s));
  const { endereco, parar } = await escutar(ponte);
  encerramentos.push(() => local.fechar(), parar);
  async function conectar() {
    const socket = net.connect(endereco.porta, endereco.host);
    const aceita = once(ponte, 'connection');
    await Promise.all([once(socket, 'connect'), aceita]);
    plataforma.emit('connection', socket.on('error', () => {}));
    return socket;
  }
  const pedir = (corpo = '{}', caminho = '/v1/messages?beta=true') => {
    const pedido = http.request({ host: '127.0.0.1', port: local.porta, path: caminho, method: 'POST', agent: false, headers: { 'x-a': '1', authorization: 'Bearer sala' } });
    pedido.on('error', () => {});
    pedido.end(corpo);
    return pedido;
  };
  const responder = async (corpo?: string) => {
    const [res] = (await once(pedir(corpo), 'response')) as [IncomingMessage];
    return { status: res.statusCode, cabecalhos: res.headers, texto: (await buffer(res)).toString() };
  };
  return { local, conectar, pedir, responder };
}

describe('porta local do portão', () => {
  it('leva o pedido por uma conexão da plataforma e traz a resposta aos poucos', async () => {
    const liberar = Promise.withResolvers<void>();
    const vistos: unknown[] = [];
    const { conectar, pedir } = await montar(async (req, res) => {
      vistos.push(req.method, req.url, req.headers['x-a'], req.headers.connection, (await buffer(req)).toString());
      res.writeHead(200, { 'x-b': '2' }).write('um');
      await liberar.promise;
      res.end('dois');
    });
    await conectar();
    const [res] = (await once(pedir('{"a":"é"}'), 'response')) as [IncomingMessage];
    expect(res.headers['x-b']).toBe('2');
    const [parte] = await once(res, 'data');
    expect(String(parte)).toBe('um');
    liberar.resolve();
    expect((await buffer(res)).toString()).toBe('dois');
    expect(vistos).toEqual(['POST', '/v1/messages?beta=true', '1', 'close', '{"a":"é"}']);
  });

  it('manda sempre o tamanho do corpo, mesmo que o agente não o diga', async () => {
    const vistos: http.IncomingHttpHeaders[] = [];
    const { local, conectar } = await montar((req, res) => { vistos.push(req.headers); req.pipe(res); });
    await conectar();
    const pedido = http.request({ host: '127.0.0.1', port: local.porta, method: 'POST', agent: false });
    pedido.write('a');
    pedido.end('é');
    const [res] = (await once(pedido, 'response')) as [IncomingMessage];
    expect((await buffer(res)).toString()).toBe('aé');
    expect(vistos[0]).toMatchObject({ 'content-length': '3' });
    expect(vistos[0]).not.toHaveProperty('transfer-encoding');
  });

  it('só escuta em 127.0.0.1', async () => {
    const { local } = await montar(() => {});
    const socket = net.connect(local.porta, '127.0.0.2');
    const [erro] = await once(socket, 'error');
    expect(erro.code).toBe('ECONNREFUSED');
  });

  it('sem conexão livre, espera por uma; no prazo, 503', async () => {
    const { conectar, responder } = await montar((_req, res) => res.end('ok'), 200);
    const espera = responder();
    await esperar(50);
    await conectar();
    expect(await espera).toMatchObject({ status: 200, texto: 'ok' });
    const semNinguem = await responder();
    expect(semNinguem.status).toBe(503);
    expect(JSON.parse(semNinguem.texto)).toEqual({ type: 'error', error: { type: 'api_error', message: expect.any(String) } });
  });

  it('não usa a conexão que caiu enquanto estava livre', async () => {
    const { conectar, responder } = await montar((_req, res) => res.end('ok'), 200);
    const caida = await conectar();
    caida.destroy();
    await esperar(30);
    await conectar();
    expect(await responder()).toMatchObject({ status: 200, texto: 'ok' });
  });

  it('a que cai antes de responder vira 502; no meio da resposta, a queda aparece; nenhuma é repetida', async () => {
    let chamadas = 0;
    const { conectar, responder, pedir } = await montar((req, res) => {
      if (++chamadas === 1) return void req.socket.destroy();
      res.writeHead(200, { 'content-type': 'text/event-stream' }).write('começo');
      setTimeout(() => res.destroy(), 30);
    });
    await conectar();
    await conectar();
    await conectar();
    expect((await responder()).status).toBe(502);
    const [res] = (await once(pedir(), 'response')) as [IncomingMessage];
    await expect(buffer(res)).rejects.toThrow();
    await esperar(50);
    expect(chamadas).toBe(2);
  });

  it('o agente que desiste derruba a conexão, para a plataforma cancelar a chamada', async () => {
    const chegou = Promise.withResolvers<void>();
    const { conectar, pedir } = await montar(() => chegou.resolve());
    const socket = await conectar();
    const pedido = pedir();
    await chegou.promise;
    const fechou = once(socket, 'close');
    pedido.destroy();
    await fechou;
  });

  it('o que desiste na fila não gasta a conexão que chegar', async () => {
    const { conectar, pedir, responder } = await montar((_req, res) => res.end('ok'), 1000);
    const pedido = pedir();
    await esperar(30);
    pedido.destroy();
    await esperar(30);
    await conectar();
    expect(await responder()).toMatchObject({ status: 200 });
  });

  it('anota o teto, e esquece quando outra chamada começa', async () => {
    const respostas = [[402, { 'x-portao': 'teto' }], [402, {}], [200, {}]] as const;
    let i = 0;
    const { local, conectar, responder } = await montar((_req, res) => {
      const [status, cabecalhos] = respostas[i++]!;
      res.writeHead(status, cabecalhos).end('{}');
    });
    expect(local.tetoAtingido()).toBe(false);
    for (const esperado of [true, false, false]) {
      await conectar();
      await responder();
      expect(local.tetoAtingido()).toBe(esperado);
    }
  });
});

it('o SDK recebe o endereço da porta local e uma credencial que não é segredo', () => {
  expect(ambienteDoSdk({ PATH: '/bin' }, 4321)).toEqual({
    PATH: '/bin', ANTHROPIC_BASE_URL: 'http://127.0.0.1:4321', ANTHROPIC_AUTH_TOKEN: 'sala', CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
  });
});

describe('GET /portao', () => {
  async function subir(comPortao = true) {
    const aceitos: net.Socket[] = [];
    const servidor = criarServidorDoAgente(new ConversaFalsa(), TOKEN, comPortao ? { aceitarPortao: (s) => aceitos.push(s) } : {});
    const { endereco, parar } = await escutar(servidor);
    encerramentos.push(parar);
    const pedir = async (caminho: string, authorization: string, upgrade = 'portao') => {
      const socket = net.connect(endereco.porta, endereco.host);
      encerramentos.push(() => socket.destroy());
      socket.write(`GET ${caminho} HTTP/1.1\r\nHost: x\r\nAuthorization: ${authorization}\r\nConnection: Upgrade\r\nUpgrade: ${upgrade}\r\n\r\n`);
      const [dados] = await once(socket, 'data');
      return { linha: String(dados).split('\r\n')[0], socket };
    };
    return { aceitos, pedir };
  }

  it('entrega a conexão a quem tem o token', async () => {
    const { aceitos, pedir } = await subir();
    const { linha, socket } = await pedir('/portao', `Bearer ${TOKEN}`);
    expect(linha).toBe('HTTP/1.1 101 Switching Protocols');
    await vi.waitFor(() => expect(aceitos).toHaveLength(1));
    aceitos[0]!.write('oi');
    expect(String((await once(socket, 'data'))[0])).toBe('oi');
  });

  it.each([
    ['/portao', 'Bearer errado', 'portao', 401], ['/nada', `Bearer ${TOKEN}`, 'portao', 404], ['/portao', `Bearer ${TOKEN}`, 'websocket', 404],
  ])('%s com %s e %s: %i', async (caminho, autorizacao, protocolo, status) => {
    const { aceitos, pedir } = await subir();
    const { linha, socket } = await pedir(caminho, autorizacao, protocolo);
    expect(linha).toContain(` ${status} `);
    if (!socket.closed) await once(socket, 'close');
    expect(aceitos).toEqual([]);
  });
});
