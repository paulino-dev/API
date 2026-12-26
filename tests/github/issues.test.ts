import { existsSync, readdirSync } from 'node:fs';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { text } from 'node:stream/consumers';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Executor, Resultado } from '../../src/comando.js';
import { executarProcesso } from '../../src/comando.js';
import { anexarImagens, conferirIssues, criarIssue, ErroDeIssue, procurarIssue } from '../../src/github/issues.js';
import { CHAVES_INVENTADAS } from '../apoio/chaves-inventadas.js';
import { sucesso } from '../apoio/executor-falso.js';
import { escutar } from '../apoio/servico-falso.js';

const CHAVE = CHAVES_INVENTADAS.find(([qual]) => qual === 'GitHub, a mais nova')![1];
const REPOSITORIO = 'https://github.com/quitanda/pomar.git';
const ISSUE = { titulo: 'Segundo telefone', corpo: 'O corpo.\n\n<!-- api-ponto:x -->' };
const SEGREDO_DA_RESPOSTA = 'detalhe interno do GitHub';

interface Pedido { metodo?: string; caminho?: string; cabecalhos: IncomingMessage['headers']; corpo: string }
type Resposta = { status: number; corpo?: unknown; cabecalhos?: Record<string, string> };

let pedidos: Pedido[];
let responder: (pedido: Pedido, resposta: ServerResponse) => Resposta | undefined;
let servidor: Awaited<ReturnType<typeof escutar>>;

function desviarPara(base: string) {
  vi.unstubAllGlobals();
  const buscar = fetch;
  vi.stubGlobal('fetch', (endereco: string, opcoes?: RequestInit) => {
    if (!endereco.startsWith('https://api.github.com/')) throw new Error('Destino inesperado');
    return buscar(endereco.replace('https://api.github.com', base), opcoes);
  });
}

beforeEach(async () => {
  pedidos = [];
  responder = () => ({ status: 201, corpo: { number: 42 } });
  servidor = await escutar(createServer(async (pedido, resposta) => {
    const recebido = { metodo: pedido.method, caminho: pedido.url, cabecalhos: pedido.headers, corpo: await text(pedido) };
    pedidos.push(recebido);
    const dados = responder(recebido, resposta);
    if (dados) resposta.writeHead(dados.status, dados.cabecalhos).end(typeof dados.corpo === 'string' ? dados.corpo : JSON.stringify(dados.corpo ?? { message: SEGREDO_DA_RESPOSTA }));
  }));
  desviarPara(`http://${servidor.endereco.host}:${servidor.endereco.porta}`);
});

afterEach(async () => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  await servidor.parar();
});

/** O erro, já conferido: nem ele nem o que ele guarda trazem a chave ou a resposta do GitHub. */
async function erroDe(tentativa: Promise<unknown>): Promise<ErroDeIssue> {
  const erro = await tentativa.then(() => undefined, (motivo: unknown) => motivo);
  expect(erro).toBeInstanceOf(ErroDeIssue);
  const { message, stack, cause } = erro as ErroDeIssue;
  for (const texto of [message, stack, String(cause), JSON.stringify(erro)]) {
    expect(texto).not.toContain(CHAVE);
    expect(texto).not.toContain(SEGREDO_DA_RESPOSTA);
  }
  return erro as ErroDeIssue;
}
const criar = () => criarIssue(REPOSITORIO, CHAVE, ISSUE);

