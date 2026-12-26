import { describe, expect, it } from 'vitest';
import type { Anotacao } from '../../src/conhecimento/conhecimento.js';
import { motivoDaRecusa } from '../../src/conhecimento/filtro.js';
import type { Projeto } from '../../src/projetos/projetos.js';

const projeto: Projeto = {
  id: 'p1', nome: 'Pomar Azul', repositorio: 'https://github.com/exemplo/quitanda-web.git', branch: 'main', receita: 'receitas/x.json', modelo: 'm',
  tetoPorSalaUsd: 1, ativo: true,
};
const produto = (campos: object = {}) => ({ n: 1, sobre: 'produto', assunto: 'Tela de pedidos', texto: 'Lista os pedidos.', ...campos }) as Anotacao;
const tecnico = (campos: object = {}) => ({
  n: 1, sobre: 'tecnico', tipo: 'problema', tecnologias: [{ nome: '.NET', versao: '10' }], assunto: 'Recarga', funcionou: 'Reiniciar.', ...campos,
}) as Anotacao;
const recusa = (anotacao: unknown, segredos: string[] = []) => motivoDaRecusa(anotacao as Anotacao, { projeto, segredos });

describe('o que passa', () => {
  it.each([
    ['produto', produto()], ['técnica', tecnico({ naoFuncionou: 'Esperar.' })], ['texto em linhas', produto({ texto: 'a\r\n\tb\nção' })],
    ['versão ausente', tecnico({ tecnologias: [{ nome: 'Nginx' }] })], ['no limite', produto({ assunto: 'a'.repeat(120), texto: 'b'.repeat(4000) })],
    ['nome do projeto no produto', produto({ texto: 'O Pomar Azul fica em quitanda-web.' })],
    ['palavras que só contêm parte do nome', tecnico({ funcionou: 'O pomar é azulado.' })],
    ['o que lembra uma chave', tecnico({ funcionou: 'A variável API_KEY recebe a chave pública, e GHA_TOKEN, o AKI.' })],
  ])('%s', (_caso, anotacao) => expect(recusa(anotacao)).toBeUndefined());
});

describe('formato', () => {
  it.each([
    ['nada', undefined], ['texto', 'x'], ['lista', []], ['sem tipo', { n: 1 }], ['outro tipo', produto({ sobre: 'pessoas' })],
    ...[0, -1, 1.5, '1', NaN, 2 ** 31, undefined].map((n) => [`n ${n}`, produto({ n })]),
    ['assunto vazio', produto({ assunto: '  ' })], ['assunto que não é texto', produto({ assunto: { a: 1 } })],
    ['assunto longo', produto({ assunto: 'a'.repeat(121) })], ['assunto em duas linhas', produto({ assunto: 'a\nb' })],
    ['texto longo', produto({ texto: 'a'.repeat(4001) })], ['texto ausente', produto({ texto: undefined })],
    ['caractere nulo', produto({ texto: 'a\0b' })], ['controle do terminal', produto({ texto: '\u001b[31m' })],
    ['caractere invisível', produto({ texto: 'a\u200bb' })], ['texto invertido', produto({ texto: 'a\u202eb' })], ['meio caractere', produto({ texto: 'a\ud800' })],
    ['outro tipo de técnica', tecnico({ tipo: 'receita' })], ['tipo do protótipo', tecnico({ tipo: 'constructor' })],
    ['sem tecnologias', tecnico({ tecnologias: [] })], ['tecnologias em texto', tecnico({ tecnologias: '.NET' })],
    ['tecnologias demais', tecnico({ tecnologias: Array(11).fill({ nome: 'a' }) })], ['tecnologia nula', tecnico({ tecnologias: [null] })],
    ['nome longo', tecnico({ tecnologias: [{ nome: 'a'.repeat(61) }] })], ['versão em número', tecnico({ tecnologias: [{ nome: 'a', versao: 10 }] })],
    ['funcionou longo', tecnico({ funcionou: 'a'.repeat(4001) })], ['não funcionou em lista', tecnico({ naoFuncionou: ['a'] })],
  ] as [string, unknown][])('recusa com motivo: %s', (_caso, anotacao) => expect(recusa(anotacao)).toEqual(expect.stringMatching(/\.$/)));
});

describe('segredos', () => {
  const formatos = [
    'sk-ant-api03-inventada', 'ghp_inventada0123456789', 'gho_inventada0123456789', 'github_pat_11INVENTADA_0123', 'AKIAINVENTADA0123456',
    '-----BEGIN PRIVATE KEY-----', '-----BEGIN RSA PRIVATE KEY-----\nMIIinventada',
  ];
  it.each(formatos)('o formato de chave é recusado em qualquer campo, sem repeti-lo: %s', (chave) => {
    const emLinha = chave.replace('\n', ' ');
    for (const anotacao of [
      produto({ texto: `use ${chave}.` }), produto({ assunto: emLinha }), tecnico({ funcionou: `TOKEN=${chave}` }), tecnico({ naoFuncionou: chave }),
      tecnico({ assunto: emLinha }), tecnico({ tecnologias: [{ nome: emLinha }] }), tecnico({ tecnologias: [{ nome: 'x', versao: emLinha.slice(0, 30) }] }),
    ]) {
      const motivo = recusa(anotacao);
      expect(motivo).toMatch(/chave/);
      expect(motivo).not.toMatch(/inventada|MII/i);
    }
  });

  it('o valor de um segredo é recusado, também quebrado em linhas ou codificado num endereço, sem repeti-lo', () => {
    const segredo = 'Valor/inventado+9';
    for (const texto of [`senha=${segredo};`, 'Valor/inven\n  tado+9', `https://x?s=${encodeURIComponent(segredo)}`]) {
      for (const anotacao of [produto({ texto }), tecnico({ funcionou: texto })]) {
        const motivo = recusa(anotacao, ['', segredo]);
        expect(motivo).toMatch(/segredo/);
        expect(motivo).not.toMatch(/inventado/);
      }
    }
  });

  it('um segredo curto só conta inteiro, e um vazio, nunca', () => {
    expect(recusa(produto({ texto: 'senha abc1.' }), ['abc1'])).toMatch(/segredo/);
    expect(recusa(produto({ texto: 'xabc12' }), ['abc1', '', ' '])).toBeUndefined();
  });
});

describe('nome do projeto, só na técnica', () => {
  it.each(['Pomar Azul', 'POMAR-AZUL', 'pomar_azul', 'PomarAzul.Api', 'pomarazul', 'Pomar  Ázul', 'quitanda-web', 'QuitandaWebContext', 'exemplo/quitanda-web.git'])('%s', (nome) => {
    for (const campos of [{ assunto: nome }, { funcionou: `Abra ${nome} e rode.` }, { naoFuncionou: nome }, { tecnologias: [{ nome }] }]) {
      expect(recusa(tecnico(campos))).toMatch(/projeto/);
    }
  });
});
