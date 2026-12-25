/** Os tokens de um pedido, como a Anthropic os cobra. `entrada` não inclui os de cache. */
export interface Uso { entrada: number; saida: number; leituraDeCache: number; escrita5m: number; escrita1h: number }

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

export function modeloTemPreco(modelo: string): boolean {
  return TABELA.has(modelo);
}

export function custoUsd(modelo: string, uso: Uso): number {
  // Tudo o que entrou decide a faixa, inclusive o cache, e ela vale para o pedido inteiro.
  const enviados = uso.entrada + uso.leituraDeCache + uso.escrita5m + uso.escrita1h;
  const precos = TABELA.get(modelo)?.find(({ ateTokens }) => enviados <= ateTokens)?.precos;
  if (!precos) throw new Error(`O modelo "${modelo}" não está na tabela de preços.`);
  const total = uso.entrada * precos.entrada + uso.saida * precos.saida + uso.leituraDeCache * precos.leituraDeCache +
    uso.escrita5m * precos.escrita5m + uso.escrita1h * precos.escrita1h;
  return total / 1_000_000;
}
