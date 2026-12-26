import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { lerPontosDoPedido, LIMITES_DOS_PONTOS, Pontos, type PedidoDaSala } from '../../agente/src/pontos.ts';
import type { PontoParaAgente } from '../../agente/src/protocolo.ts';

const SEGREDO = 'valor-de-teste-inventado';
let pasta: string;
let pedidos: PedidoDaSala[];
let avisos: number;

beforeEach(() => {
  pasta = mkdtempSync(join(tmpdir(), 'api-pontos-'));
  pedidos = [{ texto: 'Preciso de  mais um\ntelefone aqui, por favor.' }];
  avisos = 0;
});
afterEach(() => {
  vi.restoreAllMocks();
  rmSync(pasta, { recursive: true, force: true });
});

const arquivo = () => join(pasta, 'pontos.jsonl');
const linhas = () => readFileSync(arquivo(), 'utf8').split('\n').filter(Boolean).map((linha) => JSON.parse(linha));
/** Cada chamada é o serviço subindo de novo. */
const abrir = () => new Pontos({ pasta, pedidos: () => pedidos, segredos: [SEGREDO], avisar: () => avisos++ });
const publicar = (pontos: Pontos, commit = 'c1') => pontos.publicada({ commit, resumo: 'Segundo telefone', pedido: 'mais um telefone', telas: [] });
const PONTO = { titulo: 'Segundo telefone', descricao: 'O cadastro tem um segundo telefone.', frase: 'mais um telefone', mudancas: [] as number[] };
const conhecido = (numero: number, situacao: PontoParaAgente['situacao'] = 'rascunho', extras: Partial<PontoParaAgente> = {}): PontoParaAgente =>
  ({ ...PONTO, numero, situacao, ...extras });

describe('o arquivo', () => {
  it('os números de operação, de mudança e de ponto continuam depois de reabrir', () => {
    const antes = abrir();
    expect(publicar(antes)).toBe(1);
    expect(antes.registrar({ ...PONTO, mudancas: [1] })).toBe(1);
    antes.remover(1);
    const depois = abrir();
    expect(publicar(depois, 'c2')).toBe(2);
    expect(depois.registrar({ ...PONTO, mudancas: [1, 2] })).toBe(2); // o número de um removido não se repete
    expect(linhas()).toEqual([
      { n: 1, tipo: 'mudanca', numero: 1, commit: 'c1', resumo: 'Segundo telefone', pedido: 'mais um telefone', telas: [] },
      { n: 2, tipo: 'registrar', numero: 1, conteudo: { ...PONTO, frase: 'mais um\ntelefone', mudancas: [1] } },
      { n: 3, tipo: 'remover', numero: 1 },
      { n: 4, tipo: 'mudanca', numero: 2, commit: 'c2', resumo: 'Segundo telefone', pedido: 'mais um telefone', telas: [] },
      { n: 5, tipo: 'registrar', numero: 2, conteudo: { ...PONTO, frase: 'mais um\ntelefone', mudancas: [1, 2] } },
    ]);
    expect(avisos).toBe(5);
    expect(depois.desde(3).map(({ n }) => n)).toEqual([4, 5]);
  });

  it('a linha cortada por uma queda é descartada, e não estraga a seguinte', () => {
    publicar(abrir());
    appendFileSync(arquivo(), '{"n":2,"tipo":"mud');
    expect(publicar(abrir(), 'c2')).toBe(2);
    expect(linhas().map(({ n, commit }) => [n, commit])).toEqual([[1, 'c1'], [2, 'c2']]);
  });

  it('o que não é uma operação é ignorado', () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const boa = { n: 5, tipo: 'mudanca', numero: 4, commit: 'c', resumo: 'r', pedido: 'p', telas: [] };
    writeFileSync(arquivo(), ['lixo', 'null', ...[
      { n: 1, tipo: 'outra' }, { ...boa, n: 2, telas: null }, { n: 3, tipo: 'registrar', numero: 1 }, { n: 4, tipo: 'alterar', numero: 1, conteudo: { mudancas: 'x' } }, boa,
    ].map((o) => JSON.stringify(o)), ''].join('\n'));
    const pontos = abrir();
    expect(pontos.desde(0)).toEqual([boa]);
    expect(publicar(pontos, 'c2')).toBe(5);
  });

  it('sem conseguir ler, não grava nem quebra a lista; quando consegue, a do pedido continua valendo', () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    mkdirSync(arquivo()); // no lugar do arquivo, uma pasta
    const pontos = abrir();
    pontos.receber({ lista: [conhecido(7)], proximo: 8 });
    expect(() => publicar(pontos)).toThrow();
    expect(() => pontos.registrar(PONTO)).toThrow();
    expect(avisos).toBe(0);
    rmSync(arquivo(), { recursive: true });
    writeFileSync(arquivo(), '{"n":3,"tipo":"remover","numero":7}\n');
    expect(pontos.lista.map(({ numero }) => numero)).toEqual([7]);
    expect(pontos.registrar(PONTO)).toBe(8);
  });
});

