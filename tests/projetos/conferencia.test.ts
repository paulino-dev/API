import { createServer } from 'node:http';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { conferirCadastro, type ACadastrar } from '../../src/projetos/conferencia.js';
import { CHAVES } from '../apoio/projeto-de-teste.js';
import { escutar } from '../apoio/servico-falso.js';

const REPOSITORIO = 'https://github.com/exemplo/loja.git';
const TUDO: ACadastrar = { repositorio: REPOSITORIO, branch: 'main', mudou: ['repositorio', 'branch', 'github', 'anthropic'] };
const COMMIT = 'a'.repeat(40);

type Pedido = { caminho: string; cabecalhos: Record<string, unknown> };
let pedidos: Pedido[];
let status: { github: number; anthropic: number };
let branches: string[];
let servidor: Awaited<ReturnType<typeof escutar>>;

/** Faz o papel dos dois serviços; o caminho diz de qual é o pedido. */
function desviar({ host, porta }: { host: string; porta: number }) {
  vi.unstubAllGlobals();
  const buscar = fetch;
  vi.stubGlobal('fetch', (endereco: string, opcoes?: RequestInit) => {
    expect(endereco).toMatch(/^https:\/\/(github\.com|api\.anthropic\.com)\//);
    return buscar(endereco.replace(/^https:\/\/[^/]+/, `http://${host}:${porta}`), opcoes);
  });
}

beforeEach(async () => {
  pedidos = [];
  status = { github: 200, anthropic: 200 };
  branches = ['main', 'main2'];
  servidor = await escutar(createServer((pedido, resposta) => {
    pedidos.push({ caminho: pedido.url!, cabecalhos: pedido.headers });
    if (pedido.url!.startsWith('/v1/')) return void resposta.writeHead(status.anthropic).end('{}');
    const linhas = branches.map((branch) => `${COMMIT} refs/heads/${branch}\n`);
    const corpo = pedido.method === 'POST' ? `${linhas.map((linha) => (linha.length + 4).toString(16).padStart(4, '0') + linha).join('')}0000` : '';
    resposta.writeHead(status.github).end(corpo);
  }));
  desviar(servidor.endereco);
});
afterEach(async () => {
  vi.unstubAllGlobals();
  await servidor.parar();
});

const recusa = (campo: string, erro: string) => ({ campo, erro, impede: true });
const aviso = (campo: string) => ({ campo, erro: expect.stringMatching(/^Não foi possível conferir .+ agora\.$/), impede: false });

const problemasDe = async (...dados: Parameters<typeof conferirCadastro>) => (await conferirCadastro(...dados)).problemas;

describe('conferirCadastro', () => {
  it('com tudo certo, não tem o que dizer, e as chaves só vão nos cabeçalhos', async () => {
    expect(await problemasDe(TUDO, CHAVES)).toEqual([]);
    const daAnthropic = pedidos.filter(({ caminho }) => caminho.startsWith('/v1/'));
    expect(daAnthropic).toEqual([{ caminho: '/v1/models?limit=1', cabecalhos: expect.objectContaining({ 'x-api-key': CHAVES.anthropic, 'anthropic-version': '2023-06-01' }) }]);
    for (const { caminho, cabecalhos } of pedidos) {
      for (const chave of Object.values(CHAVES)) expect(caminho).not.toContain(chave);
      if (!caminho.startsWith('/v1/')) expect(JSON.stringify(cabecalhos)).not.toContain(CHAVES.anthropic);
    }
  });

  it.each([
    [{ github: CHAVES.anthropic }, 'github', 'Esta é uma chave da Anthropic. Cole aqui a do GitHub.'],
    [{ anthropic: CHAVES.github }, 'anthropic', 'Esta é uma chave do GitHub. Cole aqui a da Anthropic.'],
    [{ anthropic: 'github_pat_inventada' }, 'anthropic', 'Esta é uma chave do GitHub. Cole aqui a da Anthropic.'],
  ])('a chave no campo da outra é vista pelo formato, sem nenhuma chamada: %#', async (trocada, campo, erro) => {
    expect(await problemasDe(TUDO, { ...CHAVES, ...trocada })).toEqual([recusa(campo, erro)]);
    expect(pedidos).toEqual([]);
  });

  it('as duas trocadas são ditas de uma vez', async () => {
    const problemas = await problemasDe(TUDO, { github: CHAVES.anthropic, anthropic: CHAVES.github });
    expect(problemas.map(({ campo }) => campo)).toEqual(['github', 'anthropic']);
    expect(pedidos).toEqual([]);
  });

  it('GitHub 401: a chave não foi aceita, e nada é dito da branch', async () => {
    status.github = 401;
    expect(await problemasDe(TUDO, CHAVES)).toEqual([recusa('github', 'O GitHub não aceitou esta chave.')]);
  });

  it.each([403, 404])('GitHub %i: a chave não alcança o repositório', async (codigo) => {
    status.github = codigo;
    expect(await problemasDe(TUDO, CHAVES)).toEqual([recusa('github', 'Esta chave não tem acesso ao repositório, ou ele não existe.')]);
  });

  it('a branch que não existe, mesmo que outra comece igual', async () => {
    branches = ['main2', 'mai'];
    expect(await problemasDe(TUDO, CHAVES)).toEqual([recusa('branch', 'Esta branch não existe no repositório.')]);
    branches = [];
    expect(await problemasDe(TUDO, CHAVES)).toEqual([recusa('branch', 'Esta branch não existe no repositório.')]);
  });

  it('Anthropic 401: o erro fica no campo dela', async () => {
    status.anthropic = 401;
    expect(await problemasDe(TUDO, CHAVES)).toEqual([recusa('anthropic', 'A Anthropic não aceitou esta chave.')]);
  });

  it.each([500, 429])('serviço com problema (%i) não impede salvar', async (codigo) => {
    status = { github: codigo, anthropic: codigo };
    expect(await problemasDe(TUDO, CHAVES)).toEqual([aviso('github'), aviso('branch'), aviso('anthropic')]);
  });

  it('serviço fora do ar também não', async () => {
    const queda = await escutar(createServer((pedido) => pedido.socket.destroy()));
    desviar(queda.endereco);
    expect(await problemasDe(TUDO, CHAVES)).toEqual([aviso('github'), aviso('branch'), aviso('anthropic')]);
    await queda.parar();
  });

  it('o que não responde é deixado para trás em poucos segundos', async () => {
    const mudo = await escutar(createServer(() => {}));
    desviar(mudo.endereco);
    const inicio = performance.now();
    expect(await problemasDe(TUDO, CHAVES)).toEqual([aviso('github'), aviso('branch'), aviso('anthropic')]);
    expect(performance.now() - inicio).toBeLessThan(7000);
    await mudo.parar();
  }, 15_000);

  it('só o que mudou é conferido', async () => {
    const caminhos = async (mudou: ACadastrar['mudou'], chaves: Partial<typeof CHAVES> = CHAVES) => {
      pedidos = [];
      await problemasDe({ ...TUDO, mudou }, chaves);
      return pedidos.map(({ caminho }) => caminho).sort();
    };
    const [acesso, branch, anthropic] = ['/exemplo/loja.git/info/refs?service=git-receive-pack', '/exemplo/loja.git/git-upload-pack', '/v1/models?limit=1'];
    expect(await caminhos([])).toEqual([]);
    expect(await caminhos(['anthropic'])).toEqual([anthropic]);
    expect(await caminhos(['branch'])).toEqual([branch]);
    expect(await caminhos(['github'])).toEqual([branch, acesso]);
    expect(await caminhos(['repositorio'])).toEqual([branch, acesso]);
  });

  it('sem a chave do GitHub, não há com que perguntar, e quem salvou é avisado', async () => {
    expect(await problemasDe({ ...TUDO, mudou: ['repositorio', 'branch'] }, {})).toEqual([
      { campo: 'branch', erro: 'A branch não foi conferida, porque falta a chave do GitHub.', impede: false },
    ]);
    expect(pedidos).toEqual([]);
  });

  it('o que não mudou não impede: a branch que sumiu, ao trocar a chave; a chave que venceu, ao trocar a branch', async () => {
    branches = [];
    expect(await problemasDe({ ...TUDO, mudou: ['github'] }, CHAVES)).toEqual([
      { campo: 'branch', erro: 'Esta branch não existe no repositório.', impede: false },
    ]);
    status.github = 401;
    expect(await problemasDe({ ...TUDO, mudou: ['branch'] }, CHAVES)).toEqual([aviso('branch')]);
  });

  it('a resposta do GitHub sobre o acesso volta com a chave a que se refere, para não ser pedida de novo; a falta dela, não', async () => {
    const { github: chave } = CHAVES;
    expect((await conferirCadastro(TUDO, CHAVES)).acesso).toEqual({ repositorio: REPOSITORIO, chave, permissao: 'grava' });
    expect((await conferirCadastro({ ...TUDO, mudou: ['branch'] }, CHAVES)).acesso).toBeUndefined();
    status.github = 500;
    expect((await conferirCadastro(TUDO, CHAVES)).acesso).toBeUndefined();
  });
});
