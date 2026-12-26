import { describe, expect, it } from 'vitest';
import { LIMITES_DOS_PONTOS } from '../../agente/src/pontos.ts';
import {
  aConferir, AVISO, avisoDePendencias, botaoDoEnvio, contagem, dizerFrase, escolher, estaMarcado, LIMITES, linhaDosPontos, marcados, novidades, pendentes, separar, situacaoDoPonto,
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
    expect(situacaoDoPonto(ponto(1, { desfeito: 'parte' }))).toBe('parte da mudança foi desfeita: confira o texto');
  });

  it('diz de quem é a frase, e nada se ela não foi guardada', () => {
    expect(dizerFrase(ponto(1), true)).toBe('Você disse: “preciso disso”');
    expect(dizerFrase(ponto(1), false)).toBe('O cliente disse: “preciso disso”');
    expect(dizerFrase(ponto(1, { fraseDe: 'Ana' }), true)).toBe('Ana disse: “preciso disso”');
    expect(dizerFrase(ponto(1, { frase: '', fraseDe: 'Ana' }), true)).toBe('');
  });

  it('os que ainda não foram, os encaminhados e os que falharam ficam separados; o que está sendo editado não sai do lugar', () => {
    const { pontos } = lista([ponto(1), ponto(2, { situacao: 'na-fila' }), enviado(3), ponto(4, { situacao: 'impossivel' })]);
    const numeros = (itens: PontoNaTela[]) => itens.map(({ numero }) => numero);
    const partes = separar(pontos, new Map());
    expect([numeros(partes.rascunhos), numeros(partes.encaminhados), numeros(partes.falhos)]).toEqual([[1], [2, 3], [4]]);
    const editando = separar(pontos, new Map([[2, pontos[1]!], [9, ponto(9)]])); // o 9 saiu da lista durante a edição
    expect([numeros(editando.rascunhos), numeros(editando.encaminhados)]).toEqual([[1, 2, 9], [3]]);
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

it('os limites são os da plataforma', () => {
  expect(LIMITES).toEqual({ titulo: LIMITES_DOS_PONTOS.titulo, descricao: LIMITES_DOS_PONTOS.descricao });
});

it('ao encerrar, conta os pontos não enviados e as mudanças fora da lista, cada um com o seu número', () => {
  expect(pendentes(undefined)).toEqual({ pontos: 0, mudancas: 0 });
  expect(pendentes(lista([ponto(1), enviado(2)], 5, 6))).toEqual({ pontos: 1, mudancas: 2 });
  const aviso = (pontos?: number, mudancas?: number) => avisoDePendencias({ pontos, mudancas });
  expect([aviso(), aviso(0, 0), aviso(3, 2), aviso(1, 1), aviso(3), aviso(1), aviso(0, 2), aviso(undefined, 1)]).toEqual([
    '', '', 'Há 3 pontos não enviados e 2 mudanças fora da lista.', 'Há 1 ponto não enviado e 1 mudança fora da lista.',
    'Há 3 pontos não enviados.', 'Há 1 ponto não enviado.', 'Há 2 mudanças fora da lista.', 'Há 1 mudança fora da lista.',
  ]);
});

describe('o que mudou sem a pessoa', () => {
  const antes = lista([ponto(1), ponto(2), ponto(3, { situacao: 'na-fila' })], 7);
  const marcas = (depois: ListaDePontos, minha?: { acao: string; dados: object }) => {
    const mudou = aConferir(antes, depois, minha);
    return mudou && [...mudou];
  };

  it('os pontos novos, alterados e devolvidos à lista são marcados; o que saiu e o que ficou fora também contam', () => {
    expect(marcas(antes)).toBeUndefined();
    expect(marcas(lista([ponto(1, { descricao: 'Outra.' }), ponto(2), ponto(3), ponto(4)], 7))).toEqual([[1, 'mudou'], [3, 'novo'], [4, 'novo']]);
    for (const campos of [{ frase: 'x' }, { desfeito: 'parte' as const }, { depois: { mudanca: 1, tela: 0 } }]) {
      expect(marcas(lista([ponto(1, campos), ponto(2), antes.pontos[2]!], 7))).toEqual([[1, 'mudou']]);
    }
    expect(marcas(lista([ponto(1), antes.pontos[2]!], 7))).toEqual([]);
    expect(marcas(lista(antes.pontos, 7, 8))).toEqual([]);
    expect(marcas(lista(antes.pontos))).toEqual([]);
  });

  it('a situação de um ponto já encaminhado não conta', () => {
    expect(marcas(lista([ponto(1), ponto(2), enviado(3)], 7))).toBeUndefined();
    expect(marcas(lista([ponto(1), ponto(2), ponto(3, { situacao: 'impossivel' })], 7))).toBeUndefined();
  });

  it('o que a própria pessoa fez não conta, e o que veio junto, sim', () => {
    const [um, dois, tres] = antes.pontos as [PontoNaTela, PontoNaTela, PontoNaTela];
    const casos: [string, object, ListaDePontos][] = [
      ['editar', { numero: 1 }, lista([ponto(1, { titulo: 'Meu' }), dois, tres], 7)],
      ['remover', { numero: 1 }, lista([dois, tres], 7)],
      ['enviar', { numeros: [1, 2] }, lista([ponto(1, { situacao: 'na-fila' }), enviado(2), tres], 7)],
      ['cancelar', { numero: 3 }, lista([um, dois, ponto(3)], 7)],
      ['incluir', { mudanca: 7 }, lista([um, dois, tres, ponto(4)])],
    ];
    for (const [acao, dados, depois] of casos) {
      expect(marcas(depois, { acao, dados }), acao).toBeUndefined();
      const comOutro = { ...depois, pontos: [...depois.pontos, ponto(9)] };
      expect(marcas(comOutro, { acao, dados }), acao).toEqual([[9, 'novo']]);
    }
  });
});

it('o leitor de tela sabe o que mudou na lista, e nada na primeira vez', () => {
  const antes = lista([ponto(1), ponto(2), ponto(3, { situacao: 'na-fila' }), ponto(4)], 7);
  expect(novidades(undefined, antes)).toBe('');
  expect(novidades(antes, antes)).toBe('');
  const depois = lista([ponto(1, { descricao: 'Outra.' }), ponto(3, { situacao: 'enviado' }), ponto(4, { desfeito: 'tudo' }), ponto(5)], 8);
  expect(novidades(antes, depois)).toBe(
    'Mudou: Ponto 1. Ponto 3: enviado. Ponto 4: a mudança foi desfeita. Novo na lista: Ponto 5. Saiu da lista: Ponto 2. Fora da lista: Mudança 8.');
  expect(novidades(lista([ponto(3, { situacao: 'na-fila' })]), lista([ponto(3)]))).toBe('Voltou à lista: Ponto 3.');
  expect(novidades(lista([], 7), lista())).toBe('Saiu das mudanças fora da lista: Mudança 7.');
  expect(novidades(lista([], 7), lista([ponto(1)]))).toBe('Novo na lista: Ponto 1.'); // a mudança entrou nele
});
