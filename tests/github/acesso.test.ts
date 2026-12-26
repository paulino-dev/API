import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buffer } from 'node:stream/consumers';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { executarProcesso } from '../../src/comando.js';
import { conferirAcesso, conferirBranch } from '../../src/github/acesso.js';
import { escutar } from '../apoio/servico-falso.js';

const CHAVE = 'ghp_chaveinventada123';
const REPOSITORIO = 'https://github.com/exemplo/loja.git';

let status: { gravar: number; ler: number };
let cabecalhos: Record<string, string>;
let pedidos: { caminho?: string; autorizacao?: string }[];
let servidor: Awaited<ReturnType<typeof escutar>>;

beforeEach(async () => {
  pedidos = [];
  cabecalhos = {};
  status = { gravar: 200, ler: 200 };
  servidor = await escutar(createServer((pedido, resposta) => {
    pedidos.push({ caminho: pedido.url, autorizacao: pedido.headers.authorization });
    resposta.writeHead(pedido.url!.endsWith('git-receive-pack') ? status.gravar : status.ler, cabecalhos).end('resposta');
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

  it.each<Record<string, string>>([{ 'retry-after': '60' }, { 'x-ratelimit-remaining': '0' }])('403 por excesso de pedidos não é recusa: %j', async (deLimite) => {
    status = { gravar: 403, ler: 403 };
    cabecalhos = deLimite;
    expect(await conferirAcesso(REPOSITORIO, CHAVE)).toBe('desconhecida');
    expect(await conferirBranch(REPOSITORIO, 'main', CHAVE)).toBe('desconhecida');
    cabecalhos = { 'x-ratelimit-remaining': '10' };
    expect(await conferirAcesso(REPOSITORIO, CHAVE)).toBe('recusada');
    expect(await conferirBranch(REPOSITORIO, 'main', CHAVE)).toBe('sem-acesso');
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

/** O servidor do próprio git: diz se a pergunta está certa. */
async function servirRepositorio(raiz: string) {
  return escutar(createServer(async (pedido, resposta) => {
    const corpo = await buffer(pedido);
    const [caminho = '', consulta = ''] = pedido.url!.split('?');
    const filho = spawn('git', ['http-backend'], {
      env: {
        PATH: process.env.PATH, GIT_PROJECT_ROOT: raiz, GIT_HTTP_EXPORT_ALL: '1', PATH_INFO: caminho.replace('/exemplo', ''), QUERY_STRING: consulta,
        REQUEST_METHOD: pedido.method, CONTENT_TYPE: pedido.headers['content-type'] ?? '', CONTENT_LENGTH: String(corpo.length),
        GIT_PROTOCOL: String(pedido.headers['git-protocol'] ?? ''),
      },
    });
    filho.stdin.end(corpo);
    const saida = await buffer(filho.stdout);
    const fim = saida.indexOf('\r\n\r\n');
    const status = /^Status: (\d+)/m.exec(saida.toString('latin1', 0, fim))?.[1] ?? '200';
    resposta.writeHead(Number(status)).end(saida.subarray(fim + 4));
  }));
}

describe('conferirBranch', () => {
  it('num servidor do git, acha só a que existe com o nome exato', async () => {
    const raiz = mkdtempSync(join(tmpdir(), 'api-acesso-'));
    const git = async (...argumentos: string[]) => {
      const { codigo, saida, erro } = await executarProcesso('git', ['-C', raiz, ...argumentos]);
      expect(codigo, erro).toBe(0);
      return saida.trim();
    };
    await git('init', '-q', '--bare', '-b', 'main', 'loja.git');
    await git('init', '-q', '--bare', 'vazio.git');
    const naLoja = (...argumentos: string[]) => git('-C', 'loja.git', ...argumentos);
    const arvore = await naLoja('hash-object', '-w', '-t', 'tree', '/dev/null');
    const commit = await naLoja('-c', 'user.name=x', '-c', 'user.email=x@x.invalid', 'commit-tree', arvore, '-m', 'x');
    for (const branch of ['main', 'homologacao/versão-2', 'teste-antigo']) await naLoja('update-ref', `refs/heads/${branch}`, commit);
    await naLoja('update-ref', 'refs/tags/etiqueta', commit);

    const doGit = await servirRepositorio(raiz);
    vi.unstubAllGlobals();
    const buscar = fetch;
    vi.stubGlobal('fetch', (endereco: string, opcoes?: RequestInit) =>
      buscar(endereco.replace('https://github.com', `http://${doGit.endereco.host}:${doGit.endereco.porta}`), opcoes));
    try {
      for (const branch of ['main', 'homologacao/versão-2', 'teste-antigo']) expect(await conferirBranch(REPOSITORIO, branch, CHAVE), branch).toBe('existe');
      for (const branch of ['teste', 'homologacao', 'Main', 'etiqueta', 'refs/heads/main']) expect(await conferirBranch(REPOSITORIO, branch, CHAVE), branch).toBe('nao-existe');
      expect(await conferirBranch('https://github.com/exemplo/vazio.git', 'main', CHAVE)).toBe('nao-existe');
      expect(await conferirBranch('https://github.com/exemplo/nenhum.git', 'main', CHAVE)).toBe('sem-acesso');
    } finally {
      await doGit.parar();
      rmSync(raiz, { recursive: true, force: true });
    }
  });

  it.each([[401, 'chave-recusada'], [403, 'sem-acesso'], [404, 'sem-acesso'], [500, 'desconhecida'], [301, 'desconhecida'], [200, 'desconhecida']])(
    '%i: %s', async (codigo, esperada) => {
      status = { gravar: 200, ler: codigo };
      expect(await conferirBranch(REPOSITORIO, 'main', CHAVE)).toBe(esperada); // no 200, o corpo não é do git
      expect(pedidos).toEqual([{ caminho: '/exemplo/loja.git/git-upload-pack', autorizacao: expect.stringMatching(/^Basic /) }]);
    },
  );
});
