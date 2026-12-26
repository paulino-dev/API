import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { executarProcesso, type Executor } from '../../src/comando.js';
import type { Projeto } from '../../src/projetos/projetos.js';
import { arquivosAlterados, obterCodigo } from '../../src/salas/codigo.js';

const TOKEN = 'ghp_segredo123';
const TOKEN_CODIFICADO = Buffer.from(`x-access-token:${TOKEN}`).toString('base64');

let raiz: string;
let origem: string;
let dados: string;
let projeto: Projeto;

async function rodar(programa: string, ...argumentos: string[]): Promise<string> {
  const { codigo, saida, erro } = await executarProcesso(programa, argumentos);
  if (codigo !== 0) throw new Error(`${programa} ${argumentos.join(' ')}: ${erro}`);
  return saida.trim();
}

const naOrigem = (...argumentos: string[]) => rodar('git', '-C', origem, ...argumentos);

async function gravarCommit(arquivo: string, conteudo: string): Promise<string> {
  writeFileSync(join(origem, arquivo), conteudo);
  await naOrigem('add', arquivo);
  await naOrigem('-c', 'user.name=Teste', '-c', 'user.email=teste@exemplo.invalid', 'commit', '-qm', arquivo);
  return naOrigem('rev-parse', 'HEAD');
}

async function extrair(arquivoTar: string): Promise<string> {
  const destino = mkdtempSync(join(raiz, 'extraido-'));
  await rodar('tar', '-xzf', arquivoTar, '-C', destino);
  return destino;
}

function arquivosDe(pasta: string): string[] {
  return readdirSync(pasta, { recursive: true, withFileTypes: true })
    .filter((item) => item.isFile())
    .map((item) => join(item.parentPath, item.name));
}

// Executa de verdade, gravando as chamadas; `responder` pode substituir alguma.
function espiao(responder: (linha: string) => string | undefined = () => undefined) {
  const chamadas: string[][] = [];
  const ambientes: Record<string, string>[] = [];
  const executor: Executor = async (programa, argumentos, ambiente = {}) => {
    chamadas.push([programa, ...argumentos]);
    ambientes.push(ambiente);
    const erro = responder([programa, ...argumentos].join(' '));
    return erro === undefined ? executarProcesso(programa, argumentos, ambiente) : { codigo: 128, saida: '', erro };
  };
  return { executor, chamadas, ambientes };
}

// O próprio git confirma que lê a configuração desse ambiente.
async function lerDoGit(ambiente: Record<string, string>, chave: string): Promise<string> {
  const { saida } = await executarProcesso('git', ['config', '--get', chave], ambiente);
  return saida.trim();
}

beforeEach(async () => {
  // As configurações pessoais do git não podem influir nos testes.
  vi.stubEnv('GIT_CONFIG_GLOBAL', '/dev/null');
  raiz = mkdtempSync(join(tmpdir(), 'api-codigo-'));
  origem = join(raiz, 'origem');
  dados = join(raiz, 'dados');
  await rodar('git', 'init', '-q', '-b', 'main', origem);
  await gravarCommit('leia.txt', 'principal');
  await naOrigem('checkout', '-qb', 'outra');
  await gravarCommit('outra.txt', 'da outra');
  await naOrigem('checkout', '-q', 'main');
  projeto = {
    id: 'x', nome: 'X', repositorio: origem, branch: 'outra', receita: 'r.json', modelo: 'm', tetoPorSalaUsd: 10, ativo: true,
  };
});

afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(raiz, { recursive: true, force: true });
});