describe('criarIssue', () => {
  it('cria com o título e o corpo, e devolve o número', async () => {
    expect(await criar()).toBe(42);
    expect(pedidos).toHaveLength(1);
    expect(pedidos[0]).toMatchObject({ metodo: 'POST', caminho: '/repos/quitanda/pomar/issues', cabecalhos: { authorization: `Bearer ${CHAVE}` } });
    expect(JSON.parse(pedidos[0]!.corpo)).toEqual({ title: ISSUE.titulo, body: ISSUE.corpo });
  });

  it.each([
    [301, 'mudou de endereço'],
    [301, 'salas abertas com o endereço antigo não irão ao endereço novo'],
    [403, 'Depois, salve o projeto de novo.'],
    [410, 'Depois, salve o projeto de novo.'],
    [401, 'não aceita a chave'],
    [403, 'Dê à chave a permissão Issues: Read and write.'],
    [403, 'arquivado'],
    [404, 'Confira o endereço'],
    [410, 'Ligue-as'],
    [422, 'outro texto'],
    [451, 'código 451'],
  ])('%i depende de alguém, e o motivo diz o que fazer', async (status, trecho) => {
    responder = () => ({ status, cabecalhos: { 'x-ratelimit-remaining': '10' } });
    const erro = await erroDe(criar());
    expect(erro.tipo).toBe('depende-de-alguem');
    expect(erro.message).toContain(trecho);
    expect(erro.doConteudo).toBe(status === 422);
  });

  it('não segue um redirecionamento', async () => {
    responder = () => ({ status: 307, cabecalhos: { location: '/outro' } });
    expect((await erroDe(criar())).tipo).toBe('depende-de-alguem');
    expect(pedidos).toHaveLength(1);
  });

  it.each<[number, Record<string, string>, unknown, number | undefined]>([
    [429, { 'retry-after': '90' }, undefined, 90_000],
    [403, { 'retry-after': '90' }, undefined, 90_000],
    [429, {}, undefined, 60_000],
    [429, { 'retry-after': 'logo' }, undefined, 60_000],
    [429, { 'retry-after': '9999999999' }, undefined, 24 * 3600_000],
    [403, { 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': '9999999999' }, undefined, 24 * 3600_000],
    [403, {}, { message: 'You have exceeded a secondary rate limit.' }, 60_000],
  ])('%i com %j é passageiro', async (status, cabecalhos, corpo, esperarMs) => {
    responder = () => ({ status, cabecalhos, corpo });
    expect(await erroDe(criar())).toMatchObject({ tipo: 'passageiro', esperarMs });
  });

  it('403 sem pedidos restantes espera até a hora que o GitHub disse', async () => {
    const volta = Math.ceil(Date.now() / 1000) + 600;
    responder = () => ({ status: 403, cabecalhos: { 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': String(volta) } });
    const { tipo, esperarMs } = await erroDe(criar());
    expect(tipo).toBe('passageiro');
    expect(esperarMs).toBeGreaterThan(590_000);
    expect(esperarMs).toBeLessThanOrEqual(602_000);
  });

  it.each<[string, Resposta]>([
    ['500', { status: 500 }], ['502', { status: 502 }], ['408', { status: 408 }],
    ['201 ilegível', { status: 201, corpo: '{"numb' }], ['201 sem número', { status: 201, corpo: {} }], ['202', { status: 202 }],
    ['201 grande demais', { status: 201, corpo: { number: 42, body: 'x'.repeat(2 ** 20) } }],
  ])('%s: a issue pode existir', async (_nome, resposta) => {
    responder = () => resposta;
    expect((await erroDe(criar())).tipo).toBe('incerto');
  });

  it('503 com espera pedida é incerto, e guarda a espera', async () => {
    responder = () => ({ status: 503, cabecalhos: { 'retry-after': '120' } });
    expect(await erroDe(criar())).toMatchObject({ tipo: 'incerto', esperarMs: 120_000 });
  });

  it('queda depois de o pedido chegar, ou no meio da resposta, é incerta', async () => {
    responder = (_pedido, resposta) => void resposta.socket!.destroy();
    expect((await erroDe(criar())).tipo).toBe('incerto');
    responder = (_pedido, resposta) => {
      resposta.writeHead(201, { 'content-length': '100' });
      resposta.write('{"number": 42', () => resposta.socket!.destroy());
      return undefined;
    };
    expect((await erroDe(criar())).tipo).toBe('incerto');
    expect(pedidos).toHaveLength(2);
  });

  it('o prazo de 30 s que acaba depois de o pedido sair é incerto', async () => {
    const prazo = new AbortController();
    const pedirPrazo = vi.spyOn(AbortSignal, 'timeout').mockReturnValue(prazo.signal);
    responder = () => void prazo.abort(new DOMException('demorou', 'TimeoutError'));
    expect((await erroDe(criar())).tipo).toBe('incerto');
    expect(pedirPrazo).toHaveBeenCalledWith(30_000);
  });

  it('conexão recusada ou endereço não encontrado é passageiro: nada saiu', async () => {
    const fechado = await escutar(createServer());
    await fechado.parar();
    desviarPara(`http://127.0.0.1:${fechado.endereco.porta}`);
    expect((await erroDe(criar())).tipo).toBe('passageiro');
    // Com mais de um endereço, o Node junta as recusas num erro só.
    vi.stubGlobal('fetch', () => Promise.reject(new TypeError('fetch failed', { cause: new AggregateError([Object.assign(new Error(), { code: 'ETIMEDOUT' })]) })));
    expect((await erroDe(criar())).tipo).toBe('passageiro');
    vi.stubGlobal('fetch', () => Promise.reject(new TypeError('fetch failed', { cause: Object.assign(new Error(), { code: 'ENOTFOUND', syscall: 'getaddrinfo' }) })));
    expect((await erroDe(criar())).tipo).toBe('passageiro');
  });

  it.each(['', `${CHAVE}\n${CHAVE}`, `${CHAVE}é`])('uma chave que não pode ir num cabeçalho não é enviada nem mostrada', async (chave) => {
    const erro = await erroDe(criarIssue(REPOSITORIO, chave, ISSUE));
    expect(erro.tipo).toBe('depende-de-alguem');
    expect(pedidos).toHaveLength(0);
  });

  it.each([
    'https://gitlab.com/quitanda/pomar', 'http://github.com/quitanda/pomar', 'https://github.com.exemplo.com/quitanda/pomar',
    'https://x@github.com/quitanda/pomar', 'https://github.com/quitanda/..', 'https://github.com/quitanda/pomar/issues', 'https://github.com/quitanda/.git',
    'https://github.com/quitanda/..git', 'https://github.com/quitanda/...git',
  ])('só fala com repositórios do GitHub: %s', async (repositorio) => {
    expect((await erroDe(criarIssue(repositorio, CHAVE, ISSUE))).tipo).toBe('depende-de-alguem');
    expect(pedidos).toHaveLength(0);
  });
});

describe('procurarIssue', () => {
  const MARCA = '<!-- api-ponto:0b6f3c1e-9a52-4f0e-8d57-3f1b2a4c5d6e -->';
  const DESDE = new Date('2026-12-26T15:00:00Z');
  const procurar = () => procurarIssue(REPOSITORIO, CHAVE, MARCA, DESDE);
  const outras = (quantas: number) => Array.from({ length: quantas }, (_, i) => ({ number: i + 1, body: i % 2 ? null : 'outra coisa' }));

  it('percorre as páginas, com as fechadas, desde um pouco antes da data', async () => {
    responder = ({ caminho }) => ({ status: 200, corpo: caminho!.endsWith('&page=3') ? [{ number: 777, body: `Texto\n\n${MARCA}\n\n![Antes](x)` }] : outras(100) });
    expect(await procurar()).toBe(777);
    expect(pedidos.map(({ metodo }) => metodo)).toEqual(['GET', 'GET', 'GET']);
    const { pathname, searchParams } = new URL(pedidos[0]!.caminho!, 'http://x');
    expect(pathname).toBe('/repos/quitanda/pomar/issues');
    expect(Object.fromEntries(searchParams)).toEqual({
      state: 'all', since: '2026-12-26T14:50:00.000Z', sort: 'created', direction: 'asc', per_page: '100', page: '1',
    });
  });

  it('para na última página, e só aceita a marca exata, numa issue', async () => {
    responder = () => ({ status: 200, corpo: [
      { number: 1, body: MARCA.replace('5d6e', '5d6f') }, { number: 2, body: MARCA.toUpperCase() }, { number: 3, body: MARCA.replace('<', '&lt;') },
      { number: 4, body: MARCA, pull_request: {} }, { body: MARCA }, null,
    ] });
    expect(await procurar()).toBeUndefined();
    expect(pedidos).toHaveLength(1);
  });

  it.each<[string, Resposta, string]>([
    ['500', { status: 500 }, 'passageiro'], ['resposta ilegível', { status: 200, corpo: '[{' }, 'passageiro'],
    ['resposta que não é lista', { status: 200, corpo: {} }, 'passageiro'], ['401', { status: 401 }, 'depende-de-alguem'],
    ['429', { status: 429 }, 'passageiro'], ['301', { status: 301, cabecalhos: { location: '/x' } }, 'depende-de-alguem'],
  ])('%s nunca é "não existe"', async (_nome, resposta, tipo) => {
    responder = () => resposta;
    expect((await erroDe(procurar())).tipo).toBe(tipo);
  });

  it('lê uma página com cem corpos no maior tamanho, e recusa a que passa do limite', async () => {
    // Cada caractere do corpo pode ocupar seis bytes no JSON.
    const cheia = (vezes: number) => `[${Array.from({ length: 100 }, (_, i) => (
      `{"number":${i + 1},"body":"${'\\u003c'.repeat(65_536 * vezes)}${i === 99 ? MARCA : ''}"}`)).join()}]`;
    responder = () => ({ status: 200, corpo: cheia(1) });
    expect(await procurar()).toBe(100);
    responder = () => ({ status: 200, corpo: cheia(2) });
    expect((await erroDe(procurar())).tipo).toBe('passageiro');
  });

  it('uma queda, ou páginas sem fim, também não', async () => {
    responder = () => ({ status: 200, corpo: outras(100) });
    expect((await erroDe(procurar())).tipo).toBe('passageiro');
    expect(pedidos.length).toBeLessThanOrEqual(50);
    responder = (_pedido, resposta) => void resposta.socket!.destroy();
    expect((await erroDe(procurar())).tipo).toBe('passageiro');
  });
});

describe('conferirIssues', () => {
  const responderCom = (criacao: Resposta, repositorio: Resposta = { status: 200, corpo: { private: true, has_issues: true } }) => {
    responder = ({ metodo }) => (metodo === 'POST' ? criacao : repositorio);
  };
  const conferir = () => conferirIssues(REPOSITORIO, CHAVE);

  it.each([[422, 'cria'], [201, 'cria'], [403, 'nao-cria'], [404, 'nao-cria'], [401, 'recusada'], [410, 'desligadas'], [429, 'desconhecida'], [500, 'desconhecida'], [301, 'desconhecida']])(
    '%i: %s', async (status, permissao) => {
      responderCom({ status });
      expect(await conferir()).toEqual({ permissao, publico: false });
    });

  it('pergunta sem título, que o GitHub recusa: nada é criado', async () => {
    responderCom({ status: 422 });
    await conferir();
    expect(pedidos.map(({ metodo, caminho, corpo }) => [metodo, caminho, corpo]).sort()).toEqual([
      ['GET', '/repos/quitanda/pomar', ''], ['POST', '/repos/quitanda/pomar/issues', '{}'],
    ]);
  });

  it.each<Resposta>([
    { status: 403, cabecalhos: { 'retry-after': '60' } }, { status: 403, cabecalhos: { 'x-ratelimit-remaining': '0' } },
    { status: 403, corpo: { message: 'You have exceeded a secondary rate limit' } },
  ])('403 por excesso de pedidos não diz nada da chave', async (criacao) => {
    responderCom(criacao);
    expect((await conferir()).permissao).toBe('desconhecida');
  });

  it('issues desligadas, e repositório público', async () => {
    responderCom({ status: 422 }, { status: 200, corpo: { private: false, has_issues: false } });
    expect(await conferir()).toEqual({ permissao: 'desligadas', publico: true });
  });

  it('nunca lança, e não diz se é público quando não sabe', async () => {
    responderCom({ status: 422 }, { status: 200, corpo: 'isto não é JSON' });
    expect(await conferir()).toEqual({ permissao: 'cria' });
    responder = (_pedido, resposta) => void resposta.socket!.destroy();
    expect(await conferir()).toEqual({ permissao: 'desconhecida' });
    expect(await conferirIssues('https://gitlab.com/a/b', CHAVE)).toEqual({ permissao: 'desconhecida' });
    expect(await conferirIssues(REPOSITORIO, `${CHAVE}\n`)).toEqual({ permissao: 'desconhecida' });
  });
});

describe('anexarImagens', () => {
  const IMAGENS = [{ arquivo: '/dados/1-0-antes.png', nome: 'Antes' as const }, { arquivo: '/dados/1-0-depois.png', nome: 'Depois' as const }];
  const anexo = (nome: string) => `\n\n![${nome}](https://github.com/user-attachments/assets/0b6f3c1e)`;
  const TEXTO = '**Antes** / **Depois**: as imagens !\\[Antes\\](x)';
  let corpo: string;
  let chamadas: { programa: string; argumentos: string[]; ambiente: Record<string, string>; limiteMs?: number; pasta: string[] }[];

  beforeEach(() => {
    corpo = TEXTO;
    chamadas = [];
    responder = () => ({ status: 200, corpo: { number: 42, body: corpo } });
  });

  const gh = (resultado: Partial<Resultado> = {}, anexados: string[] = []): Executor => async (programa, argumentos, ambiente = {}, limiteMs) => {
    chamadas.push({ programa, argumentos, ambiente, limiteMs, pasta: readdirSync(ambiente.GH_CONFIG_DIR!) });
    corpo += anexados.map(anexo).join('');
    return { ...sucesso, ...resultado };
  };
  const anexar = (executor: Executor) => anexarImagens(executor, REPOSITORIO, CHAVE, 42, IMAGENS);

  it('chama o gh com a chave só no ambiente e uma configuração vazia, apagada no fim', async () => {
    await anexar(gh());
    expect(pedidos.map(({ metodo, caminho }) => [metodo, caminho])).toEqual([['GET', '/repos/quitanda/pomar/issues/42']]);
    expect(chamadas).toHaveLength(1);
    const { programa, argumentos, ambiente, limiteMs, pasta } = chamadas[0]!;
    expect([programa, ...argumentos]).toEqual([
      'gh', 'issue', 'edit', '42', '-R', 'quitanda/pomar', '--attach', '/dados/1-0-antes.png#Antes', '--attach', '/dados/1-0-depois.png#Depois',
    ]);
    expect(Object.entries(ambiente).filter(([, valor]) => valor.includes(CHAVE))).toEqual([['GH_TOKEN', CHAVE]]);
    expect(ambiente.GH_HOST).toBe('github.com');
    expect(limiteMs).toBeGreaterThan(0);
    expect(pasta).toEqual([]);
    expect(existsSync(ambiente.GH_CONFIG_DIR!)).toBe(false);
  });

  it('não repete as que a issue já traz', async () => {
    corpo += anexo('Antes') + anexo('Depois');
    await anexar(gh());
    expect(chamadas).toEqual([]);
    corpo = TEXTO + anexo('Antes');
    await anexar(gh());
    expect(chamadas[0]!.argumentos.filter((argumento) => argumento.includes('#'))).toEqual(['/dados/1-0-depois.png#Depois']);
  });

  it('se o gh falha mas as imagens entraram, está feito; se só uma entrou, a próxima vez manda a outra', async () => {
    await anexar(gh({ codigo: 1, erro: 'timeout' }, ['Antes', 'Depois']));
    corpo = TEXTO;
    expect((await erroDe(anexar(gh({ codigo: 1, erro: 'upload failed' }, ['Antes'])))).tipo).toBe('passageiro');
    await anexar(gh({}, ['Depois']));
    expect(chamadas.at(-1)!.argumentos.at(-1)).toBe('/dados/1-0-depois.png#Depois');
    expect(chamadas.at(-1)!.argumentos).toHaveLength(7);
  });

  it.each([
    ['unknown flag: --attach', 'depende-de-alguem', 'Atualize o gh'],
    ['GraphQL: Resource not accessible by personal access token', 'depende-de-alguem', 'Contents: Read and write'],
    ['attaching files requires write access to the repository', 'depende-de-alguem', 'Contents: Read and write'],
    ['could not upload /dados/1-0-antes.png: attaching files requires write access to the repository', 'depende-de-alguem', 'Contents: Read and write'],
    ['HTTP 403: You have exceeded a secondary rate limit', 'passageiro', 'tenta de novo'],
    [`HTTP 502 ${CHAVE} ${SEGREDO_DA_RESPOSTA}`, 'passageiro', 'tenta de novo'],
  ])('a falha %s é %s', async (erro, tipo, trecho) => {
    const falha = await erroDe(anexar(gh({ codigo: 1, erro })));
    expect(falha.tipo).toBe(tipo);
    expect(falha.message).toContain(trecho);
    expect(existsSync(chamadas[0]!.ambiente.GH_CONFIG_DIR!)).toBe(false);
  });

  it('sem o gh na máquina, alguém precisa instalar', async () => {
    const semGh: Executor = (programa, argumentos, ambiente, limiteMs) => executarProcesso(programa, argumentos, { ...ambiente, PATH: '/nao-existe' }, limiteMs);
    const erro = await erroDe(anexar(semGh));
    expect(erro.tipo).toBe('depende-de-alguem');
    expect(erro.message).toContain('Instale o gh');
  });

  it('uma falha do disco é passageira, e a mensagem não traz o caminho', async () => {
    vi.stubEnv('TMPDIR', '/nao-existe');
    const erro = await erroDe(anexar(gh()));
    expect(erro.tipo).toBe('passageiro');
    expect(erro.message).toContain('pasta temporária');
    expect(erro.message).not.toContain('/nao-existe');
    expect(chamadas).toEqual([]);
  });

  it('um "#" no caminho da imagem mudaria o texto dela: é recusado', async () => {
    const erro = await erroDe(anexarImagens(gh(), REPOSITORIO, CHAVE, 42, [{ arquivo: '/da#dos/1-0-antes.png', nome: 'Antes' }]));
    expect(erro.tipo).toBe('depende-de-alguem');
    expect(erro.message).toContain('"#"');
    expect(erro.message).not.toContain('/da#dos');
    expect(chamadas).toEqual([]);
  });

  it('se não dá para ler a issue, não anexa', async () => {
    responder = () => ({ status: 502 });
    expect((await erroDe(anexar(gh()))).tipo).toBe('passageiro');
    for (const status of [301, 404, 410]) {
      responder = () => ({ status });
      const erro = await erroDe(anexar(gh()));
      expect(erro.tipo).toBe('depende-de-alguem');
      expect(erro.message).toContain('mudou de lugar ou foi apagada');
    }
    expect(chamadas).toEqual([]);
  });
});
