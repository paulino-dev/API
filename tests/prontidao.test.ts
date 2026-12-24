import { once } from 'node:events';
import http, { type RequestListener } from 'node:http';
import net, { type AddressInfo } from 'node:net';
import { afterEach, expect, it } from 'vitest';
import { verificarProntidao } from '../src/prontidao.js';
import type { Endereco } from '../src/salas/gerente.js';

const encerramentos: (() => void)[] = [];
afterEach(() => {
  for (const encerrar of encerramentos.splice(0)) encerrar();
});

async function subirAplicacao(tratar: RequestListener): Promise<Endereco> {
  const servidor = http.createServer(tratar).listen(0, '127.0.0.1');
  await once(servidor, 'listening');
  encerramentos.push(() => {
    servidor.close();
    servidor.closeAllConnections();
  });
  return { host: '127.0.0.1', porta: (servidor.address() as AddressInfo).port };
}

it('faz GET no caminho e devolve o status', async () => {
  let recebido = '';
  const aplicacao = await subirAplicacao((req, res) => {
    recebido = `${req.method} ${req.url}`;
    res.writeHead(418).end('corpo');
  });
  expect(await verificarProntidao(aplicacao, '/conta/entrar?a=1')).toBe(418);
  expect(recebido).toBe('GET /conta/entrar?a=1');
});

it('não segue redirecionamento', async () => {
  const caminhos: (string | undefined)[] = [];
  const aplicacao = await subirAplicacao((req, res) => {
    caminhos.push(req.url);
    res.writeHead(302, { Location: '/outra' }).end();
  });
  expect(await verificarProntidao(aplicacao, '/')).toBe(302);
  expect(caminhos).toEqual(['/']);
});

it('devolve o status sem esperar o fim do corpo, e encerra no prazo a conexão de um corpo sem fim', async () => {
  let fechou: Promise<unknown> | undefined;
  const aplicacao = await subirAplicacao((_req, res) => {
    fechou = once(res, 'close');
    res.write('começo');
  });
  expect(await verificarProntidao(aplicacao, '/', 100)).toBe(200);
  await fechou;
});

it('devolve undefined quando a conexão é recusada', async () => {
  const servidor = net.createServer().listen(0, '127.0.0.1');
  await once(servidor, 'listening');
  const { port } = servidor.address() as AddressInfo;
  servidor.close();
  await once(servidor, 'close');
  expect(await verificarProntidao({ host: '127.0.0.1', porta: port }, '/')).toBeUndefined();
});

it('devolve undefined quando a conexão cai sem resposta', async () => {
  const aplicacao = await subirAplicacao((req) => req.socket.destroy());
  expect(await verificarProntidao(aplicacao, '/')).toBeUndefined();
});

it('devolve undefined quando o status não chega no prazo', async () => {
  const aplicacao = await subirAplicacao(() => {});
  expect(await verificarProntidao(aplicacao, '/', 50)).toBeUndefined();
});

it('devolve undefined, sem rejeitar, para um caminho que o cliente HTTP recusa', async () => {
  const aplicacao = await subirAplicacao((_req, res) => res.end());
  expect(await verificarProntidao(aplicacao, '/com espaço')).toBeUndefined();
});
