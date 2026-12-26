import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';

// O que se diz do andamento aparece na lista de projetos, para quem não é da área técnica.
it.each(['preparo/preparos', 'preparo/vm-do-preparo', 'preparo/prova', 'salas/imagem-base', 'salas/salas'])('%s: o andamento é dito sem termos técnicos', (nome) => {
  const linhas = readFileSync(new URL(`../../src/${nome}.ts`, import.meta.url), 'utf8').split('\n')
    .filter((linha) => /aoAvancar\(|avancar\(t|andamentos\.set|esperando /.test(linha) && !/^\s*(\/\/|\*|\/\*)/.test(linha));
  const textos = linhas.flatMap((linha) => linha.match(/'[^']*'|`[^`]*`/g) ?? []);
  expect(textos.length).toBeGreaterThan(0);
  expect(textos.filter((texto) => /\bVMs?\b|\bimage(m|ns)\b|Incus|snapshot|npm run/i.test(texto))).toEqual([]);
});
