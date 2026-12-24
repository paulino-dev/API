import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';

it('os exemplos não pedem o que a aplicação de teste já tem', () => {
  const html = readFileSync(new URL('../../public/sala.html', import.meta.url), 'utf8');
  const exemplos = [...html.matchAll(/class="exemplo">([^<]+)</g)].map(([, texto]) => texto);
  expect(exemplos).toEqual([
    'Deixe o botão de salvar maior e com mais destaque.',
    'Acrescente um segundo telefone no cadastro de clientes.',
  ]);
});
