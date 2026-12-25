import { describe, expect, it } from 'vitest';
import { custoUsd, maiorCustoUsd, modeloTemPreco, type Uso } from '../../src/portao/precos.js';

const nada: Uso = { entrada: 0, saida: 0, leituraDeCache: 0, escrita5m: 0, escrita1h: 0 };
const MILHAO = 1_000_000;

describe('custoUsd', () => {
  it('cobra o pedido medido na prova', () => {
    const uso = { entrada: 4, saida: 82, leituraDeCache: 2313, escrita5m: 2429, escrita1h: 0 };
    expect(custoUsd('claude-opus-5-6', uso)).toBeCloseTo(0.0142636, 10);
  });

  it.each([
    ['entrada', 4], ['saida', 20], ['leituraDeCache', 0.2], ['escrita5m', 5], ['escrita1h', 8],
  ])('opus: um milhão de tokens de %s custa US$ %d', (campo, preco) => {
    expect(custoUsd('claude-opus-5-6', { ...nada, [campo]: MILHAO })).toBeCloseTo(preco, 10);
  });

  // A saída não conta para a faixa: por isso o milhão dela fica na de baixo.
  it.each([
    ['entrada', 0.1, 0.5], ['leituraDeCache', 0.01, 0.05], ['escrita5m', 0.125, 0.625], ['escrita1h', 0.2, 1],
  ])('haiku: %s muda de preço, para o pedido inteiro, acima de 100.000 tokens', (campo, ate, acima) => {
    const custo = (tokens: number) => custoUsd('claude-haiku-5-5', { ...nada, [campo]: tokens, saida: MILHAO });
    expect(custo(100_000)).toBeCloseTo(0.5 + ate * 0.1, 10);
    expect(custo(100_001)).toBeCloseTo(2.5 + acima * 0.100001, 10);
  });

  it('haiku: a faixa soma a entrada, a leitura de cache e as duas escritas', () => {
    const uso = { entrada: 25_000, leituraDeCache: 25_000, escrita5m: 25_000, escrita1h: 25_000, saida: 0 };
    expect(custoUsd('claude-haiku-5-5', uso)).toBeCloseTo(0.010875, 10);
    expect(custoUsd('claude-haiku-5-5', { ...uso, leituraDeCache: 25_001 })).toBeCloseTo(0.05437505, 10);
  });

  it.each(['claude-x', '', 'constructor'])('não conhece o modelo "%s"', (modelo) => {
    expect(modeloTemPreco(modelo)).toBe(false);
    expect(() => custoUsd(modelo, nada)).toThrow(`"${modelo}"`);
  });

  it.each<[string, unknown]>([
    ['ausente', undefined], ['nulo', null], ['negativo', -1], ['NaN', NaN], ['infinito', Infinity], ['texto', '4'],
  ])('recusa um campo %s, em vez de devolver um custo errado', (_caso, valor) => {
    for (const campo of Object.keys(nada)) {
      const uso = { ...nada, [campo]: valor } as Uso;
      for (const modelo of ['claude-opus-5-6', 'claude-haiku-5-5']) expect(() => custoUsd(modelo, uso)).toThrow(`"${campo}"`);
      expect(() => custoUsd('claude-x', uso)).toThrow('"claude-x"'); // o modelo é conferido primeiro
    }
  });

  it('o maior custo é o do modelo mais caro da tabela para aquele uso', () => {
    const uso = { ...nada, entrada: 1000, saida: 1000 };
    expect(maiorCustoUsd(uso)).toBe(custoUsd('claude-opus-5-6', uso));
    expect(() => maiorCustoUsd({ ...nada, saida: NaN })).toThrow('"saida"');
  });

  it('conhece os dois modelos da plataforma', () => {
    expect(['claude-opus-5-6', 'claude-haiku-5-5'].every(modeloTemPreco)).toBe(true);
  });
});
