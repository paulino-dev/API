import { randomUUID } from 'node:crypto';
import { mkdir, readdir, rename, rm, stat } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { BUNDLE } from '../github/branch-da-sala.js';
import { grandeDemais } from '../github/erro-de-envio.js';
import { PASTA_DO_PROJETO } from './imagem-base.js';
import type { ClienteIncus } from './incus.js';

const LIMITE_EM_BYTES = 50 * 1024 * 1024; // a sala não pode encher o disco da workstation
const PRAZO_DO_GIT_MS = 60_000;
// Do início da sala ao que está publicado. O `diff-tree`, ao contrário do `diff`, não segue as preferências que o git da
// sala tiver, como `diff.noprefix`, com a qual o patch não se aplicaria. As opções são contra os programas que ele chamaria.
export const DIFF = 'git -c core.fsmonitor=false diff-tree -p --binary --no-ext-diff --no-textconv refs/sala/inicio HEAD';
// O git se recusa a fazer um bundle vazio: sem nada publicado, nada sai. O ajuste da receita, que fica entre a origem e o
// início, vai junto com o que foi publicado, mas sozinho não conta. As salas de antes da origem abriram sem ele, e nelas os
// dois são o mesmo commit.
const COMMITS = [
  'set -e',
  'git rev-parse -q --verify refs/sala/origem >/dev/null || git update-ref refs/sala/origem refs/sala/inicio',
  'novo=$(git rev-list -n 1 refs/sala/inicio..HEAD)',
  `if [ -n "$novo" ]; then ${BUNDLE}; fi`,
].join('\n');

/** Guarda em `destino` o que mudou no código da sala. Devolve se algo mudou. */
export async function gravarAlteracoes(incus: ClienteIncus, nome: string, destino: string): Promise<boolean> {
  return (await gravar(incus, nome, DIFF, destino)) > 0;
}

/** Guarda em `destino` um bundle com os commits da sala, ou um arquivo vazio se não houver nenhum. */
export async function gravarCommits(
  incus: ClienteIncus, nome: string, destino: string, desistir?: AbortSignal,
): Promise<'commits' | 'nada'> {
  try {
    return (await gravar(incus, nome, COMMITS, destino, desistir)) > 0 ? 'commits' : 'nada';
  } catch (erro) {
    if (/passou de \d+ bytes/.test((erro as Error).message)) throw grandeDemais((erro as Error).message);
    throw erro;
  }
}

/**
 * O conteúdo vem da VM: só é copiado, nunca interpretado. O que já estava em `destino` só é trocado depois de o novo
 * chegar inteiro, e não por um pedido de que se desistiu. Devolve o tamanho.
 */
async function gravar(incus: ClienteIncus, nome: string, comando: string, destino: string, desistir?: AbortSignal): Promise<number> {
  const [pasta, arquivo] = [dirname(destino), basename(destino)];
  // Só deste pedido: o anterior, de que se desistiu, ainda pode estar terminando.
  const temporario = `${destino}.${randomUUID()}.tmp`;
  await mkdir(pasta, { recursive: true, mode: 0o700 });
  // Os de uma queda. Se um deles for um link, só o link sai.
  const antigos = (await readdir(pasta)).filter((nome) => nome.startsWith(`${arquivo}.`) && nome.endsWith('.tmp'));
  for (const antigo of antigos) await rm(join(pasta, antigo), { force: true });
  try {
    await incus.gravarSaida(nome, comando, temporario, LIMITE_EM_BYTES, {
      comoSala: true, pasta: PASTA_DO_PROJETO, limiteMs: PRAZO_DO_GIT_MS,
    });
    const { size } = await stat(temporario);
    desistir?.throwIfAborted();
    await rename(temporario, destino); // também troca um link, em vez de segui-lo
    return size;
  } finally {
    await rm(temporario, { force: true });
  }
}
