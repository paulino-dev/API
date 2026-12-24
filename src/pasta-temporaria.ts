import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

/** A pasta só dá acesso ao próprio usuário (700) e é apagada no fim, mesmo na falha. */
export async function comPastaTemporaria<T>(prefixo: string, usar: (pasta: string) => Promise<T>): Promise<T> {
  const pasta = await mkdtemp(join(tmpdir(), prefixo));
  try {
    return await usar(pasta);
  } finally {
    await rm(pasta, { recursive: true, force: true });
  }
}
