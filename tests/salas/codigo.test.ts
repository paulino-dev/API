import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { executarProcesso, type Executor } from '../../src/comando.js';
import type { Projeto } from '../../src/config.js';
import { obterCodigo } from '../../src/salas/codigo.js';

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
  const executor: Executor = async (programa, argumentos) => {
    chamadas.push([programa, ...argumentos]);
    const erro = responder([programa, ...argumentos].join(' '));
    return erro === undefined ? executarProcesso(programa, argumentos) : { codigo: 128, saida: '', erro };
  };
  return { executor, chamadas };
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
  projeto = { id: 'x', nome: 'X', repositorio: origem, branch: 'outra', receita: 'r.json' };
});

afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(raiz, { recursive: true, force: true });
});

describe('obterCodigo', () => {
  it('devolve o commit da branch pedida', async () => {
    const { commit, arquivoTar } = await obterCodigo(executarProcesso, projeto, TOKEN, dados);
    expect(commit).toBe(await naOrigem('rev-parse', 'outra'));
    expect(arquivoTar).toBe(join(dados, 'tmp', `x-${commit}.tar.gz`));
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
    expect(chamadas.some((c) => c.includes('--bare'))).toBe(false);
    expect(readdirSync(join(await extrair(segunda.arquivoTar), 'projeto'))).toContain('novo.txt');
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

  it('um primeiro clone que falha não deixa cache pela metade', async () => {
    const { executor } = espiao((linha) => {
      if (!linha.includes('--bare')) return undefined;
      const destino = linha.split(' ').at(-1)!;
      mkdirSync(destino, { recursive: true });
      return 'conexão perdida';
    });
    await expect(obterCodigo(executor, projeto, TOKEN, dados)).rejects.toThrow('conexão perdida');
    await expect(obterCodigo(executarProcesso, projeto, TOKEN, dados)).resolves.toBeDefined();
  });

  it('entrega o token ao git só pelo ambiente e só nas chamadas de rede', async () => {
    const { executor, chamadas } = espiao();
    await obterCodigo(executor, projeto, TOKEN, dados);
    await obterCodigo(executor, projeto, TOKEN, dados);
    const doGit = chamadas.filter((c) => c.includes('git'));
    expect(doGit.every((c) => c[0] === 'env' && c.includes('GIT_TERMINAL_PROMPT=0'))).toBe(true);
    for (const chamada of doGit) {
      const argumentosDoGit = chamada.slice(chamada.indexOf('git')).join(' ');
      expect(argumentosDoGit).not.toContain(TOKEN);
      expect(argumentosDoGit).not.toContain(TOKEN_CODIFICADO);
    }
    const comToken = doGit.filter((c) => c.join(' ').includes(TOKEN_CODIFICADO));
    expect(comToken).toHaveLength(2);
    expect(comToken[0]).toContain('--bare');
    expect(comToken[1]).toContain('fetch');

    // O próprio git confirma que lê o cabeçalho e o credential.helper vazio desse ambiente.
    const ambiente = comToken[0]!.slice(1, comToken[0]!.indexOf('git'));
    const ler = (chave: string) => rodar('env', ...ambiente, 'git', 'config', '--get', chave);
    expect(await ler('http.extraHeader')).toBe(`Authorization: Basic ${TOKEN_CODIFICADO}`);
    expect(await ler('credential.helper')).toBe('');
  });

  it('sem token, não envia cabeçalho', async () => {
    const { executor, chamadas } = espiao();
    await obterCodigo(executor, projeto, '', dados);
    expect(chamadas.flat().join(' ')).not.toContain('Authorization');
  });

  it('o token não aparece na mensagem de erro', async () => {
    const { executor } = espiao((linha) =>
      linha.includes('--bare') ? `fatal: ${TOKEN} e Basic ${TOKEN_CODIFICADO} recusados` : undefined,
    );
    const erro: Error = await obterCodigo(executor, projeto, TOKEN, dados).then(
      () => expect.unreachable(),
      (motivo) => motivo,
    );
    expect(erro.message).toContain('git clone --bare');
    expect(erro.message).toContain('recusados');
    expect(`${erro.message}${erro.stack}${JSON.stringify(erro)}`).not.toContain(TOKEN);
    expect(`${erro.message}${erro.stack}${JSON.stringify(erro)}`).not.toContain(TOKEN_CODIFICADO);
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
