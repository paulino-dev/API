import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { executarProcesso, type Executor } from '../../src/comando.js';
import { branchExiste, BUNDLE, enviarBranch, ErroDeEnvio, limparEnvios, type Envio } from '../../src/github/branch-da-sala.js';
import { Quarentena } from '../../src/github/quarentena.js';
import { PEDACO_EM_BYTES, recusarSegredos } from '../../src/github/segredos.js';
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
  it('leva o ajuste da receita, que vem antes das publicações', async () => {
    const ajuste = await publicar('porta.txt', '8000', 'Ajuste para rodar na sala');
    await naVm('update-ref', 'refs/sala/inicio', ajuste);
    const primeiro = await publicar('a.txt', 'a');
    expect(await enviar({ bundle: await tirarBundle() })).toEqual({ commit: primeiro });
    expect((await noGithub('rev-list', `refs/heads/sala/${SALA}`)).split('\n').slice(0, 3)).toEqual([primeiro, ajuste, origem]);
  });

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
    expect(await falhar({ bundle }, executor)).toMatchObject({ definitivo: true, message: expect.stringContaining('grandes demais') });
    expect(chamadas).toEqual([]);
  });

  it('recusa um bundle pequeno que se abre num arquivo enorme', async () => {
    await publicar('zeros.bin', Buffer.alloc(51 * 1024 * 1024));
    const bundle = await tirarBundle();
    expect(readFileSync(bundle).length).toBeLessThan(1024 * 1024);
    expect(await falhar({ bundle })).toMatchObject({ definitivo: true, message: expect.stringContaining('grandes demais') });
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
      await publicar(`${SEGREDO}.txt`, 'a', 'x');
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

    it.each(['INI\nabc\nFIM', 'abc\nFIM\nleia'])('recusa o completado em dois commits: %j', async (segredo) => {
      await publicar('a.pem', segredo.startsWith('INI') ? 'INI\nabc\n' : 'abc\nleia\n');
      await publicar('a.pem', segredo.startsWith('INI') ? 'INI\nabc\nFIM\n' : 'abc\nFIM\nleia\n');
      await recusar(segredo);
    });

    it('recusa no nome de um arquivo vazio', async () => {
      await publicar(SEGREDO, '', 'x');
      await recusar();
    });

    it('recusa no nome de uma pasta vazia', async () => {
      const vazia = join(raiz, 'vazia');
      writeFileSync(vazia, '');
      const arvore = join(raiz, 'arvore');
      const vaziaId = await naVm('hash-object', '-w', '-t', 'tree', vazia);
      const [leia, config] = [await naVm('rev-parse', 'HEAD:leia.txt'), await naVm('rev-parse', 'HEAD:config.txt')];
      const item = (modo: string, nome: string, id: string) => Buffer.concat([Buffer.from(`${modo} ${nome}\0`), Buffer.from(id, 'hex')]);
      writeFileSync(arvore, Buffer.concat([
        item('100644', 'config.txt', config), item('100644', 'leia.txt', leia), item('40000', SEGREDO, vaziaId),
      ]));
      const nova = await naVm('hash-object', '-w', '-t', 'tree', arvore);
      await naVm('update-ref', 'HEAD', await naVm('commit-tree', nova, '-p', origem, '-m', 'x'));
      await recusar();
    });

    it('recusa depois de um zero na mensagem, que o `git log` não mostraria', async () => {
      const arvore = await naVm('rev-parse', 'HEAD^{tree}');
      const pessoa = 'sala <sala@sala.invalid> 1766600000 +0000';
      const arquivo = join(raiz, 'commit');
      writeFileSync(arquivo, `tree ${arvore}\nparent ${origem}\nauthor ${pessoa}\ncommitter ${pessoa}\n\nmuda\0${SEGREDO}\n`);
      const commit = await naVm('hash-object', '-w', '-t', 'commit', '--literally', arquivo);
      // Hoje a conferência do git já o recusa antes, mas a dos segredos não depende dela.
      const pasta = mkdtempSync(join(raiz, 'quarentena-'));
      const quarentena = new Quarentena(executarProcesso, pasta);
      await quarentena.criar(join(vm, '.git/objects'));
      await expect(recusarSegredos(quarentena, origem, [commit], [SEGREDO])).rejects.toThrow('segredo de teste');
      await naVm('update-ref', 'HEAD', commit);
      expect((await falhar({ bundle: await tirarBundle(), segredos: [SEGREDO] })).definitivo).toBe(true);
      await semBranch();
    });

    it.each(['tree', 'parent'])('recusa numa linha a mais do commit que imite a do campo %s', async (campo) => {
      const arvore = await naVm('rev-parse', 'HEAD^{tree}');
      const pessoa = 'sala <sala@sala.invalid> 1766600000 +0000';
      const arquivo = join(raiz, 'commit');
      writeFileSync(arquivo, `tree ${arvore}\nparent ${origem}\nauthor ${pessoa}\ncommitter ${pessoa}\n${campo} ${SEGREDO}\n\nmuda\n`);
      const commit = await naVm('hash-object', '-w', '-t', 'commit', '--literally', arquivo);
      const quarentena = new Quarentena(executarProcesso, mkdtempSync(join(raiz, 'quarentena-')));
      await quarentena.criar(join(vm, '.git/objects'));
      await expect(recusarSegredos(quarentena, origem, [commit], [SEGREDO])).rejects.toThrow('segredo de teste');
      await recusarSegredos(quarentena, origem, [commit], [arvore, origem]); // os hashes dos campos de verdade não contam
    });

    it('recusa no nome e no e-mail de quem assina o commit', async () => {
      writeFileSync(join(vm, 'a.txt'), 'a');
      await naVm('add', '-A');
      await naVm('commit', '-qm', 'a', `--author=x <${SEGREDO}@sala.invalid>`);
      await recusar();
    });

    it('recusa no destino de um link', async () => {
      symlinkSync(`/run/${SEGREDO}`, join(vm, 'link'));
      await naVm('add', '-A');
      await naVm('commit', '-qm', 'link');
      await recusar();
    });

    it('um segredo curto não é confundido com hash, data ou fuso do commit', async () => {
      const commit = await publicar('a.txt', 'x');
      const [data] = (await naVm('log', '-1', '--format=%at')).split('\n');
      const segredos = [commit.slice(0, 4), origem.slice(0, 5), data!.slice(0, 6), '+0000', '-0300'];
      expect(await enviar({ bundle: await tirarBundle(), segredos })).toEqual({ commit });
    });

    describe('num arquivo grande', () => {
      const comSegredoEm = (posicao: number, segredo: Buffer) => {
        const conteudo = Buffer.alloc(2 * PEDACO_EM_BYTES + 500, 'texto qualquer\r\n');
        segredo.copy(conteudo, posicao);
        return conteudo;
      };

      it('acha o que fica entre dois pedaços da leitura', async () => {
        for (const antes of [1, SEGREDO.length - 1]) {
          await publicar('a.bin', comSegredoEm(PEDACO_EM_BYTES - antes, Buffer.from(SEGREDO)));
          await recusar();
          await naVm('reset', '-q', '--hard', origem);
        }
      });

      it('também o partido por zeros e fins de linha, mais longos que ele', async () => {
        const partido = Buffer.from([...SEGREDO].join('\r\0\0\0'), 'latin1');
        await publicar('a.bin', comSegredoEm(PEDACO_EM_BYTES - Math.floor(partido.length / 2), partido));
        await recusar();
      });

      it('e na mensagem comprida de um commit', async () => {
        const mensagem = join(raiz, 'mensagem');
        writeFileSync(mensagem, `${'texto qualquer\n'.repeat(Math.ceil(PEDACO_EM_BYTES / 15))}${SEGREDO}\n`);
        writeFileSync(join(vm, 'a.txt'), 'a');
        await naVm('add', '-A');
        await naVm('commit', '-qF', mensagem);
        await recusar();
      });

      it('sem parar o resto da plataforma enquanto procura', async () => {
        await publicar('a.bin', Buffer.alloc(49 * 1024 * 1024, 'texto\0qualquer\r\n'));
        const bundle = await tirarBundle();
        // O que esta thread gasta entre duas voltas do laço de eventos: ao contrário do relógio, não conta o que a máquina faz com os outros.
        let [maiorMs, terminou, antes] = [0, false, process.threadCpuUsage()];
        const medir = () => {
          const { user, system } = process.threadCpuUsage(antes);
          maiorMs = Math.max(maiorMs, (user + system) / 1000);
          antes = process.threadCpuUsage();
          if (!terminou) setImmediate(medir);
        };
        setImmediate(medir);
        await enviar({ bundle, segredos: Array.from({ length: 20 }, (_, i) => `${SEGREDO}-${i}`) });
        terminou = true;
        expect(maiorMs).toBeLessThan(500);
      }, 30_000);
    });

    describe('que já estava no repositório', () => {
      const LINHAS = Array.from({ length: 40 }, (_, i) => `linha ${i}`).join('\n');

      beforeEach(async () => {
        mkdirSync(join(vm, 'pasta'));
        await publicar('pasta/antigo.txt', `${LINHAS}\n${SEGREDO}\n`);
        origem = await publicar(`${SEGREDO}.txt`, `outro\n`);
        await naVm('push', '-q', github, 'HEAD:refs/heads/main');
        await naVm('update-ref', 'refs/sala/origem', origem);
        await atualizarCache();
      });
      const aceitar = async (commit: string) =>
        expect(await enviar({ bundle: await tirarBundle(), segredos: [SEGREDO] })).toEqual({ commit });

      it('aceita tirá-lo e, depois, voltar o arquivo como era', async () => {
        await publicar('pasta/antigo.txt', LINHAS);
        await aceitar(await publicar('pasta/antigo.txt', `${LINHAS}\n${SEGREDO}\n`));
      });

      it('aceita mudar o resto do arquivo', async () => {
        await aceitar(await publicar('pasta/antigo.txt', `novo\n${LINHAS}\nsenha=${SEGREDO}\n`));
      });

      it('aceita mover ou copiar o arquivo, mesmo mudando algo nele', async () => {
        await publicar('copia.txt', `${LINHAS}\n${SEGREDO}\n`);
        await publicar('outra.txt', `${LINHAS}\n${SEGREDO}\nmais\n`);
        rmSync(join(vm, 'pasta/antigo.txt'));
        await aceitar(await publicar('novo.txt', `${LINHAS}\n${SEGREDO}\nfim\n`));
      });

      it('recusa levá-lo a um arquivo que não o tinha', async () => {
        await publicar('leia.txt', `use ${SEGREDO}\n`);
        await recusar();
      });
    });
  });

  it('aceita uma sala que só apaga muito conteúdo', async () => {
    // Mais do que o executor aceita ler de uma vez.
    for (const nome of ['a', 'b']) writeFileSync(join(vm, `${nome}.bin`), Buffer.alloc(35 * 1024 * 1024, `${nome}\n`));
    origem = await publicar('c.txt', 'c');
    await naVm('push', '-q', github, 'HEAD:refs/heads/main');
    await naVm('update-ref', 'refs/sala/origem', origem);
    await atualizarCache();
    for (const nome of ['a', 'b']) rmSync(join(vm, `${nome}.bin`));
    const commit = await publicar('c.txt', 'd');
    expect(await enviar({ bundle: await tirarBundle(), segredos: [SEGREDO] })).toEqual({ commit });
  }, 30_000);

  describe('quando o git local falha', () => {
    const noFetch = (resposta: string) => comGithubLocal((linha) => (linha.includes(' fetch ') ? resposta : undefined)).executor;

    it('guarda na causa o que ele disse, curto e sem a chave nem os segredos', async () => {
      await publicar('a.txt', 'a');
      const conteudo = `fatal: ${CHAVE} ${CHAVE_CODIFICADA} ${encodeURIComponent(CHAVE)} ${SEGREDO} INI abc\n`;
      const executor = noFetch(`fatal: começo\n${conteudo.repeat(500)}`);
      const erro = await falhar({ bundle: await tirarBundle(), segredos: ['', SEGREDO, 'INI\nabc'] }, executor);
      expect(erro).toMatchObject({ definitivo: true, message: expect.stringContaining('corrompidas') });
      expect(erro.cause).toContain('fatal: ');
      expect((erro.cause as string).length).toBeLessThan(5000);
      for (const valor of [CHAVE, CHAVE_CODIFICADA, SEGREDO]) expect(tudoDe(erro)).not.toContain(valor);
      expect(tudoDe(erro)).not.toMatch(/INI|abc/);
    });

    it('a causa de um bundle corrompido de verdade é a do git', async () => {
      const bundle = join(raiz, 'ruim.bundle');
      writeFileSync(bundle, `# v2 git bundle\n${'a'.repeat(40)} HEAD\n\nPACKlixo`);
      expect((await falhar({ bundle })).cause).toMatch(/pack|index/i);
    });

    it.each([
      'fatal: Out of memory, malloc failed (tried to allocate 3000000000 bytes)',
      'fatal: mmap failed: Cannot allocate memory',
      'error: index-pack died of signal 24',
      'error: index-pack died of signal 25',
      'Não foi possível executar "prlimit": stdout maxBuffer length exceeded',
    ])('passar dos nossos limites é definitivo, e não é corrupção: %s', async (resposta) => {
      await publicar('a.txt', 'a');
      const erro = await falhar({ bundle: await tirarBundle() }, noFetch(resposta));
      expect(erro).toMatchObject({ definitivo: true, message: expect.stringContaining('grandes demais'), cause: resposta });
    });

    it.each([
      'fatal: unable to open x: Too many open files',
      'fatal: write error: No space left on device',
      'error: cannot fork() for index-pack: Resource temporarily unavailable',
      'O processo "prlimit" não terminou em 60 s e foi encerrado',
      'error: index-pack died of signal 9',
    ])('falta de recurso da máquina é passageira: %s', async (resposta) => {
      await publicar('a.txt', 'a');
      const erro = await falhar({ bundle: await tirarBundle() }, noFetch(resposta));
      expect(erro).toMatchObject({ definitivo: false, cause: resposta });
    });

    it('saída grande demais ao conferir o histórico é definitiva', async () => {
      await publicar('a.txt', 'a');
      const { executor } = comGithubLocal((linha) =>
        linha.includes(' rev-list ') ? 'Não foi possível executar "prlimit": stdout maxBuffer length exceeded' : undefined);
      expect((await falhar({ bundle: await tirarBundle() }, executor)).definitivo).toBe(true);
    });

    it('só o arquivo que não existe é dado como não encontrado', async () => {
      expect(await falhar({ bundle: join(raiz, 'nenhum') })).toMatchObject({
        definitivo: true, message: expect.stringContaining('não foram encontradas'),
      });
      const fechado = join(raiz, 'fechado.bundle');
      writeFileSync(fechado, '# v2 git bundle\n', { mode: 0 });
      expect(await falhar({ bundle: fechado })).toMatchObject({ definitivo: false, cause: expect.stringContaining('EACCES') });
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

  it.each([
    'fatal: Out of memory, malloc failed (tried to allocate 3000000000 bytes)',
    'error: pack-objects died of signal 24',
    'Processo "prlimit" encerrado pelo sinal SIGXCPU',
  ])('passar dos nossos limites no envio é definitivo: %s', async (resposta) => {
    const { executor } = comGithubLocal((linha) => (linha.includes(' push ') ? resposta : undefined));
    expect(await falhar({}, executor)).toMatchObject({ definitivo: true, message: expect.stringContaining('grandes demais') });
    // O mesmo dito pelo GitHub é um problema dele, que passa.
    const remoto = comGithubLocal((linha) => (linha.includes(' push ') ? `remote: ${resposta}` : undefined));
    expect((await falhar({}, remoto.executor)).definitivo).toBe(false);
  });

  it('diz se a branch da sala existe no GitHub, sem confundi-la com outra', async () => {
    const existe = (executor = comGithubLocal().executor) => branchExiste(executor, projeto, SALA, CHAVE, dados);
    expect(await existe()).toBe(false);
    await publicar('a.txt', 'a');
    await enviar({ bundle: await tirarBundle() });
    expect(await existe()).toBe(true);
    expect(await branchExiste(comGithubLocal().executor, projeto, 'ffffffff', CHAVE, dados)).toBe(false);
    const fora = comGithubLocal(() => `fatal: Could not resolve host ${CHAVE}`);
    const erro = await existe(fora.executor).then(() => expect.unreachable(), (motivo: Error) => motivo);
    expect(erro).toMatchObject({ definitivo: false });
    expect(tudoDe(erro)).not.toContain(CHAVE);
    expect(fora.chamadas[0]!.linha).toMatch(/^prlimit .* ls-remote /);
  });

  it('na subida, apaga só as pastas de envio que uma queda deixou', async () => {
    for (const nome of ['envio-abc123', 'loja-abc123']) mkdirSync(join(dados, 'tmp', nome, 'objects'), { recursive: true });
    await limparEnvios(dados);
    expect(readdirSync(join(dados, 'tmp'))).toEqual(['loja-abc123']);
    rmSync(join(dados, 'tmp'), { recursive: true });
    await limparEnvios(dados); // numa instalação nova, a pasta ainda não existe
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
