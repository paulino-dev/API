import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { abrirImagem, guardarImagem, type QualImagem } from '../../src/pontos/imagens.js';

const SALA = '1a2b3c4d';
const PNG = Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), Buffer.from('resto')]);
const QUAL: QualImagem = { mudanca: 3, tela: 0, momento: 'antes' };
let dados: string;
let pasta: string;
beforeEach(() => {
  dados = mkdtempSync(join(tmpdir(), 'api-imagens-'));
  pasta = join(dados, 'salas', SALA, 'pontos');
});
afterEach(() => rmSync(dados, { recursive: true, force: true }));

it('guarda um PNG e o devolve igual; a que não foi guardada não existe', async () => {
  expect(await guardarImagem(dados, SALA, QUAL, PNG)).toBe(true);
  expect(readdirSync(pasta)).toEqual(['3-0-antes.png']);
  expect(await abrirImagem(dados, SALA, QUAL)).toEqual(PNG);
  expect(await abrirImagem(dados, SALA, { ...QUAL, momento: 'depois' })).toBeUndefined();
});

it('só entra o que começa com a assinatura PNG e tem até 5 MB', async () => {
  const comTamanho = (bytes: number) => Buffer.concat([PNG, Buffer.alloc(bytes - PNG.length)]);
  for (const imagem of [Buffer.alloc(0), PNG.subarray(0, 7), Buffer.from('<svg onload="x">'), Buffer.concat([Buffer.from(' '), PNG]), comTamanho(5 * 1024 * 1024 + 1)]) {
    expect(await guardarImagem(dados, SALA, QUAL, imagem)).toBe(false);
  }
  expect(await abrirImagem(dados, SALA, QUAL)).toBeUndefined();
  expect(await guardarImagem(dados, SALA, QUAL, comTamanho(5 * 1024 * 1024))).toBe(true);
});

it.each<[string, string, unknown]>([
  ['a sala', '../fora', QUAL], ['a mudança', SALA, { ...QUAL, mudanca: '../../x' }], ['a mudança zero', SALA, { ...QUAL, mudanca: 0 }],
  ['a tela', SALA, { ...QUAL, tela: 3 }], ['a tela negativa', SALA, { ...QUAL, tela: -1 }], ['o momento', SALA, { ...QUAL, momento: '../antes' }],
])('com %s inválida, não monta caminho nenhum', async (_caso, sala, qual) => {
  await expect(guardarImagem(dados, sala, qual as QualImagem, PNG)).rejects.toThrow(/inválid/);
  await expect(abrirImagem(dados, sala, qual as QualImagem)).rejects.toThrow(/inválid/);
  expect(readdirSync(dados)).toEqual([]);
});

it('um link simbólico no destino não é seguido, nem ao guardar nem ao abrir', async () => {
  mkdirSync(pasta, { recursive: true });
  const fora = join(dados, 'fora.png');
  writeFileSync(fora, 'de fora');
  symlinkSync(fora, join(pasta, '3-0-antes.png'));
  expect(await abrirImagem(dados, SALA, QUAL)).toBeUndefined();
  expect(await guardarImagem(dados, SALA, QUAL, PNG)).toBe(true);
  expect(readFileSync(fora, 'utf8')).toBe('de fora');
  expect(await abrirImagem(dados, SALA, QUAL)).toEqual(PNG);
});