describe('a frase', () => {
  it('que não está em nenhum pedido é recusada', () => {
    const pontos = abrir();
    for (const frase of ['quero dois telefones', '   ']) expect(() => pontos.registrar({ ...PONTO, frase })).toThrow(/frase/i);
    expect(() => pontos.registrar({ ...PONTO, frase: 'dois telefones' })).toThrow('A frase precisa ser um trecho do que o cliente escreveu.');
    pontos.registrar(PONTO);
    expect(() => pontos.alterar(1, { frase: 'dois telefones' })).toThrow('A frase precisa ser um trecho do que o cliente escreveu.');
    expect(pontos.lista).toHaveLength(1);
  });

  it('que só difere em espaços e maiúsculas é guardada como o cliente a escreveu', () => {
    pedidos.push({ texto: 'ÀS vezes o CAFÉ   İstanbul\n\nesfria' });
    const pontos = abrir();
    pontos.registrar({ ...PONTO, frase: ' às VEZES o café i̇stanbul esfria ' });
    pontos.registrar({ ...PONTO, frase: 'preciso DE mais um' });
    expect(pontos.lista.map(({ frase }) => frase)).toEqual(['ÀS vezes o CAFÉ   İstanbul\n\nesfria', 'Preciso de  mais um']);
  });

  it('de um pedido escrito por outra pessoa leva o nome dela, e perde o nome ao mudar para uma de quem abriu a sala', () => {
    pedidos.push({ texto: 'O botão podia ser verde', autor: 'Bia da equipe' });
    const pontos = abrir();
    pontos.registrar({ ...PONTO, frase: 'botão podia ser verde' });
    expect(pontos.lista[0]).toMatchObject({ fraseDe: 'Bia da equipe' });
    pontos.alterar(1, { frase: 'mais um telefone' });
    expect(pontos.lista[0]).not.toHaveProperty('fraseDe');
    expect(linhas()[1].conteudo).toEqual({ frase: 'mais um\ntelefone', fraseDe: '' });
  });
});

it('a frase que também está num pedido de outra pessoa é de quem abriu a sala, seja qual for a ordem', () => {
  const daEquipe = { texto: 'MAIS UM telefone, certo?', autor: 'Bia' };
  for (const ordem of [[...pedidos, daEquipe], [daEquipe, ...pedidos]]) {
    pedidos = ordem;
    const pontos = abrir();
    pontos.registrar(PONTO);
    expect(pontos.lista.at(-1)).toMatchObject({ frase: 'mais um\ntelefone' });
    expect(pontos.lista.at(-1)).not.toHaveProperty('fraseDe');
  }
});

