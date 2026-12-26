import { describe, expect, it } from 'vitest';
import {
  AVISO, avisoDePendencias, botaoDoEnvio, contagem, dizerFrase, escolher, estaMarcado, linhaDosPontos, marcados, novidades, pendentes, separar, situacaoDoPonto,
} from '../../public/pontos-estado.js';
import type { ListaDePontos, PontoNaTela } from '../../src/pontos/pontos.js';

const ponto = (numero: number, campos: Partial<PontoNaTela> = {}): PontoNaTela => (
  { numero, titulo: `Ponto ${numero}`, descricao: 'O que muda.', frase: 'preciso disso', situacao: 'rascunho', ...campos });
const lista = (pontos: PontoNaTela[] = [], ...fora: number[]): ListaDePontos => (
  { revisao: 1, pontos, foraDaLista: fora.map((mudanca) => ({ mudanca, resumo: `Mudança ${mudanca}` })) });
const enviado = (numero: number) => ponto(numero, { situacao: 'enviado', enviadoEm: new Date(2026, 11, 26, 9).toISOString() });

describe('a linha da sala', () => {
  it('aparece com ponto ou mudança fora da lista, e some sem nenhum dos dois', () => {
    expect(linhaDosPontos(undefined)).toBeUndefined();
    expect(linhaDosPontos(lista())).toBeUndefined();
    expect(linhaDosPontos(lista([ponto(1), ponto(2), enviado(3)], 4))).toEqual({ texto: 'Pontos definidos (2)', botao: 'Revisar e enviar' });
    expect(linhaDosPontos(lista([], 4))).toEqual({ texto: 'Mudanças fora da lista (1)', botao: 'Revisar e enviar' });
    expect(linhaDosPontos(lista([enviado(3)]))).toEqual({ texto: 'Pontos definidos (1)', botao: 'Ver pontos' });
  });

  it('para quem só lê, não oferece o envio', () => {
    expect(linhaDosPontos({ ...lista([ponto(1)]), podeMexer: false })).toEqual({ texto: 'Pontos definidos (1)', botao: 'Ver pontos' });
  });
});

describe('o que vai ser enviado', () => {
  it('todos começam marcados, menos os que tiveram tudo desfeito, e só os rascunhos', () => {
    const { pontos } = lista([ponto(1), ponto(2, { desfeito: 'tudo' }), ponto(3, { desfeito: 'parte' }), ponto(4, { situacao: 'na-fila' }), enviado(5)]);
    expect(marcados(pontos, new Map())).toEqual([1, 3]);
  });

  it('a marcação sobrevive a uma atualização da lista, e o ponto novo entra marcado', () => {
    let escolhas = escolher(new Map(), ponto(1), false);
    escolhas = escolher(escolhas, ponto(2, { desfeito: 'tudo' }), true);
    const nova = [ponto(1, { titulo: 'Outro título' }), ponto(2, { desfeito: 'tudo' }), ponto(3)];
    expect(marcados(nova, escolhas)).toEqual([2, 3]);
  });

  it('a escolha não vale mais se as mudanças do ponto foram desfeitas, ou refeitas, depois dela', () => {
    const escolhas = escolher(new Map(), ponto(1), true);
    expect(estaMarcado(ponto(1, { desfeito: 'tudo' }), escolhas)).toBe(false);
    expect(estaMarcado(ponto(1), escolher(new Map(), ponto(1, { desfeito: 'tudo' }), false))).toBe(true);
  });

  it.each([[0, 'Enviar', true], [1, 'Enviar 1 ponto', false], [3, 'Enviar 3 pontos', false]])('com %i, o botão', (quantos, texto, desligado) => {
    expect(botaoDoEnvio(quantos)).toEqual({ texto, desligado });
  });
});

