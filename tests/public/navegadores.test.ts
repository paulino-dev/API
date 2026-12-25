import { readdirSync } from 'node:fs';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { montarSalas } from '../../public/admin-estado.js';
import { destinoDaVolta } from '../../public/volta.js';
import { lerPublico } from '../apoio/pagina-falsa.js';

// O que falta no Safari do iOS 16.0, de 2022, e que `public/` já usou.
const guardados: [object, string, PropertyDescriptor][] = [];
beforeEach(() => {
  for (const [dono, nome] of [[URL, 'canParse'], [Array.prototype, 'toSorted']] as const) {
    guardados.push([dono, nome, Object.getOwnPropertyDescriptor(dono, nome)!]);
    Reflect.deleteProperty(dono, nome);
  }
});
afterEach(() => { for (const [dono, nome, antes] of guardados.splice(0)) Object.defineProperty(dono, nome, antes); });

it('a volta do login funciona, também com um endereço que não se interpreta', () => {
  const voltar = (volta: string) => destinoDaVolta(`?volta=${encodeURIComponent(volta)}`, 'https://salas.exemplo');
  expect(voltar('/conta?a=1')).toBe('https://salas.exemplo/conta?a=1');
  expect(voltar('/\t/[')).toBe('https://salas.exemplo/_plataforma/');
});

it('a lista de salas é ordenada, sem mudar a que veio da plataforma', () => {
  const sala = (id: string, criadaEm: string) => ({ id, criadaEm, estado: 'pronta', projetoNome: 'Loja', donoNome: 'Bia', gastoUsd: 0, tetoUsd: 1 });
  const salas = [sala('a', '2026-12-24T10:00:00Z'), sala('b', '2026-12-25T10:00:00Z')];
  expect(montarSalas(salas, Date.parse('2026-12-25T12:00:00Z')).map(({ id }: { id: string }) => id)).toEqual(['b', 'a']);
  expect(salas.map(({ id }) => id)).toEqual(['a', 'b']);
});

it('nenhum arquivo de public/ usa o que esses navegadores não têm', () => {
  const novos = /\.canParse\(|\.to(Sorted|Reversed|Spliced)\(|withResolvers|\bgroupBy\(|AbortSignal\.any|fromAsync|\(\?<[=!]/;
  const arquivos = readdirSync(new URL('../../public/', import.meta.url));
  expect(arquivos.filter((nome) => nome.endsWith('.js') && novos.test(lerPublico(nome)))).toEqual([]);
  // Com uma variável dentro, a cor que o navegador não entende vira transparente, em vez de valer a regra anterior.
  const semCondicao = (css: string) => css.replace(/@supports \(color: color-mix[^{]*\{(?:[^{}]*\{[^{}]*\})*\s*\}/g, '');
  expect(arquivos.filter((nome) => /\.(css|html)$/.test(nome) && semCondicao(lerPublico(nome)).includes('color-mix('))).toEqual([]);
});
