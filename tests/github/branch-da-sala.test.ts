import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { executarProcesso, type Executor } from '../../src/comando.js';
import { BUNDLE, enviarBranch, ErroDeEnvio, type Envio } from '../../src/github/branch-da-sala.js';
import type { Projeto } from '../../src/projetos/projetos.js';
import { obterCodigo } from '../../src/salas/codigo.js';

const CHAVE = 'ghp_chaveinventada123';
const CHAVE_CODIFICADA = Buffer.from(`x-access-token:${CHAVE}`).toString('base64');
const SEGREDO = 'senha-de-teste-inventada';
const SALA = '0a1b2c3d';
const REPOSITORIO = 'https://github.com/exemplo/loja.git';

let raiz: string;
let github: string; // o repositório que faz as vezes do GitHub
let vm: string; // o da sala
let dados: string;
let projeto: Projeto;
let origem: string;
let bundles = 0;

async function rodar(programa: string, ...argumentos: string[]): Promise<string> {
  const { codigo, saida, erro } = await executarProcesso(programa, argumentos);
  if (codigo !== 0) throw new Error(`${programa} ${argumentos.join(' ')}: ${erro}`);
  return saida.trim();
}

const naVm = (...argumentos: string[]) =>
  rodar('git', '-C', vm, '-c', 'user.name=sala', '-c', 'user.email=sala@sala.invalid', ...argumentos);
const noGithub = (...argumentos: string[]) => rodar('git', '-C', github, ...argumentos);
const branchDaSala = () => noGithub('rev-parse', `refs/heads/sala/${SALA}`);

async function publicar(arquivo: string, conteudo: string | Buffer, resumo = arquivo): Promise<string> {
  writeFileSync(join(vm, arquivo), conteudo);
  await naVm('add', '-A');
  await naVm('commit', '-qm', resumo);
  return naVm('rev-parse', 'HEAD');
}

/** O mesmo comando que roda na VM, com a saída num arquivo da workstation. */
async function tirarBundle(comando = BUNDLE): Promise<string> {
  const destino = join(raiz, `sala-${++bundles}.bundle`);
  await rodar('sh', '-c', `cd "$1" && ${comando} > "$2"`, 'sh', vm, destino);
  return destino;
}

// Executa de verdade, mas com o endereço do GitHub levando à pasta local. `responder` pode substituir uma chamada.
function comGithubLocal(responder: (linha: string) => string | undefined = () => undefined) {
  const chamadas: { linha: string; ambiente: Record<string, string>; limiteMs?: number }[] = [];
  const executor: Executor = async (programa, argumentos, ambiente = {}, limiteMs) => {
    const linha = [programa, ...argumentos].join(' ');
    chamadas.push({ linha, ambiente, limiteMs });
    const erro = responder(linha);
    if (erro !== undefined) return { codigo: 128, saida: '', erro };
    const n = Number(ambiente.GIT_CONFIG_COUNT ?? 0);
    const desvio = {
      GIT_CONFIG_COUNT: String(n + 1),
      [`GIT_CONFIG_KEY_${n}`]: `url.${github}.insteadOf`,
      [`GIT_CONFIG_VALUE_${n}`]: REPOSITORIO,
    };
    return executarProcesso(programa, argumentos, { ...ambiente, ...desvio }, limiteMs);
  };
  return { executor, chamadas };
}

/** Cria ou atualiza o cache, como ao abrir a sala. */
async function atualizarCache(): Promise<void> {
  rmSync((await obterCodigo(comGithubLocal().executor, projeto, CHAVE, dados)).arquivoTar);
}

function enviar(campos: Partial<Envio> = {}, executor = comGithubLocal().executor) {
  return enviarBranch(executor, { projeto, salaId: SALA, origem, segredos: [], ...campos }, CHAVE, dados);
}

async function falhar(campos: Partial<Envio> = {}, executor?: Executor): Promise<ErroDeEnvio> {
  const erro = await enviar(campos, executor).then(() => expect.unreachable(), (motivo) => motivo);
  expect(erro).toBeInstanceOf(ErroDeEnvio);
  return erro;
}

const tudoDe = (erro: Error) => `${erro.message}${erro.stack}${erro.cause}${JSON.stringify(erro)}`;

async function semBranch(): Promise<void> {
  expect(await noGithub('for-each-ref', '--format=%(refname)', 'refs/heads/sala')).toBe('');
}

