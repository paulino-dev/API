import { describe, expect, it } from 'vitest';
import { ContadorDeUso } from '../../src/portao/uso.js';

/** Alimenta o contador: um número avança o relógio, em segundos. */
function contar(maiorSaida: number, ...passos: (number | [type: string, dados?: object])[]): number {
  let agora = 0;
  const contador = new ContadorDeUso('claude-opus-5-6', maiorSaida, () => agora * 1000);
  for (const passo of passos) {
    if (typeof passo === 'number') agora += passo;
    else contador.evento({ type: passo[0], ...passo[1] });
  }
  return contador.saida();
}
const inicio: [string, object] = ['message_start', { message: { usage: { input_tokens: 10, output_tokens: 1 } } }];
const bloco = (type: string): [string, object] => ['content_block_start', { content_block: { type } }];
const delta = (campos: object): [string, object] => ['content_block_delta', { delta: campos }];
const fim: [string] = ['content_block_stop'];
const MUITO = 128_000;

describe('a saída que a Anthropic ainda não informou', () => {
  it('é contada pelo tempo, desde o último ponto conhecido', () => {
    expect(contar(MUITO, inicio, 1)).toBe(300);
    expect(contar(MUITO, inicio, 1, bloco('tool_use'), 2)).toBe(600);
    expect(contar(MUITO, inicio, bloco('text'), 1, delta({ text: 'x'.repeat(30) }), 1)).toBe(10 + 300);
  });

  it('o que não mostra nada não é um ponto conhecido', () => {
    const vazio = delta({ type: 'input_json_delta', partial_json: '' });
    expect(contar(MUITO, inicio, bloco('tool_use'), vazio, 1, ['ping'], vazio, 1)).toBe(600);
    expect(contar(MUITO, inicio, bloco('thinking'), 1, delta({ thinking: 'resumo', estimated_tokens: null }), 1)).toBe(600);
  });

  it('no pensamento, soma a estimativa e o tempo depois dela, também quando o bloco fecha', () => {
    const pensado = [inicio, bloco('thinking'), 1, delta({ thinking: '', estimated_tokens: 500 }), 1] as const;
    expect(contar(MUITO, ...pensado)).toBe(800);
    expect(contar(MUITO, ...pensado, fim, 1)).toBe(1100);
  });

  it('o pensamento oculto chega inteiro: conta o tempo que levou', () => {
    expect(contar(MUITO, inicio, 2, bloco('redacted_thinking'), fim, bloco('text'), 1)).toBe(900);
  });

  it('nunca passa de `max_tokens`, e o valor informado vale no lugar de tudo', () => {
    expect(contar(50, inicio, 10)).toBe(50);
    expect(contar(MUITO, inicio, 10, ['message_delta', { usage: { output_tokens: 70 } }], 10)).toBe(70);
  });
});
