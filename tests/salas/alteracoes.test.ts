import { execFileSync } from 'node:child_process';
import { chmodSync, existsSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ErroDeEnvio } from '../../src/github/erro-de-envio.js';
import { gravarAlteracoes, gravarCommits } from '../../src/salas/alteracoes.js';
import type { ClienteIncus } from '../../src/salas/incus.js';

let pasta: string;
beforeEach(() => { pasta = mkdtempSync(join(tmpdir(), 'api-alteracoes-')); });
afterEach(() => rmSync(pasta, { recursive: true, force: true }));

const ambiente = { PATH: process.env.PATH, HOME: '/nonexistent', GIT_CONFIG_NOSYSTEM: '1', LANG: 'C' };
const git = (repositorio: string, ...argumentos: string[]) => execFileSync(
  'git', ['-c', 'user.name=t', '-c', 'user.email=t@t.invalid', ...argumentos], { cwd: repositorio, env: ambiente, encoding: 'utf8' },
);

/** O comando que iria para a VM roda aqui, com o git de verdade. */
const incusDaqui = (repositorio: string) => ({
  gravarSaida: async (_nome: string, comando: string, destino: string) => {
    writeFileSync(destino, execFileSync('bash', ['-c', comando], { cwd: repositorio, env: ambiente }), { flag: 'wx' });
  },
}) as unknown as ClienteIncus;

it('a configuração do git da sala não muda o patch nem executa nada, e ele se aplica ao código do início', async () => {
  const sala = join(pasta, 'sala');
  git(pasta, 'init', '-q', '-b', 'main', sala);
  writeFileSync(join(sala, 'a.txt'), 'um\ndois\ntrês\n');
  writeFileSync(join(sala, 'antigo.txt'), 'conteúdo que só muda de nome\n'.repeat(20));
  writeFileSync(join(sala, 'b.bin'), Buffer.from([0, 1, 2, 3]));
  git(sala, 'add', '-A');
  git(sala, 'commit', '-qm', 'início');
  git(sala, 'update-ref', 'refs/sala/inicio', 'HEAD');
  const vazio = join(pasta, 'vazio.patch');
  expect(await gravarAlteracoes(incusDaqui(sala), 'n', vazio)).toBe(false); // nada mudou ainda
  expect(readFileSync(vazio, 'utf8')).toBe('');
  const original = join(pasta, 'original');
  git(pasta, 'clone', '-q', sala, original);
  writeFileSync(join(sala, 'a.txt'), 'um\nDOIS\ntrês\n');
  writeFileSync(join(sala, 'ação.txt'), 'novo\n');
  writeFileSync(join(sala, 'b.bin'), Buffer.from([0, 9, 8, 7]));
  renameSync(join(sala, 'antigo.txt'), join(sala, 'renomeado.txt'));
  git(sala, 'add', '-A');
  git(sala, 'commit', '-qm', 'mudança');

  const destino = join(pasta, 'limpo.patch');
  expect(await gravarAlteracoes(incusDaqui(sala), 'n', destino)).toBe(true);
  const limpo = readFileSync(destino, 'utf8');

  const marca = join(pasta, 'executou');
  const programa = join(pasta, 'programa.sh');
  writeFileSync(programa, `#!/bin/sh\ntouch '${marca}'\necho trocado\n`);
  chmodSync(programa, 0o755);
  for (const [chave, valor] of [
    ['diff.noprefix', 'true'], ['diff.mnemonicPrefix', 'true'], ['diff.external', programa], ['diff.x.command', programa],
    ['diff.x.textconv', programa], ['diff.renames', 'copies'], ['color.ui', 'always'], ['color.diff', 'always'], ['diff.context', '0'],
    ['core.pager', programa], ['core.fsmonitor', programa],
  ] as const) git(sala, 'config', chave, valor);
  writeFileSync(join(sala, '.git/info/attributes'), '* diff=x\n');
  await gravarAlteracoes(incusDaqui(sala), 'n', destino);
  expect(existsSync(marca)).toBe(false);
  expect(readFileSync(destino, 'utf8')).toBe(limpo);

  git(original, 'apply', '--index', destino);
  expect(git(original, 'write-tree')).toBe(git(sala, 'rev-parse', 'HEAD^{tree}'));
});