beforeEach(async () => {
  // As configurações pessoais do git não podem influir nos testes.
  vi.stubEnv('GIT_CONFIG_GLOBAL', '/dev/null');
  raiz = mkdtempSync(join(tmpdir(), 'api-branch-'));
  [github, vm, dados] = [join(raiz, 'github.git'), join(raiz, 'vm'), join(raiz, 'dados')];
  await rodar('git', 'init', '-q', '-b', 'main', vm);
  await publicar('leia.txt', 'início\n');
  origem = await publicar('config.txt', 'um\n');
  await rodar('git', 'clone', '-q', '--bare', vm, github);
  await naVm('update-ref', 'refs/sala/origem', origem);
  projeto = {
    id: 'loja', nome: 'Loja', repositorio: REPOSITORIO, branch: 'main', receita: 'r.json', modelo: 'm', tetoPorSalaUsd: 10, ativo: true,
  };
  await atualizarCache();
});

afterEach(async () => {
  // Aconteça o que acontecer, só a branch da sala muda, e nada sobra no disco.
  const refs = (await noGithub('for-each-ref', '--format=%(refname) %(objectname)')).split('\n');
  const sobras = existsSync(join(dados, 'tmp')) ? readdirSync(join(dados, 'tmp')) : [];
  vi.unstubAllEnvs();
  rmSync(raiz, { recursive: true, force: true });
  expect(refs.filter((ref) => !ref.startsWith(`refs/heads/sala/${SALA} `))).toEqual([`refs/heads/main ${origem}`]);
  expect(sobras).toEqual([]);
});