describe('cada ponto', () => {
  it('as situações usam os textos combinados', () => {
    expect(situacaoDoPonto(enviado(1))).toBe('enviado em 26/12');
    expect(situacaoDoPonto(ponto(1, { situacao: 'enviado' }))).toBe('enviado');
    expect(situacaoDoPonto(ponto(1, { situacao: 'na-fila' }))).toBe('na fila para a equipe');
    expect(situacaoDoPonto(ponto(1, { situacao: 'impossivel' }))).toBe('não foi possível enviar; fale com a equipe');
    expect(situacaoDoPonto(ponto(1))).toBe('');
    expect(situacaoDoPonto(ponto(1, { desfeito: 'tudo' }))).toBe('a mudança foi desfeita');
    expect(situacaoDoPonto(ponto(1, { desfeito: 'parte' }))).toBe('parte da mudança foi desfeita');
  });

  it('diz de quem é a frase, e nada se ela não foi guardada', () => {
    expect(dizerFrase(ponto(1), true)).toBe('Você disse: “preciso disso”');
    expect(dizerFrase(ponto(1), false)).toBe('O cliente disse: “preciso disso”');
    expect(dizerFrase(ponto(1, { fraseDe: 'Ana' }), true)).toBe('Ana disse: “preciso disso”');
    expect(dizerFrase(ponto(1, { frase: '', fraseDe: 'Ana' }), true)).toBe('');
  });

  it('os que ainda não foram ficam separados dos enviados; o que está sendo editado não sai do lugar', () => {
    const { pontos } = lista([ponto(1), ponto(2, { situacao: 'na-fila' }), enviado(3)]);
    const numeros = (itens: PontoNaTela[]) => itens.map(({ numero }) => numero);
    const partes = separar(pontos, new Map());
    expect([numeros(partes.rascunhos), numeros(partes.enviados)]).toEqual([[1], [2, 3]]);
    const editando = separar(pontos, new Map([[2, pontos[1]!], [9, ponto(9)]])); // o 9 saiu da lista durante a edição
    expect([numeros(editando.rascunhos), numeros(editando.enviados)]).toEqual([[1, 2, 9], [3]]);
  });
});

it('a contagem dos caracteres só aparece perto do limite', () => {
  expect(contagem('x'.repeat(100), 120)).toBe('');
  expect(contagem('x'.repeat(105), 120)).toBe('Ainda cabem 15 caracteres.');
  expect(contagem('x'.repeat(119), 120)).toBe('Ainda cabe 1 caractere.');
  expect(contagem('x'.repeat(120), 120)).toBe('Chegou ao limite de 120 caracteres.');
  expect(contagem('x'.repeat(4001), 4000)).toBe('Passou 1 caractere do limite de 4.000.');
  expect(contagem('x'.repeat(4012), 4000)).toBe('Passou 12 caracteres do limite de 4.000.');
  expect(contagem('x'.repeat(3599), 4000)).toBe('');
});

it('o aviso é o texto fixo', () => {
  expect(AVISO).toBe('A equipe analisa cada solicitação antes de implementar, para validar a melhor solução. Se tiver uma alternativa, ela entra em contato com você.');
});

it('ao encerrar, diz quantos não foram enviados, contando as mudanças fora da lista', () => {
  expect(pendentes(undefined)).toBe(0);
  expect(pendentes(lista([ponto(1), enviado(2)], 5))).toBe(2);
  expect([avisoDePendencias(0), avisoDePendencias(undefined), avisoDePendencias(1), avisoDePendencias(2)])
    .toEqual(['', '', 'Há 1 ponto não enviado.', 'Há 2 pontos não enviados.']);
});

it('o leitor de tela sabe o que mudou na lista, e nada na primeira vez', () => {
  const antes = lista([ponto(1), ponto(2), ponto(3, { situacao: 'na-fila' }), ponto(4)], 7);
  expect(novidades(undefined, antes)).toBe('');
  expect(novidades(antes, antes)).toBe('');
  const depois = lista([ponto(1, { descricao: 'Outra.' }), ponto(3, { situacao: 'enviado' }), ponto(4, { desfeito: 'tudo' }), ponto(5)], 8);
  expect(novidades(antes, depois)).toBe(
    'Mudou: Ponto 1. Ponto 3: enviado. Ponto 4: a mudança foi desfeita. Novo na lista: Ponto 5. Saiu da lista: Ponto 2. Fora da lista: Mudança 8.');
  expect(novidades(lista([ponto(3, { situacao: 'na-fila' })]), lista([ponto(3)]))).toBe('Voltou à lista: Ponto 3.');
});