describe('os commits da sala', () => {
  let sala: string;
  let destino: string;
  const head = () => git(sala, 'rev-parse', 'HEAD').trim();
  function publicar(conteudo: string) {
    writeFileSync(join(sala, 'a.txt'), conteudo);
    git(sala, 'add', '-A');
    git(sala, 'commit', '-qm', conteudo);
  }
  beforeEach(() => {
    sala = join(pasta, 'sala');
    destino = join(pasta, 'dados', 'commits.bundle');
    git(pasta, 'init', '-q', '-b', 'main', sala);
    publicar('início');
    git(sala, 'update-ref', 'refs/sala/inicio', 'HEAD');
  });

  it('a sala de antes ganha a origem, igual ao início; sem nada publicado, o arquivo fica vazio', async () => {
    expect(await gravarCommits(incusDaqui(sala), 'n', destino)).toBe('nada');
    expect(readFileSync(destino, 'utf8')).toBe('');
    expect(git(sala, 'rev-parse', 'refs/sala/origem').trim()).toBe(head());
  });

  it('traz o que foi publicado desde a origem, que não muda, e volta a vazio quando tudo é desfeito', async () => {
    git(sala, 'update-ref', 'refs/sala/origem', 'HEAD');
    const origem = head();
    publicar('ajuste');
    git(sala, 'update-ref', 'refs/sala/inicio', 'HEAD'); // o início não é a origem quando a receita tem ajuste
    publicar('um');
    expect(await gravarCommits(incusDaqui(sala), 'n', destino)).toBe('commits');
    expect(git(sala, 'bundle', 'list-heads', destino)).toBe(`${head()} HEAD\n`);
    expect(git(sala, 'bundle', 'verify', destino)).toContain(origem); // o que ele pede é o do repositório: o ajuste vai junto
    const patch = join(pasta, 'dados', 'alteracoes.patch');
    await gravarAlteracoes(incusDaqui(sala), 'n', patch);
    expect(readFileSync(patch, 'utf8')).toMatch(/-ajuste[^]*\+um/);
    expect(git(sala, 'rev-parse', 'refs/sala/origem').trim()).toBe(origem);
    git(sala, 'reset', '-q', '--hard', 'refs/sala/inicio'); // até onde o "desfazer" vai: só com o ajuste, não há o que mostrar
    expect(await gravarCommits(incusDaqui(sala), 'n', destino)).toBe('nada');
    expect(readFileSync(destino, 'utf8')).toBe('');
  });

  it('a falha do git na VM não é tomada por "nada", e a cópia anterior continua', async () => {
    publicar('um');
    await gravarCommits(incusDaqui(sala), 'n', destino);
    const antes = readFileSync(destino);
    rmSync(join(sala, '.git/HEAD'));
    await expect(gravarCommits(incusDaqui(sala), 'n', destino)).rejects.toThrow();
    expect(readFileSync(destino)).toEqual(antes);
  });

  it('a busca de que se desistiu, se terminar depois, não troca a cópia que veio em seguida', async () => {
    const desistencia = new AbortController();
    const { promise: livre, resolve: soltar } = Promise.withResolvers<void>();
    const lento = {
      gravarSaida: async (_n: string, _c: string, arquivo: string) => { writeFileSync(arquivo, 'velho'); await livre; },
    } as unknown as ClienteIncus;
    const velha = gravarCommits(lento, 'n', destino, desistencia.signal);
    velha.catch(() => {});
    desistencia.abort();
    publicar('um');
    await gravarCommits(incusDaqui(sala), 'n', destino);
    const nova = readFileSync(destino);
    soltar();
    await expect(velha).rejects.toThrow();
    expect(readFileSync(destino)).toEqual(nova);
  });

  it('o que passa do limite é uma falha definitiva', async () => {
    const cheio = { gravarSaida: async () => { throw new Error('Falha no comando: A saída de "incus" passou de 52428800 bytes'); } };
    const erro = await gravarCommits(cheio as unknown as ClienteIncus, 'n', destino).then(() => expect.unreachable(), (motivo) => motivo);
    expect(erro).toBeInstanceOf(ErroDeEnvio);
    expect(erro).toMatchObject({ definitivo: true, message: expect.stringContaining('grandes demais') });
  });
});