describe('enviarBranch', () => {
  it('leva os commits da sala à branch dela, com os mesmos hashes', async () => {
    const primeiro = await publicar('a.txt', 'a');
    const segundo = await publicar('b.txt', 'b');
    expect(await enviar({ bundle: await tirarBundle() })).toEqual({ commit: segundo });
    expect((await noGithub('rev-list', `refs/heads/sala/${SALA}`)).split('\n').slice(0, 3)).toEqual([segundo, primeiro, origem]);
  });

  it('depois de desfazer, a branch volta ao commit anterior', async () => {
    const primeiro = await publicar('a.txt', 'a');
    await publicar('b.txt', 'b');
    await enviar({ bundle: await tirarBundle() });
    await naVm('reset', '-q', '--hard', primeiro);
    expect(await enviar({ bundle: await tirarBundle() })).toEqual({ commit: primeiro });
    expect(await branchDaSala()).toBe(primeiro);
  });

  it('sem bundle, a branch passa a apontar para a origem', async () => {
    await publicar('a.txt', 'a');
    await enviar({ bundle: await tirarBundle() });
    expect(await enviar()).toEqual({ commit: origem });
    expect(await branchDaSala()).toBe(origem);
  });

  it('do bundle, só o HEAD é usado', async () => {
    const commit = await publicar('a.txt', 'a');
    await naVm('branch', 'intrusa');
    await naVm('tag', 'v1');
    await naVm('update-ref', `refs/replace/${origem}`, commit);
    await enviar({ bundle: await tirarBundle('git --no-replace-objects bundle create - HEAD --all ^refs/sala/origem') });
    expect(await branchDaSala()).toBe(commit);
  });

  it.each([
    ['vazio', ''],
    ['que não é bundle', 'qualquer coisa'],
    ['com cabeçalho e sem conteúdo', '# v2 git bundle\n\n'],
  ])('recusa em definitivo um arquivo %s', async (_, conteudo) => {
    const bundle = join(raiz, 'ruim.bundle');
    writeFileSync(bundle, conteudo);
    expect((await falhar({ bundle })).definitivo).toBe(true);
    await semBranch();
  });

  it('recusa um bundle corrompido', async () => {
    await publicar('a.txt', 'a');
    const bundle = await tirarBundle();
    const bytes = readFileSync(bundle);
    bytes[bytes.length - 30]! ^= 0xff;
    writeFileSync(bundle, bytes);
    expect((await falhar({ bundle })).definitivo).toBe(true);
    await semBranch();
  });

  // O git seguiria o caminho e leria outro repositório da workstation.
  it('recusa um arquivo que aponta para um repositório local', async () => {
    await publicar('a.txt', 'a');
    const bundle = join(raiz, 'aponta.bundle');
    writeFileSync(bundle, `gitdir: ${vm}/.git\n`);
    expect((await falhar({ bundle })).definitivo).toBe(true);
    await semBranch();
  });

  it('recusa objeto que o git considera perigoso', async () => {
    const blob = await naVm('rev-parse', 'HEAD:leia.txt');
    const arvore = join(raiz, 'arvore');
    writeFileSync(arvore, Buffer.concat([Buffer.from('100644 .git\0'), Buffer.from(blob, 'hex')]));
    const ruim = await naVm('hash-object', '-w', '-t', 'tree', '--literally', arvore);
    await naVm('update-ref', '--no-deref', 'HEAD', await naVm('commit-tree', ruim, '-p', origem, '-m', 'x'));
    expect((await falhar({ bundle: await tirarBundle() })).definitivo).toBe(true);
    await semBranch();
  });

  it('recusa histórico que não parte da origem', async () => {
    await naVm('checkout', '-q', '--orphan', 'solta');
    await publicar('a.txt', 'a');
    expect(await falhar({ bundle: await tirarBundle() })).toMatchObject({
      definitivo: true, message: expect.stringContaining('não parte'),
    });
    await naVm('checkout', '-q', '-B', 'antes', `${origem}^`);
    await publicar('c.txt', 'c');
    expect((await falhar({ bundle: await tirarBundle() })).definitivo).toBe(true);
    await semBranch();
  });

  it('recusa histórico com merge', async () => {
    await naVm('checkout', '-qb', 'lado');
    await publicar('a.txt', 'a');
    await naVm('checkout', '-q', 'main');
    await publicar('b.txt', 'b');
    await naVm('merge', '-q', '--no-ff', '-m', 'merge', 'lado');
    expect((await falhar({ bundle: await tirarBundle() })).definitivo).toBe(true);
    await semBranch();
  });

  it('recusa bundle acima de 50 MB sem abri-lo', async () => {
    const bundle = join(raiz, 'grande.bundle');
    writeFileSync(bundle, '# v2 git bundle\n');
    await rodar('truncate', '-s', String(50 * 1024 * 1024 + 1), bundle);
    const { executor, chamadas } = comGithubLocal();
    expect(await falhar({ bundle }, executor)).toMatchObject({ definitivo: true, message: expect.stringContaining('50 MB') });
    expect(chamadas).toEqual([]);
  });

  it('recusa um bundle pequeno que se abre num arquivo enorme', async () => {
    await publicar('zeros.bin', Buffer.alloc(51 * 1024 * 1024));
    const bundle = await tirarBundle();
    expect(readFileSync(bundle).length).toBeLessThan(1024 * 1024);
    expect(await falhar({ bundle })).toMatchObject({ definitivo: true, message: expect.stringContaining('50 MB') });
    await semBranch();
  });

  describe('com um segredo de teste', () => {
    const recusar = async (segredo = SEGREDO) => {
      const erro = await falhar({ bundle: await tirarBundle(), segredos: ['', segredo] });
      expect(erro).toMatchObject({ definitivo: true, message: expect.stringContaining('segredo de teste') });
      expect(tudoDe(erro)).not.toContain(segredo);
      await semBranch();
    };

    it('recusa mesmo que um commit seguinte o tenha tirado', async () => {
      await publicar('a.txt', `senha=${SEGREDO};\n`);
      await publicar('a.txt', 'senha=\n');
      await recusar();
    });

    it('recusa na mensagem do commit', async () => {
      await publicar('a.txt', 'a', `Usa ${SEGREDO} no banco`);
      await recusar();
    });

    it('recusa no nome do arquivo', async () => {
      await publicar(`${SEGREDO}.txt`, 'a');
      await recusar();
    });

    it('recusa num arquivo que o repositório diz ser binário', async () => {
      await publicar('.gitattributes', '*.bin -diff -text\n');
      await publicar('a.bin', Buffer.concat([Buffer.from([0, 1, 255]), Buffer.from(SEGREDO), Buffer.from([0])]));
      await recusar();
    });

    it('recusa num arquivo UTF-16', async () => {
      await publicar('a.config', Buffer.from(`\ufeffsenha=${SEGREDO}\r\n`, 'utf16le'));
      await recusar();
    });

    it('recusa o de várias linhas, com qualquer fim de linha', async () => {
      await publicar('a.pem', 'INÍCIO\r\nabc123\r\nFIM\r\n');
      await recusar('INÍCIO\nabc123\nFIM\n');
    });

    it('aceita a alteração que só o tira do código', async () => {
      origem = await publicar('config.txt', `um\n${SEGREDO}\n`);
      await naVm('push', '-q', github, 'HEAD:refs/heads/main');
      await naVm('update-ref', 'refs/sala/origem', origem);
      await atualizarCache();
      const commit = await publicar('config.txt', 'um\n');
      expect(await enviar({ bundle: await tirarBundle(), segredos: [SEGREDO] })).toEqual({ commit });
    });
  });

  it('a chave vai só pelo ambiente e só no envio, e todo git tem prazo e limite de memória', async () => {
    await publicar('a.txt', 'a');
    const bundle = await tirarBundle();
    const { executor, chamadas } = comGithubLocal();
    await enviar({ bundle, segredos: [SEGREDO] }, executor);
    for (const { linha, limiteMs } of chamadas) {
      for (const valor of [CHAVE, CHAVE_CODIFICADA, SEGREDO]) expect(linha).not.toContain(valor);
      expect(linha).toMatch(/^prlimit --as=\d+ .*git /);
      expect(limiteMs).toBeGreaterThan(0);
    }
    const comChave = chamadas.filter(({ ambiente }) => JSON.stringify(ambiente).includes(CHAVE_CODIFICADA));
    expect(comChave).toHaveLength(1);
    expect(comChave[0]!.linha).toMatch(new RegExp(` push .*${REPOSITORIO} \\+[0-9a-f]{40}:refs/heads/sala/${SALA}$`));
  });

  it('nenhum gancho roda, nem os que o usuário configurou', async () => {
    const ganchos = join(raiz, 'ganchos');
    mkdirSync(ganchos);
    for (const gancho of ['pre-push', 'reference-transaction']) {
      writeFileSync(join(ganchos, gancho), `#!/bin/sh\ntouch ${raiz}/rodou\n`, { mode: 0o755 });
    }
    writeFileSync(join(raiz, 'gitconfig'), `[core]\n\thooksPath = ${ganchos}\n`);
    await publicar('a.txt', 'a');
    const bundle = await tirarBundle();
    vi.stubEnv('GIT_CONFIG_GLOBAL', join(raiz, 'gitconfig'));
    await enviar({ bundle });
    expect(existsSync(join(raiz, 'rodou'))).toBe(false);
  });

  it.each([
    ['remote: error: GH013: Repository rule violations found\n ! [remote rejected] (push declined due to repository rule violations)', true, 'regra'],
    ['! [remote rejected] (refusing to allow a Personal Access Token to create or update workflow `.github/workflows/a.yml` without `workflow` scope)', true, 'automações'],
    ["remote: Write access to repository not granted.\nfatal: unable to access 'x': The requested URL returned error: 403", true, 'Contents: Read and write'],
    ["fatal: could not read Username for 'https://github.com': terminal prompts disabled", true, 'recusou a chave'],
    [`fatal: Authentication failed for ${CHAVE} ${CHAVE_CODIFICADA}`, true, 'recusou a chave'],
    ["remote: Repository not found.\nfatal: repository 'x' not found", true, 'não encontrou'],
    ["fatal: unable to access 'x': Could not resolve host: github.com", false, 'tenta de novo'],
    ["fatal: unable to access 'x': The requested URL returned error: 503", false, 'tenta de novo'],
    [`erro inesperado com ${CHAVE} e Basic ${CHAVE_CODIFICADA}`, false, 'tenta de novo'],
  ])('traduz a recusa %j', async (resposta, definitivo, trecho) => {
    const { executor } = comGithubLocal((linha) => (linha.includes(' push ') ? resposta : undefined));
    const erro = await falhar({}, executor);
    expect(erro).toMatchObject({ definitivo, message: expect.stringContaining(trecho) });
    for (const valor of [CHAVE, CHAVE_CODIFICADA]) expect(tudoDe(erro)).not.toContain(valor);
  });

  it('uma branch chamada "sala" no repositório impede o envio em definitivo', async () => {
    await noGithub('branch', 'sala', 'main');
    expect(await falhar()).toMatchObject({ definitivo: true, message: expect.stringContaining('branch chamada "sala"') });
    await noGithub('branch', '-D', 'sala');
  });

  it('sem o cache do projeto, ou sem a origem nele, vale tentar de novo', async () => {
    expect((await falhar({ origem: 'a'.repeat(40) })).definitivo).toBe(false);
    rmSync(join(dados, 'repos'), { recursive: true });
    expect((await falhar()).definitivo).toBe(false);
  });

  it.each([{ salaId: '../main' }, { salaId: `${SALA}\n` }, { origem: '--all' }, { origem: '' }])(
    'recusa sem chamar o git: %j',
    async (campos) => {
      const { executor, chamadas } = comGithubLocal();
      expect((await falhar(campos, executor)).definitivo).toBe(true);
      expect(chamadas).toEqual([]);
    },
  );
});
