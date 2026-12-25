import { execFileSync } from 'node:child_process';
import { chmodSync, existsSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { gravarAlteracoes } from '../../src/salas/alteracoes.js';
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
