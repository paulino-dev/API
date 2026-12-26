import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { definirFerramentasDosPontos, descreverAfetados } from '../../agente/src/ferramentas-dos-pontos.ts';
import { Pontos } from '../../agente/src/pontos.ts';
import type { PontoParaAgente } from '../../agente/src/protocolo.ts';

let pasta: string;
let pontos: Pontos;
beforeEach(() => {
  pasta = mkdtempSync(join(tmpdir(), 'api-ferramentas-dos-pontos-'));
  pontos = new Pontos({ pasta, pedidos: () => [{ texto: 'mais um telefone' }], segredos: [], avisar: () => {} });
});
afterEach(() => rmSync(pasta, { recursive: true, force: true }));

async function usar(nome: string, entrada: object = {}) {
  const resultado = await definirFerramentasDosPontos(pontos).find((f) => f.name === nome)!.handler(entrada as never, undefined);
  return { texto: resultado.content.map((c) => ('text' in c ? c.text : '')).join('\n'), erro: resultado.isError ?? false };
}
const publicar = (commit: string, resumo = 'Segundo telefone') => pontos.publicada({ commit, resumo, pedido: 'p', telas: [] });
const PONTO = { titulo: 'Segundo telefone', descricao: 'Tem dois.', frase: 'mais um telefone', mudancas: [] as number[] };
const conhecido = (numero: number, situacao: PontoParaAgente['situacao'], extras: Partial<PontoParaAgente> = {}): PontoParaAgente =>
  ({ ...PONTO, numero, situacao, ...extras });

describe('ferramentas dos pontos', () => {
  it('são quatro, e nenhuma envia', () => {
    expect(definirFerramentasDosPontos(pontos).map((f) => f.name)).toEqual(['registrar_ponto', 'alterar_ponto', 'remover_ponto', 'ver_pontos']);
  });

  it('registrar devolve o número e lembra que a resposta final vem depois', async () => {
    publicar('c1');
    const { texto, erro } = await usar('registrar_ponto', { ...PONTO, mudancas: [1], tela: '/clientes', simulado: 'O SMS' });
    expect(erro).toBe(false);
    expect(texto).toMatch(/ponto 1[^]*resposta final/i);
    expect(pontos.lista).toEqual([{ ...PONTO, mudancas: [1], tela: '/clientes', simulado: 'O SMS', numero: 1, situacao: 'rascunho' }]);
  });

  it('sem mudanças ligadas, vira um ponto só com texto', async () => {
    const { mudancas: _mudancas, ...semMudancas } = PONTO;
    expect((await usar('registrar_ponto', semMudancas)).erro).toBe(false);
    expect(pontos.lista[0]!.mudancas).toEqual([]);
  });

  it('alterar e remover valem para o ponto de número dado', async () => {
    await usar('registrar_ponto', PONTO);
    expect((await usar('alterar_ponto', { numero: 1, titulo: 'Dois telefones' })).erro).toBe(false);
    expect(pontos.lista[0]).toMatchObject({ titulo: 'Dois telefones', descricao: 'Tem dois.' });
    expect((await usar('remover_ponto', { numero: 1 })).erro).toBe(false);
    expect(pontos.lista).toEqual([]);
  });

  it.each([
    ['registrar_ponto', { ...PONTO, frase: 'inventada' }, 'A frase precisa ser um trecho do que o cliente escreveu.'],
    ['alterar_ponto', { numero: 4, titulo: 'x' }, 'ponto 4'], ['remover_ponto', { numero: 4 }, 'ponto 4'],
  ])('%s recusado volta como erro, com o motivo', async (nome, entrada, motivo) => {
    const { texto, erro } = await usar(nome, entrada);
    expect(erro).toBe(true);
    expect(texto).toContain(motivo);
  });

  it('ver_pontos mostra a situação de cada um, o que foi desfeito e as mudanças fora da lista', async () => {
    for (const commit of ['c1', 'c2', 'c3']) publicar(commit, `Resumo ${commit}`);
    pontos.receber({ lista: [conhecido(1, 'enviado'), conhecido(2, 'rascunho', { mudancas: [1, 2] })], proximo: 3 });
    pontos.desfeita('c2');
    const { texto } = await usar('ver_pontos');
    const [um, dois] = texto.split('\n').filter((linha) => linha.startsWith('{')).map((linha) => JSON.parse(linha));
    expect(um).toMatchObject({ numero: 1, situacao: 'enviado', titulo: PONTO.titulo });
    expect(dois).toMatchObject({ numero: 2, situacao: 'rascunho', mudancas: [1, 2], desfeitas: [2] });
    expect(texto).toMatch(/3 \(Resumo c3\)/);
    expect(texto).not.toMatch(/Resumo c[12]/);
  });

  it('ver_pontos sem nada diz isso, e com muito texto tem tamanho limitado, mas mostra um por inteiro', async () => {
    expect((await usar('ver_pontos')).texto).toMatch(/não há pontos/i);
    pontos.receber({ lista: Array.from({ length: 50 }, (_, i) => conhecido(i + 1, 'rascunho', { descricao: `${i + 1}`.repeat(2000) })), proximo: 51 });
    const { texto } = await usar('ver_pontos');
    expect(texto.length).toBeLessThan(40_000);
    expect(texto).toContain('"numero":50');
    expect((await usar('ver_pontos', { numero: 50 })).texto).toContain('50'.repeat(2000));
    expect((await usar('ver_pontos', { numero: 99 })).erro).toBe(true);
  });
});

it('depois de desfazer, diz o que fazer com cada ponto afetado', () => {
  for (const commit of ['c1', 'c2']) publicar(commit);
  pontos.receber({
    lista: [
      conhecido(1, 'rascunho', { mudancas: [1, 2] }), conhecido(2, 'rascunho', { mudancas: [2] }), conhecido(3, 'na-fila', { mudancas: [1, 2] }),
      conhecido(4, 'na-fila', { mudancas: [2] }), conhecido(5, 'enviado', { mudancas: [2] }), conhecido(6, 'rascunho', { mudancas: [1] }),
    ], proximo: 7,
  });
  const linhas = descreverAfetados(pontos.desfeita('c2')).split('\n').filter((linha) => linha.startsWith('- '));
  expect(linhas).toHaveLength(5);
  expect(linhas[0]).toMatch(/ponto 1 .*ainda tem a mudança 1.*alterar_ponto/i);
  expect(linhas[1]).toMatch(/ponto 2 .*sem nenhuma mudança.*pergunte ao cliente/i);
  expect(linhas[2]).toMatch(/ponto 3 .*ainda tem a mudança 1.*fila/i);
  expect(linhas[3]).toMatch(/ponto 4 .*sem nenhuma mudança.*fila.*pergunte ao cliente/i);
  expect(linhas[4]).toMatch(/ponto 5 .*sem nenhuma mudança.*já foi enviado/i);
  expect(descreverAfetados([])).toBe('');
});
