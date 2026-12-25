import { expect, it } from 'vitest';
import { Interprete } from '../../src/portao/interprete.js';

it('fechar rejeita na hora a conferência em andamento e as da fila, e não aceita outra', async () => {
  const interprete = new Interprete();
  const pesado = () => new TextEncoder().encode(`{"a":[${'["é"],'.repeat(60_000)}"${'\\n'.repeat(14 * 1024 * 1024)}"]}`);
  const pedidos = [pesado(), pesado()].map((corpo) => interprete.preparar(corpo, 'claude-opus-5-6'));
  const fins = Promise.allSettled(pedidos);
  await new Promise((pronto) => setTimeout(pronto, 50));
  const inicio = performance.now();
  interprete.fechar();
  expect((await fins).map(({ status }) => status)).toEqual(['rejected', 'rejected']);
  expect(performance.now() - inicio).toBeLessThan(1000);
  await expect(interprete.preparar(new Uint8Array(2), 'x')).rejects.toThrow('parando');
}, 20_000);
