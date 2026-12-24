import { appendFileSync, chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Historico } from '../../src/chat/historico.js';
import { pedido } from '../apoio/servico-falso.js';

const ID = '1a2b3c4d';
let dados: string;
let arquivo: string;
beforeEach(() => {
  dados = join(mkdtempSync(join(tmpdir(), 'api-historico-')), 'dados');
  arquivo = join(dados, 'salas', ID, 'eventos.jsonl');
});
afterEach(() => {
  vi.restoreAllMocks();
  rmSync(join(dados, '..'), { recursive: true, force: true });
});

const linha = (n: number) => `${JSON.stringify(pedido(n))}\n`;

describe('Historico', () => {
  it('grava uma linha por evento, em pasta 700 e arquivo 600, e reabre de onde parou', async () => {
    const historico = new Historico(dados, ID);
    expect(historico.ultimo).toBe(0);
    await historico.gravar(pedido(1));
    await historico.gravar(pedido(2, 'ação'));
    expect(readFileSync(arquivo, 'utf8')).toBe(linha(1) + `${JSON.stringify(pedido(2, 'ação'))}\n`);
    expect(statSync(arquivo).mode & 0o777).toBe(0o600);
    for (const pasta of [join(dados, 'salas'), join(dados, 'salas', ID)]) {
      expect(statSync(pasta).mode & 0o777).toBe(0o700);
    }
    const reaberto = new Historico(dados, ID);
    expect(reaberto.eventos).toEqual([pedido(1), pedido(2, 'ação')]);
    expect(reaberto.ultimo).toBe(2);
  });

  it('ignora a linha cortada no fim, e a próxima gravação não se junta a ela', async () => {
    await new Historico(dados, ID).gravar(pedido(1));
    appendFileSync(arquivo, linha(2).slice(0, 25));
    const historico = new Historico(dados, ID);
    expect(historico.eventos).toEqual([pedido(1)]);
    await historico.gravar(pedido(2));
    expect(readFileSync(arquivo, 'utf8')).toBe(linha(1) + linha(2));
  });

  it('ignora linhas ilegíveis e números repetidos no meio do arquivo', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    await new Historico(dados, ID).gravar(pedido(1));
    writeFileSync(arquivo, `${linha(1)}{quebrada\nnull\n${linha(1)}${linha(3)}`);
    expect(new Historico(dados, ID).eventos.map((e) => e.n)).toEqual([1, 3]);
  });

  it.each(['', '..', '../../etc', '1A2B3C4D', '1a2b3c4d/x', '1a2b3c4'])('recusa o id %j', (id) => {
    expect(() => new Historico(dados, id)).toThrow('id de sala');
  });

  it('o que não pôde ser gravado fica na memória e vai com o evento seguinte', async () => {
    const registro = vi.spyOn(console, 'error').mockImplementation(() => {});
    const historico = new Historico(dados, ID);
    await historico.gravar(pedido(1));
    chmodSync(arquivo, 0o400);
    await historico.gravar(pedido(2));
    expect(registro).toHaveBeenCalledOnce();
    expect(historico.ultimo).toBe(2);
    expect(readFileSync(arquivo, 'utf8')).toBe(linha(1));
    chmodSync(arquivo, 0o600);
    await historico.gravar(pedido(3));
    expect(readFileSync(arquivo, 'utf8')).toBe(linha(1) + linha(2) + linha(3));
  });

  it('pasta que sumiu e voltou: grava de novo, com o que faltava', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const historico = new Historico(dados, ID);
    rmSync(join(dados, 'salas', ID), { recursive: true });
    await historico.gravar(pedido(1));
    mkdirSync(join(dados, 'salas', ID));
    await historico.gravar(pedido(2));
    expect(readFileSync(arquivo, 'utf8')).toBe(linha(1) + linha(2));
  });

  it('acima do teto não grava mais nada, avisa uma vez, e `ultimo` continua avançando', async () => {
    const registro = vi.spyOn(console, 'error').mockImplementation(() => {});
    const historico = new Historico(dados, ID, linha(1).length * 2);
    await historico.gravar(pedido(1));
    expect(historico.gravar(pedido(2, 'x'.repeat(200)))).toBeUndefined();
    expect(historico.gravar(pedido(3))).toBeUndefined(); // caberia, mas deixaria um buraco
    expect(historico.ultimo).toBe(3);
    expect(readFileSync(arquivo, 'utf8')).toBe(linha(1));
    expect(registro).toHaveBeenCalledOnce();
    expect(new Historico(dados, ID).ultimo).toBe(1);
  });
});