describe('o que é recusado', () => {
  it('ligar mudança que não existe ou que foi desfeita', () => {
    const pontos = abrir();
    publicar(pontos);
    publicar(pontos, 'c2');
    pontos.desfeita('c2');
    expect(() => pontos.registrar({ ...PONTO, mudancas: [3] })).toThrow(/mudança 3 não existe/);
    expect(() => pontos.registrar({ ...PONTO, mudancas: [1, 2] })).toThrow(/mudança 2 foi desfeita/);
    pontos.registrar({ ...PONTO, mudancas: [1, 1] });
    expect(pontos.lista[0]!.mudancas).toEqual([1]);
    expect(() => pontos.alterar(1, { mudancas: [2] })).toThrow(/desfeita/);
  });

  it.each([['na-fila', /fila/], ['enviado', /enviado/], ['impossivel', /equipe/]] as const)('alterar ou remover ponto em %s', (situacao, motivo) => {
    const pontos = abrir();
    pontos.receber({ lista: [conhecido(1, situacao)], proximo: 2 });
    expect(() => pontos.alterar(1, { titulo: 'Outro' })).toThrow(motivo);
    expect(() => pontos.remover(1)).toThrow(motivo);
    expect(() => pontos.remover(9)).toThrow(/ponto 9/);
    expect(pontos.desde(0)).toEqual([]);
  });

  it('passar de 50 pontos; remover um abre lugar', () => {
    const pontos = abrir();
    pontos.receber({ lista: Array.from({ length: 50 }, (_, i) => conhecido(i + 1)), proximo: 51 });
    expect(() => pontos.registrar(PONTO)).toThrow(/50/);
    pontos.remover(3);
    expect(pontos.registrar(PONTO)).toBe(51);
  });

  it('rever um ponto que não foi enviado nem está na fila', () => {
    const pontos = abrir();
    pontos.receber({ lista: [conhecido(1), conhecido(2, 'na-fila'), conhecido(3, 'enviado'), conhecido(4, 'impossivel')], proximo: 5 });
    for (const reve of [1, 4, 9]) expect(() => pontos.registrar({ ...PONTO, reve })).toThrow(/rev/);
    expect(pontos.registrar({ ...PONTO, reve: 2 })).toBe(5);
    expect(pontos.registrar({ ...PONTO, reve: 3 })).toBe(6);
    expect(pontos.lista.at(-1)).toMatchObject({ reve: 3 });
  });

  it.each(['titulo', 'descricao', 'tela', 'simulado'] as const)('segredo de teste em %s, sem repetir o valor', (campo) => {
    const pontos = abrir();
    let erro: Error | undefined;
    try { pontos.registrar({ ...PONTO, [campo]: `/x ${SEGREDO}` }); } catch (e) { erro = e as Error; }
    expect(erro?.message).toMatch(/segredo/);
    expect(erro?.message).not.toContain(SEGREDO);
    pontos.registrar(PONTO);
    expect(() => pontos.alterar(1, { [campo]: `/x ${SEGREDO}` })).toThrow(/segredo/);
  });

  it.each([
    [{ titulo: ' ' }, /título/], [{ titulo: 'a'.repeat(121) }, /120/], [{ descricao: '' }, /descrição/], [{ descricao: 'a'.repeat(4001) }, /4000/],
    [{ tela: 'clientes' }, /começ/], [{ tela: '//fora.com' }, /começ/], [{ tela: '/\\fora.com' }, /começ/], [{ tela: '/a b' }, /espaços/], [{ tela: `/${'a'.repeat(LIMITES_DOS_PONTOS.tela)}` }, /tela/], [{ simulado: 'a'.repeat(LIMITES_DOS_PONTOS.simulado + 1) }, /simulad/],
  ])('texto vazio, longo ou sem forma: %j', (campos, motivo) => {
    const pontos = abrir();
    expect(() => pontos.registrar({ ...PONTO, ...campos })).toThrow(motivo);
    pontos.registrar(PONTO);
    expect(() => pontos.alterar(1, campos)).toThrow(motivo);
  });

  it('frase com mais de 1.000 caracteres, mesmo estando no pedido', () => {
    pedidos = [{ texto: 'a'.repeat(1001) }];
    expect(() => abrir().registrar({ ...PONTO, frase: 'a'.repeat(1001) })).toThrow(/1000/);
  });

  it('alterar sem dizer o quê', () => {
    const pontos = abrir();
    pontos.registrar(PONTO);
    expect(() => pontos.alterar(1, {})).toThrow(/o que/);
  });
});

