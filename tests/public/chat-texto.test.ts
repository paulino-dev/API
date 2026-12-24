import { describe, expect, it } from 'vitest';
import { interpretar } from '../../public/chat-texto.js';

const comum = (texto: string) => ({ texto, negrito: false });
const negrito = (texto: string) => ({ texto, negrito: true });

describe('interpretar', () => {
  it('parágrafos, com as quebras de linha simples mantidas', () => {
    expect(interpretar('Um\ndois\n\n\nTrês')).toEqual([
      { tipo: 'p', trechos: [comum('Um\ndois')] },
      { tipo: 'p', trechos: [comum('Três')] },
    ]);
  });

  it('negrito', () => {
    expect(interpretar('O botão **Salvar** mudou')).toEqual([
      { tipo: 'p', trechos: [comum('O botão '), negrito('Salvar'), comum(' mudou')] },
    ]);
  });

  it('código em linha vira texto comum, sem formatar o que está dentro', () => {
    expect(interpretar('Campo `nome` e `a**b**`')).toEqual([{ tipo: 'p', trechos: [comum('Campo nome e a**b**')] }]);
  });

  it('lista logo depois de um parágrafo', () => {
    expect(interpretar('Mudei:\n- a **cor**\n* o tamanho')).toEqual([
      { tipo: 'p', trechos: [comum('Mudei:')] },
      { tipo: 'ul', itens: [[comum('a '), negrito('cor')], [comum('o tamanho')]] },
    ]);
  });

  it('lista numerada com linhas em branco e continuação; o início é mantido', () => {
    expect(interpretar('2. dois\n   continua\n\n3. três\n\nfim')).toEqual([
      { tipo: 'ol', inicio: 2, itens: [[comum('dois\ncontinua')], [comum('três')]] },
      { tipo: 'p', trechos: [comum('fim')] },
    ]);
  });

  it('títulos viram parágrafo em negrito, e as cercas de código somem', () => {
    expect(interpretar('## O que **mudou**\n```\nx\n```')).toEqual([
      { tipo: 'p', trechos: [negrito('O que mudou')] },
      { tipo: 'p', trechos: [comum('x')] },
    ]);
  });

  it('links aparecem como texto', () => {
    expect(interpretar('Veja [a tela](https://a.b/c)')).toEqual([{ tipo: 'p', trechos: [comum('Veja a tela (https://a.b/c)')] }]);
  });

  it('HTML e marcas sem par continuam texto', () => {
    expect(interpretar('<img src=x onerror=alert(1)> **aberto 2 * 3')).toEqual([
      { tipo: 'p', trechos: [comum('<img src=x onerror=alert(1)> **aberto 2 * 3')] },
    ]);
  });

  it('texto vazio: nada', () => {
    expect(interpretar(' \n')).toEqual([]);
  });
});
