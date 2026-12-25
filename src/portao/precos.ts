/** Os tokens de um pedido, como a Anthropic os cobra. `entrada` não inclui os de cache. */
export interface Uso { entrada: number; saida: number; leituraDeCache: number; escrita5m: number; escrita1h: number }

const CAMPOS = ['entrada', 'saida', 'leituraDeCache', 'escrita5m', 'escrita1h'] as const satisfies (keyof Uso)[];

interface Faixa { ateTokens: number; precos: Uso } // US$ por milhão de tokens

// Só entram aqui os modelos que um projeto pode usar.
const TABELA = new Map<string, Faixa[]>([
  ['claude-opus-5-6', [
    { ateTokens: Infinity, precos: { entrada: 4, saida: 20, leituraDeCache: 0.2, escrita5m: 5, escrita1h: 8 } },
  ]],
  ['claude-haiku-5-5', [
    { ateTokens: 100_000, precos: { entrada: 0.1, saida: 0.5, leituraDeCache: 0.01, escrita5m: 0.125, escrita1h: 0.2 } },
    { ateTokens: Infinity, precos: { entrada: 0.5, saida: 2.5, leituraDeCache: 0.05, escrita5m: 0.625, escrita1h: 1 } },
  ]],
]);

export const MODELOS: readonly string[] = [...TABELA.keys()];

export function modeloTemPreco(modelo: string): boolean {
  return TABELA.has(modelo);
}

/** O uso que não puder ser contado lança: um custo NaN ou negativo estragaria a conta da sala. */
export function custoUsd(modelo: string, uso: Uso): number {
  const faixas = TABELA.get(modelo);
  if (!faixas) throw new Error(`O modelo "${modelo}" não está na tabela de preços.`);
  for (const campo of CAMPOS) {
    if (!Number.isFinite(uso[campo]) || uso[campo] < 0) throw new Error(`Uso inválido: "${campo}" não é uma quantidade de tokens.`);
  }
  // Tudo o que entrou decide a faixa, inclusive o cache, e ela vale para o pedido inteiro.
  const enviados = uso.entrada + uso.leituraDeCache + uso.escrita5m + uso.escrita1h;
  const { precos } = faixas.find(({ ateTokens }) => enviados <= ateTokens)!; // a última não tem limite
  return CAMPOS.reduce((total, campo) => total + uso[campo] * precos[campo], 0) / 1_000_000;
}

/** Para o modelo que a tabela não conhece: cobrar a mais na conta da sala é melhor do que perder a conta. */
export function custoOuMaiorUsd(modelo: string, uso: Uso): number {
  return modeloTemPreco(modelo) ? custoUsd(modelo, uso) : maiorCustoUsd(uso);
}

export function maiorCustoUsd(uso: Uso): number {
  return Math.max(...[...TABELA.keys()].map((modelo) => custoUsd(modelo, uso)));
}
