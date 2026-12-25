import { expect, it } from 'vitest';
import { destinoDaVolta, enderecoDaEntrada } from '../../public/volta.js';

const ORIGEM = 'https://salas.exemplo';
const INICIO = `${ORIGEM}/_plataforma/`;
const voltar = (volta: string) => destinoDaVolta(`?volta=${encodeURIComponent(volta)}`, ORIGEM);

it.each(['/', '/_plataforma/', '/_plataforma/?a=1&b=%2F', '/conta/editar?id=1#dados', '/busca?u=//fora.com'])('volta para %s', (caminho) => {
  expect(voltar(caminho)).toBe(ORIGEM + caminho);
});

it.each([
  '//fora.com', '/\\fora.com', '\\\\fora.com', 'https://fora.com', 'https:fora.com', 'javascript:alert(1)', 'fora.com', '',
  '/\t/fora.com', '/\n\\fora.com', ' //fora.com', `${ORIGEM}/conta`, '/_plataforma/entrar.html', '/_plataforma/entrar.html?volta=%2F',
])('"%s" cai no início', (volta) => {
  expect(voltar(volta)).toBe(INICIO);
});

it('sem volta, vai ao início', () => {
  expect(destinoDaVolta('', ORIGEM)).toBe(INICIO);
  expect(destinoDaVolta('?volta=%', ORIGEM)).toBe(INICIO);
});

it('o destino é sempre desta origem, mesmo que o caminho se resolva com duas barras', () => {
  for (const volta of ['/.//fora.com', '/x/..//fora.com']) expect(new URL(voltar(volta)).origin).toBe(ORIGEM);
});

it('a entrada leva o caminho e a consulta', () => {
  expect(enderecoDaEntrada({ pathname: '/_plataforma/', search: '?a=1&b=2' }))
    .toBe('/_plataforma/entrar.html?volta=%2F_plataforma%2F%3Fa%3D1%26b%3D2');
});
