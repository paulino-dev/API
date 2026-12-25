import { expect, it } from 'vitest';
import { destinoDaVolta, enderecoDaEntrada } from '../../public/volta.js';

const ORIGEM = 'https://salas.exemplo';
const INICIO = `${ORIGEM}/_plataforma/`;
const voltar = (volta: string) => destinoDaVolta(`?volta=${encodeURIComponent(volta)}`, ORIGEM);

it.each(['/', '/_plataforma/', '/_plataforma/sala.html?sala=0a1b2c3d', '/_plataforma/?a=1&b=%2F', '/conta/editar?id=1#dados', '/busca?u=//fora.com', '/busca/50%', '/%E0%A4%A', '/conta/a%20b', '/_plataforma/sala.html?sala=%zz'])('volta para %s', (caminho) => {
  expect(voltar(caminho)).toBe(ORIGEM + caminho);
});

it.each([
  '//fora.com', '/\\fora.com', '\\\\fora.com', 'https://fora.com', 'https:fora.com', 'javascript:alert(1)', 'fora.com', '',
  '/\t/fora.com', '/\n\\fora.com', ' //fora.com', `${ORIGEM}/conta`, '/_plataforma/entrar.html', '/_plataforma/entrar.html?volta=%2F',
  '/_plataforma/api/salas', '/x/../_plataforma/api/sessao',
  '/_plataforma/%61pi/salas', '/_plataforma/%2561pi/salas', '/_plataforma%2Fapi/salas', '/_plataforma//api/salas', '/_plataforma/%5Capi/salas',
  '/x%2F..%2F_plataforma/api/salas', '/_plataforma/API/salas', '/_plataforma/api', '/_plataforma/api%/x', '/_plataforma/%61pi/%zz', '/_plataforma/entrar%2Ehtml',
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
