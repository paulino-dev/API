import { randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { lstat, mkdir, open, readdir, rename, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import type { Momento } from '../../agente/src/imagens.ts';
import { LIMITES_DOS_PONTOS as LIMITES } from '../../agente/src/pontos.ts';
import { eIdDeSala } from '../salas/configuracao-da-sala.js';
import { eNumeroDaSala } from './filtro.js';

/** `tela`: a posição dela na mudança, a partir de 0. */
export interface QualImagem { mudanca: number; tela: number; momento: Momento }

const NOME_DA_IMAGEM = /^(\d+)-\d-(?:antes|depois)\.png$/;
const ASSINATURA_PNG = Buffer.from('89504e470d0a1a0a', 'hex');

/** Devolve se ela foi guardada: só serve um PNG de até 5 MB. Lança se o disco falhar. */
export async function guardarImagem(pastaDeDados: string, salaId: string, qual: QualImagem, imagem: Buffer): Promise<boolean> {
  const destino = caminhoDa(pastaDeDados, salaId, qual);
  if (imagem.length > LIMITES.bytesDaImagem || !imagem.subarray(0, ASSINATURA_PNG.length).equals(ASSINATURA_PNG)) return false;
  await mkdir(dirname(destino), { recursive: true, mode: 0o700 });
  const temporario = `${destino}.${randomUUID()}.tmp`;
  try {
    await writeFile(temporario, imagem, { flag: 'wx', mode: 0o600 });
    await rename(temporario, destino); // também troca um link, em vez de segui-lo
  } finally {
    await rm(temporario, { force: true });
  }
  return true;
}

/** `undefined` se ela não foi guardada. */
export async function abrirImagem(pastaDeDados: string, salaId: string, qual: QualImagem): Promise<Buffer | undefined> {
  const caminho = caminhoDa(pastaDeDados, salaId, qual);
  try {
    const arquivo = await open(caminho, constants.O_RDONLY | constants.O_NOFOLLOW);
    try {
      return await arquivo.readFile();
    } finally {
      await arquivo.close();
    }
  } catch (erro) {
    if (['ENOENT', 'ELOOP'].includes((erro as NodeJS.ErrnoException).code ?? '')) return undefined; // ELOOP: é um link
    throw erro;
  }
}

/** Onde ela está, para quem só aceita um arquivo; `undefined` se não foi guardada. */
export async function arquivoDaImagem(pastaDeDados: string, salaId: string, qual: QualImagem): Promise<string | undefined> {
  const caminho = caminhoDa(pastaDeDados, salaId, qual);
  const achado = await lstat(caminho).catch((erro: NodeJS.ErrnoException) => {
    if (erro.code !== 'ENOENT') throw erro;
  });
  return achado?.isFile() ? caminho : undefined;
}

export async function apagarImagens(pastaDeDados: string, salaId: string, mudanca: number): Promise<void> {
  for (let tela = 0; tela < LIMITES.telas; tela++) {
    for (const momento of ['antes', 'depois'] as const) await rm(caminhoDa(pastaDeDados, salaId, { mudanca, tela, momento }), { force: true });
  }
}

/** Apaga o que não é de uma mudança gravada, como a sobra de uma queda. Devolve de quantas mudanças há imagem na pasta. */
export async function limparPasta(pastaDeDados: string, salaId: string, gravadas: ReadonlySet<number>): Promise<number> {
  const pasta = pastaDaSala(pastaDeDados, salaId);
  const nomes = await readdir(pasta).catch((erro: NodeJS.ErrnoException) => {
    if (erro.code === 'ENOENT') return [];
    throw erro;
  });
  const comImagem = new Set<number>();
  for (const nome of nomes) {
    const mudanca = Number(NOME_DA_IMAGEM.exec(nome)?.[1]);
    if (gravadas.has(mudanca)) comImagem.add(mudanca);
    else await rm(join(pasta, nome), { recursive: true, force: true });
  }
  return comImagem.size;
}

function pastaDaSala(pastaDeDados: string, salaId: string): string {
  if (!eIdDeSala(salaId)) throw new Error('O id de sala é inválido.');
  return join(pastaDeDados, 'salas', salaId, 'pontos');
}

function caminhoDa(pastaDeDados: string, salaId: string, { mudanca, tela, momento }: QualImagem): string {
  const pasta = pastaDaSala(pastaDeDados, salaId);
  const serve = eNumeroDaSala(mudanca) && Number.isInteger(tela) && tela >= 0 && tela < LIMITES.telas && (momento === 'antes' || momento === 'depois');
  if (!serve) throw new Error('A imagem pedida é inválida.');
  return join(pasta, `${mudanca}-${tela}-${momento}.png`);
}