describe('obterCodigo', () => {
  it('devolve o commit da branch pedida', async () => {
    const { commit, arquivoTar } = await obterCodigo(executarProcesso, projeto, TOKEN, dados);
    expect(commit).toBe(await naOrigem('rev-parse', 'outra'));
    expect(arquivoTar.startsWith(join(dados, 'tmp', `x-${commit}-`))).toBe(true);
    // Outro processo pode ter pedido o mesmo commit, e apaga só o dele.
    expect((await obterCodigo(executarProcesso, projeto, TOKEN, dados)).arquivoTar).not.toBe(arquivoTar);
  });

  it('o pacote traz a pasta projeto/ com os arquivos e o .git', async () => {
    const { arquivoTar, commit } = await obterCodigo(executarProcesso, projeto, TOKEN, dados);
    const extraido = await extrair(arquivoTar);
    expect(readdirSync(extraido)).toEqual(['projeto']);
    expect(readdirSync(join(extraido, 'projeto')).sort()).toEqual(['.git', 'leia.txt', 'outra.txt']);
    const git = (...argumentos: string[]) => rodar('git', '-C', join(extraido, 'projeto'), ...argumentos);
    expect(await git('rev-parse', 'HEAD')).toBe(commit);
    expect(await git('branch', '--show-current')).toBe('outra');
    expect(await git('status', '--porcelain')).toBe('');
  });

  it('o pacote só traz o que a branch alcança', async () => {
    const deOutraBranch = await gravarCommit('so-na-main.txt', 'x');
    const { arquivoTar, commit } = await obterCodigo(executarProcesso, projeto, TOKEN, dados);
    const copia = join(await extrair(arquivoTar), 'projeto');
    expect(await rodar('git', '-C', copia, 'cat-file', '-t', commit)).toBe('commit');
    await expect(rodar('git', '-C', copia, 'cat-file', '-t', deOutraBranch)).rejects.toThrow();
  });

  it('o .git/config do pacote não tem nenhum [remote', async () => {
    const { arquivoTar } = await obterCodigo(executarProcesso, projeto, TOKEN, dados);
    const configuracao = readFileSync(join(await extrair(arquivoTar), 'projeto/.git/config'), 'utf8');
    expect(configuracao).toContain('[core]');
    expect(configuracao).not.toContain('[remote');
    expect(configuracao).not.toContain(origem);
  });

  it('uma segunda chamada reaproveita o cache em <dados>/repos/<id>.git e traz commits novos', async () => {
    const primeira = await obterCodigo(executarProcesso, projeto, TOKEN, dados);
    expect(readdirSync(join(dados, 'repos'))).toEqual(['x.git']);
    await naOrigem('checkout', '-q', 'outra');
    const novo = await gravarCommit('novo.txt', 'novo');
    const { executor, chamadas } = espiao();
    const segunda = await obterCodigo(executor, projeto, TOKEN, dados);
    expect(segunda.commit).toBe(novo);
    expect(segunda.commit).not.toBe(primeira.commit);
    expect(chamadas.some((c) => c.includes('init'))).toBe(false);
    expect(readdirSync(join(await extrair(segunda.arquivoTar), 'projeto'))).toContain('novo.txt');
  });

  describe('as branches das salas', () => {
    const doCache = () => rodar('git', '-C', join(dados, 'repos/x.git'), 'for-each-ref', '--format=%(refname)', 'refs/heads');

    it('não vêm para o cache, nem no primeiro download nem depois', async () => {
      await naOrigem('checkout', '-qb', 'sala/0a1b2c3d');
      const daSala = await gravarCommit('sala.txt', 'da sala');
      for (let vez = 0; vez < 2; vez++) {
        await obterCodigo(executarProcesso, projeto, TOKEN, dados);
        expect(await doCache()).toBe('refs/heads/main\nrefs/heads/outra');
        await expect(rodar('git', '-C', join(dados, 'repos/x.git'), 'cat-file', '-e', daSala)).rejects.toThrow();
      }
    });

    it('que já estavam no cache saem dele', async () => {
      await obterCodigo(executarProcesso, projeto, TOKEN, dados);
      const cache = join(dados, 'repos/x.git');
      await rodar('git', '-C', cache, 'update-ref', 'refs/heads/sala/0a1b2c3d', 'refs/heads/main');
      await naOrigem('branch', 'sala'); // não caberia no cache ao lado de sala/0a1b2c3d
      await obterCodigo(executarProcesso, projeto, TOKEN, dados);
      expect(await doCache()).toBe('refs/heads/main\nrefs/heads/outra\nrefs/heads/sala');
    });
  });

  it('o commit de uma sala aberta continua no cache depois de a branch ser reescrita', async () => {
    // Faz a manutenção automática do git agir já, e sem ir para segundo plano.
    const comManutencao: Executor = (programa, argumentos, ambiente = {}) => {
      const n = Number(ambiente.GIT_CONFIG_COUNT ?? 0);
      const extras = Object.entries({
        'fetch.unpackLimit': '1', 'gc.autoPackLimit': '1', 'gc.autoDetach': 'false', 'maintenance.autoDetach': 'false',
      });
      const configuracao = extras.flatMap(([chave, valor], i) => [
        [`GIT_CONFIG_KEY_${n + i}`, chave], [`GIT_CONFIG_VALUE_${n + i}`, valor],
      ]);
      return executarProcesso(programa, argumentos, {
        ...ambiente, ...Object.fromEntries(configuracao), GIT_CONFIG_COUNT: String(n + extras.length),
      });
    };
    const cache = join(dados, 'repos/x.git');
    const { commit } = await obterCodigo(executarProcesso, projeto, TOKEN, dados);
    await rodar('git', '-C', cache, 'repack', '-qad');
    const antigo = new Date('2020-01-01');
    for (const arquivo of arquivosDe(join(cache, 'objects'))) utimesSync(arquivo, antigo, antigo);
    await naOrigem('branch', '-f', 'outra', 'main');
    for (let i = 0; i < 3; i++) {
      await gravarCommit(`m${i}.txt`, `${i}`);
      await obterCodigo(comManutencao, projeto, TOKEN, dados);
    }
    expect(await rodar('git', '-C', cache, 'cat-file', '-t', commit)).toBe('commit');
  });

  it('a configuração pessoal do git de quem roda a plataforma não vale: nem ganchos, nem filtros, nem outro endereço', async () => {
    const modelo = join(raiz, 'modelo');
    mkdirSync(join(modelo, 'hooks'), { recursive: true });
    writeFileSync(join(modelo, 'hooks/post-checkout'), `#!/bin/sh\ntouch ${raiz}/rodou\n`, { mode: 0o755 });
    writeFileSync(join(raiz, 'gitconfig'), `[init]\n\ttemplateDir = ${modelo}\n[core]\n\thooksPath = ${modelo}/hooks\n[url "${raiz}/outro"]\n\tinsteadOf = ${origem}\n`);
    vi.stubEnv('GIT_CONFIG_GLOBAL', join(raiz, 'gitconfig'));
    const { arquivoTar } = await obterCodigo(executarProcesso, projeto, TOKEN, dados);
    expect(existsSync(join(raiz, 'rodou'))).toBe(false);
    expect(existsSync(join(await extrair(arquivoTar), 'projeto/.git/hooks/post-checkout'))).toBe(false);
  });

  it('segue o endereço do repositório quando ele muda na configuração', async () => {
    await obterCodigo(executarProcesso, projeto, TOKEN, dados);
    const mudado = join(raiz, 'mudado');
    await rodar('git', 'clone', '-q', '--branch', 'outra', origem, mudado);
    origem = mudado;
    const novo = await gravarCommit('mudado.txt', 'm');
    const { commit } = await obterCodigo(executarProcesso, { ...projeto, repositorio: mudado }, TOKEN, dados);
    expect(commit).toBe(novo);
  });

  it('branch inexistente lança "A branch \'x\' não existe no repositório."', async () => {
    await expect(obterCodigo(executarProcesso, { ...projeto, branch: 'x' }, TOKEN, dados)).rejects.toThrow(
      "A branch 'x' não existe no repositório.",
    );
    expect(readdirSync(join(dados, 'tmp'))).toEqual([]);
  });

  it('aceita uma pasta de dados relativa', async () => {
    const { arquivoTar } = await obterCodigo(executarProcesso, projeto, TOKEN, relative(process.cwd(), dados));
    expect(arquivosDe(join(dados, 'tmp'))).toEqual([arquivoTar]);
  });

  it('deixa em tmp só o pacote e, se falhar, nada', async () => {
    const { arquivoTar } = await obterCodigo(executarProcesso, projeto, TOKEN, dados);
    expect(readdirSync(join(dados, 'tmp'))).toEqual([relative(join(dados, 'tmp'), arquivoTar)]);
    rmSync(arquivoTar);
    const { executor } = espiao((linha) => (linha.startsWith('tar ') ? 'disco cheio' : undefined));
    await expect(obterCodigo(executor, projeto, TOKEN, dados)).rejects.toThrow('disco cheio');
    expect(readdirSync(join(dados, 'tmp'))).toEqual([]);
  });

  it('um primeiro download que falha não deixa cache pela metade', async () => {
    const { executor } = espiao((linha) => (linha.includes(' fetch ') ? 'conexão perdida' : undefined));
    await expect(obterCodigo(executor, projeto, TOKEN, dados)).rejects.toThrow('conexão perdida');
    expect(readdirSync(join(dados, 'repos'))).toEqual([]);
    await expect(obterCodigo(executarProcesso, projeto, TOKEN, dados)).resolves.toBeDefined();
  });

  it('entrega o token ao git só pelo ambiente e só nas chamadas de rede', async () => {
    const { executor, chamadas, ambientes } = espiao();
    await obterCodigo(executor, projeto, TOKEN, dados);
    await obterCodigo(executor, projeto, TOKEN, dados);
    const argumentos = chamadas.flat().join(' ');
    expect(argumentos).not.toContain(TOKEN);
    expect(argumentos).not.toContain(TOKEN_CODIFICADO);

    const doGit = chamadas.flatMap((c, i) => (c[0] === 'git' ? [{ chamada: c, ambiente: ambientes[i]! }] : []));
    for (const { ambiente } of doGit) expect(ambiente).toMatchObject({ GIT_TERMINAL_PROMPT: '0', GIT_ASKPASS: '' });
    const comToken = doGit.filter(({ ambiente }) => JSON.stringify(ambiente).includes(TOKEN_CODIFICADO));
    expect(comToken).toHaveLength(2);
    for (const { chamada } of comToken) expect(chamada).toContain('fetch');
    expect(await lerDoGit(comToken[0]!.ambiente, 'http.extraHeader')).toBe(`Authorization: Basic ${TOKEN_CODIFICADO}`);
    expect(await lerDoGit(comToken[0]!.ambiente, 'credential.helper')).toBe('');
  });

  it.each([TOKEN, ''])('com o token "%s", o git desiste de uma rede parada por 60 s', async (token) => {
    const { executor, chamadas, ambientes } = espiao();
    await obterCodigo(executor, projeto, token, dados);
    await obterCodigo(executor, projeto, token, dados);
    const deRede = ambientes.filter((_, i) => chamadas[i]!.includes('fetch'));
    expect(deRede).toHaveLength(2);
    for (const ambiente of deRede) {
      expect(await lerDoGit(ambiente, 'http.lowSpeedLimit')).toBe('1000');
      expect(await lerDoGit(ambiente, 'http.lowSpeedTime')).toBe('60');
    }
  });

  it('sem token, não envia cabeçalho', async () => {
    const { executor, ambientes } = espiao();
    await obterCodigo(executor, projeto, '', dados);
    expect(JSON.stringify(ambientes)).not.toContain('Authorization');
  });

  it('o token não aparece na mensagem de erro', async () => {
    const { executor } = espiao((linha) =>
      linha.includes(' fetch ') ? `fatal: ${TOKEN} e Basic ${TOKEN_CODIFICADO} recusados` : undefined,
    );
    const erro: Error = await obterCodigo(executor, projeto, TOKEN, dados).then(
      () => expect.unreachable(),
      (motivo) => motivo,
    );
    expect(erro.message).toMatch(/git .*fetch/);
    expect(erro.message).toContain('recusados');
    expect(`${erro.message}${erro.stack}${JSON.stringify(erro)}`).not.toContain(TOKEN);
    expect(`${erro.message}${erro.stack}${JSON.stringify(erro)}`).not.toContain(TOKEN_CODIFICADO);
  });

  it('diz os arquivos alterados entre dois commits do cache, até 50, com o total', async () => {
    const antes = await naOrigem('rev-parse', 'HEAD');
    for (let i = 0; i < 60; i++) writeFileSync(join(origem, `novo ação ${String(i).padStart(2, '0')}.txt`), 'x');
    await naOrigem('add', '.');
    await naOrigem('-c', 'user.name=Teste', '-c', 'user.email=teste@exemplo.invalid', 'commit', '-qm', 'muitos');
    const depois = await naOrigem('rev-parse', 'HEAD');
    await obterCodigo(executarProcesso, projeto, TOKEN, dados);
    const comparar = (de: string, ate: string) => arquivosAlterados(executarProcesso, projeto.id, dados, de, ate);
    const mudou = (await comparar(antes, depois))!;
    expect(mudou.total).toBe(60);
    expect(mudou.arquivos).toHaveLength(50);
    expect(mudou.arquivos[0]).toBe('novo ação 00.txt');
    expect(await comparar(depois, depois)).toEqual({ arquivos: [], total: 0 });
    for (const sumido of ['f'.repeat(40), '', '--output=/tmp/x', 'HEAD']) expect(await comparar(sumido, depois)).toBeUndefined();
    expect(await arquivosAlterados(executarProcesso, 'sem-cache', dados, antes, depois)).toBeUndefined();
  });

  it('o token não fica no disco, nem no cache nem no pacote', async () => {
    await obterCodigo(executarProcesso, projeto, TOKEN, dados);
    const { arquivoTar } = await obterCodigo(executarProcesso, projeto, TOKEN, dados);
    const arquivos = [...arquivosDe(dados), ...arquivosDe(await extrair(arquivoTar))];
    expect(arquivos.length).toBeGreaterThan(10);
    for (const arquivo of arquivos) {
      const conteudo = readFileSync(arquivo);
      expect(conteudo.includes(TOKEN), arquivo).toBe(false);
      expect(conteudo.includes(TOKEN_CODIFICADO), arquivo).toBe(false);
    }
  });
});
