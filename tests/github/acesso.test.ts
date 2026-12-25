import { createServer } from 'node:http';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { conferirAcesso } from '../../src/github/acesso.js';
import { escutar } from '../apoio/servico-falso.js';

const CHAVE = 'ghp_chaveinventada123';
const REPOSITORIO = 'https://github.com/exemplo/loja.git';

let status: { gravar: number; ler: number };
let pedidos: { caminho?: string; autorizacao?: string }[];
let servidor: Awaited<ReturnType<typeof escutar>>;

beforeEach(async () => {
  pedidos = [];
  status = { gravar: 200, ler: 200 };
  servidor = await escutar(createServer((pedido, resposta) => {
    pedidos.push({ caminho: pedido.url, autorizacao: pedido.headers.authorization });
    resposta.writeHead(pedido.url!.endsWith('git-receive-pack') ? status.gravar : status.ler).end('resposta');
  }));
  const { host, porta } = servidor.endereco;
  const buscar = fetch;
  vi.stubGlobal('fetch', (endereco: string, opcoes?: RequestInit) =>
    buscar(endereco.replace('https://github.com', `http://${host}:${porta}`), opcoes));
});

afterEach(async () => {
  vi.unstubAllGlobals();
  if (servidor) await servidor.parar();
});

describe('conferirAcesso', () => {
  it.each([
    [200, 200, 'grava'],
    [403, 200, 'so-le'],
    [401, 401, 'recusada'],
    [403, 401, 'recusada'],
    [403, 403, 'recusada'],
    [404, 404, 'recusada'],
    [500, 200, 'desconhecida'],
    [403, 503, 'desconhecida'],
    [429, 200, 'desconhecida'],
  ])('gravar %i e ler %i: %s', async (gravar, ler, esperada) => {
    status = { gravar, ler };
    expect(await conferirAcesso(REPOSITORIO, CHAVE)).toBe(esperada);
  });

  it('pergunta como o git, com a chave só no cabeçalho', async () => {
    status = { gravar: 403, ler: 200 };
    await conferirAcesso(REPOSITORIO, CHAVE);
    const autorizacao = `Basic ${Buffer.from(`x-access-token:${CHAVE}`).toString('base64')}`;
    expect(pedidos).toEqual([
      { caminho: '/exemplo/loja.git/info/refs?service=git-receive-pack', autorizacao },
      { caminho: '/exemplo/loja.git/info/refs?service=git-upload-pack', autorizacao },
    ]);
  });

  it('se a conexão cai, a permissão é desconhecida', async () => {
    const queda = await escutar(createServer((pedido) => pedido.socket.destroy()));
    const { host, porta } = queda.endereco;
    vi.unstubAllGlobals();
    const buscar = fetch;
    vi.stubGlobal('fetch', (endereco: string, opcoes?: RequestInit) =>
      buscar(endereco.replace('https://github.com', `http://${host}:${porta}`), opcoes));
    expect(await conferirAcesso(REPOSITORIO, CHAVE)).toBe('desconhecida');
    await queda.parar();
  });
});
