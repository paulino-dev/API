import { mkdir, rename, rm } from 'node:fs/promises';
import { dirname } from 'node:path';
import { PASTA_DO_PROJETO } from './imagem-base.js';
import type { ClienteIncus } from './incus.js';

const LIMITE_EM_BYTES = 50 * 1024 * 1024; // a sala não pode encher o disco da workstation
const PRAZO_DO_DIFF_MS = 60_000;
// Do início da sala ao que está publicado. Sem os programas externos e as cores que o git da sala poderia pôr.
const DIFF = 'git diff --binary --no-ext-diff --no-textconv --no-color refs/sala/inicio HEAD';

/**
 * Guarda em `destino` o que mudou no código da sala. O conteúdo vem da VM: só é copiado, nunca interpretado. O que já
 * estava em `destino` só é trocado depois de o novo chegar inteiro.
 */
export async function gravarAlteracoes(incus: ClienteIncus, nome: string, destino: string): Promise<void> {
  const temporario = `${destino}.tmp`;
  await mkdir(dirname(destino), { recursive: true, mode: 0o700 });
  await rm(temporario, { force: true }); // o de uma queda; se for um link, só ele sai
  try {
    await incus.gravarSaida(nome, DIFF, temporario, LIMITE_EM_BYTES, {
      comoSala: true, pasta: PASTA_DO_PROJETO, limiteMs: PRAZO_DO_DIFF_MS,
    });
    await rename(temporario, destino); // também troca um link, em vez de segui-lo
  } finally {
    await rm(temporario, { force: true });
  }
}
