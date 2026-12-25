import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Worker } from 'node:worker_threads';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { obterSegredo } from '../../src/seguranca/segredo.js';

let raiz: string;
let dados: string;
let arquivo: string;
beforeEach(() => {
  raiz = mkdtempSync(join(tmpdir(), 'api-segredo-'));
  dados = join(raiz, 'dados');
  arquivo = join(dados, 'segredo-do-agente');
});
afterEach(() => rmSync(raiz, { recursive: true, force: true }));

describe('obterSegredo', () => {
  it('na primeira subida, cria 32 bytes aleatórios num arquivo 600; nas seguintes, reaproveita', () => {
    const segredo = obterSegredo(dados, 'segredo-do-agente');
    expect(segredo).toHaveLength(32);
    expect(statSync(arquivo).mode & 0o777).toBe(0o600);
    expect(obterSegredo(dados, 'segredo-do-agente')).toEqual(segredo);
    expect(readdirSync(dados)).toEqual(['segredo-do-agente']); // nenhum temporário
    expect(obterSegredo(join(raiz, 'outra'), 'segredo-do-agente')).not.toEqual(segredo);
  });

  it('cada nome tem o seu arquivo e o seu valor', () => {
    const chave = obterSegredo(dados, 'chave-mestra');
    expect(chave).not.toEqual(obterSegredo(dados, 'segredo-do-agente'));
    expect(readdirSync(dados).sort()).toEqual(['chave-mestra', 'segredo-do-agente']);
    expect(statSync(join(dados, 'chave-mestra')).mode & 0o777).toBe(0o600);
  });

  it('chave mestra inválida: manda restaurar a cópia, e não apagar', () => {
    mkdirSync(dados);
    writeFileSync(join(dados, 'chave-mestra'), '');
    expect(() => obterSegredo(dados, 'chave-mestra')).toThrow(/Restaure a cópia/);
    expect(() => obterSegredo(dados, 'chave-mestra')).not.toThrow(/Apague-o/);
  });

  it('subidas simultâneas ficam com o mesmo', async () => {
    const modulo = new URL('../../src/seguranca/segredo.ts', import.meta.url).href;
    const codigo = `
      const { parentPort, workerData } = require('node:worker_threads');
      import(workerData.modulo).then(({ obterSegredo }) => {
        Atomics.add(workerData.prontos, 0, 1);
        while (Atomics.load(workerData.prontos, 0) < workerData.total);
        parentPort.postMessage(obterSegredo(workerData.dados, 'segredo-do-agente').toString('hex'));
      });`;
    const total = 4;
    const prontos = new Int32Array(new SharedArrayBuffer(4));
    const segredos = await Promise.all(Array.from({ length: total }, () => new Promise((resolver, rejeitar) => {
      const processo = new Worker(codigo, { eval: true, workerData: { modulo, dados, prontos, total } });
      processo.on('message', resolver);
      processo.on('error', rejeitar);
    })));
    expect(new Set(segredos).size).toBe(1);
    expect(segredos[0]).toBe(obterSegredo(dados, 'segredo-do-agente').toString('hex'));
  });

  it.each([
    ['vazio', ''],
    ['curto', 'abc123'],
    ['com outra coisa', `${'z'.repeat(64)}\n`],
  ])('arquivo %s: recusa, sem mostrar o conteúdo nem sobrescrever', (_caso, conteudo) => {
    mkdirSync(dados);
    writeFileSync(arquivo, conteudo);
    let mensagem = '';
    try {
      obterSegredo(dados, 'segredo-do-agente');
    } catch (erro) {
      mensagem = String(erro);
    }
    expect(mensagem).toContain(arquivo);
    expect(mensagem).toMatch(/vazio ou inválido/);
    if (conteudo) expect(mensagem).not.toContain(conteudo.trim());
    expect(readFileSync(arquivo, 'utf8')).toBe(conteudo);
  });
});