describe('a lista', () => {
  it('a que veio com o pedido substitui a conhecida, e as operações seguintes partem dela', () => {
    const pontos = abrir();
    pontos.registrar(PONTO);
    pontos.registrar(PONTO);
    pontos.receber({ lista: [conhecido(2, 'rascunho', { titulo: 'Editado na tela' }), conhecido(6, 'enviado')], proximo: 7 });
    expect(pontos.lista.map(({ numero, titulo }) => [numero, titulo])).toEqual([[2, 'Editado na tela'], [6, 'Segundo telefone']]);
    pontos.alterar(2, { descricao: 'Outra.' });
    expect(pontos.registrar(PONTO)).toBe(7);
    expect(pontos.lista.map(({ numero, titulo, descricao }) => [numero, titulo, descricao])).toEqual([
      [2, 'Editado na tela', 'Outra.'], [6, PONTO.titulo, PONTO.descricao], [7, PONTO.titulo, PONTO.descricao]]);
  });

  it('um `proximo` atrasado não faz repetir número', () => {
    const pontos = abrir();
    pontos.registrar(PONTO);
    pontos.receber({ lista: [], proximo: 1 });
    expect(pontos.registrar(PONTO)).toBe(2);
  });

  it('em `alterar`, só o que veio muda, e um texto opcional vazio apaga', () => {
    const pontos = abrir();
    pontos.registrar({ ...PONTO, tela: '/clientes', simulado: 'O envio do SMS' });
    pontos.alterar(1, { titulo: ' Dois\ntelefones ', simulado: '' });
    expect(linhas()[1]).toEqual({ n: 2, tipo: 'alterar', numero: 1, conteudo: { titulo: 'Dois telefones', simulado: '' } });
    expect(pontos.lista).toEqual([{ ...PONTO, frase: 'mais um\ntelefone', titulo: 'Dois telefones', tela: '/clientes', numero: 1, situacao: 'rascunho' }]);
  });

  it('ao registrar, o opcional vazio é como se não viesse', () => {
    const pontos = abrir();
    pontos.registrar({ ...PONTO, tela: '', simulado: ' ' });
    expect(Object.keys(linhas()[0].conteudo).sort()).toEqual(['descricao', 'frase', 'mudancas', 'titulo']);
  });

  it('desfazer diz os pontos afetados e as mudanças que sobraram em cada um', () => {
    const pontos = abrir();
    for (const commit of ['c1', 'c2']) publicar(pontos, commit);
    pontos.registrar({ ...PONTO, mudancas: [1, 2] });
    pontos.registrar({ ...PONTO, mudancas: [2] });
    pontos.registrar({ ...PONTO, mudancas: [1] });
    expect(pontos.desfeita('c2').map(({ ponto, restam }) => [ponto.numero, restam])).toEqual([[1, [1]], [2, []]]);
    expect(pontos.desfeita('desconhecido')).toEqual([]);
    expect(pontos.mudancas.map(({ numero, desfeita }) => [numero, desfeita])).toEqual([[1, false], [2, true]]);
  });
});

it('fora da lista ficam as mudanças que valem e não estão em ponto, nem num que foi removido', () => {
  const pontos = abrir();
  for (const commit of ['c1', 'c2', 'c3', 'c4', 'c5']) publicar(pontos, commit);
  pontos.registrar({ ...PONTO, mudancas: [1] });
  pontos.registrar({ ...PONTO, mudancas: [2] });
  pontos.remover(1);
  pontos.receber({ lista: [conhecido(9, 'enviado', { mudancas: [3] })], proximo: 10 }); // o 2 foi removido na tela
  pontos.desfeita('c4');
  expect(pontos.foraDaLista.map(({ numero }) => numero)).toEqual([5]);
});

it('a mudança guarda o pedido e o resumo cortados, sem partir um caractere nem levar segredo', () => {
  const pontos = abrir();
  pontos.publicada({ commit: 'c', resumo: `Usa ${SEGREDO}\ne mais`, pedido: `${'a'.repeat(999)}😀`, pedidoDe: 'Bia', telas: [] });
  expect(linhas()[0]).toMatchObject({ resumo: 'Usa [removido] e mais', pedido: 'a'.repeat(999), pedidoDe: 'Bia' });
});

it('confere a forma da lista que vem com o pedido', () => {
  const valida = { lista: [conhecido(1, 'enviado', { tela: '/x', reve: 2 })], proximo: 2 };
  expect(lerPontosDoPedido(valida)).toEqual(valida);
  for (const invalida of [
    null, [], {}, { lista: [] }, { lista: {}, proximo: 1 }, { lista: [], proximo: 0 }, { lista: [null], proximo: 1 },
    { lista: [{ ...conhecido(1), situacao: 'outra' }], proximo: 2 }, { lista: [{ ...conhecido(1), mudancas: ['1'] }], proximo: 2 },
    { lista: [{ ...conhecido(1), titulo: 1 }], proximo: 2 }, { lista: [{ ...conhecido(0) }], proximo: 2 },
  ]) expect(lerPontosDoPedido(invalida)).toBeUndefined();
});
