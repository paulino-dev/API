import { describe, expect, it, vi } from 'vitest';
import { enderecoAtual, lerEndereco, paginaDeAbertura } from '../../public/endereco.js';

const ORIGEM = 'https://salas.exemplo';
const LOCAL = { origin: ORIGEM, host: 'salas.exemplo' };
const HTML = 'text/html; charset=utf-8';

describe('paginaDeAbertura', () => {
  const buscar = (paginas: Record<string, [status: number, tipo: string] | Error>) => vi.fn(async (endereco: string) => {
    const pagina = paginas[endereco.replace(ORIGEM, '')]!;
    if (pagina instanceof Error) throw pagina;
    return new Response('x', { status: pagina[0], headers: { 'content-type': pagina[1] } });
  });

  it.each([
    ['a página inicial é uma página', { '/': [200, HTML] }, '/'],
    ['a inicial é só um texto', { '/': [200, 'text/plain'], '/docs/': [200, HTML] }, '/docs/'],
    ['a inicial não existe', { '/': [404, HTML], '/docs/': [200, HTML] }, '/docs/'],
    ['nenhuma das duas é uma página', { '/': [404, HTML], '/docs/': [200, 'application/json'] }, '/'],
    ['não dá para saber da inicial', { '/': new Error('outra origem') }, '/'],
    ['a outra não responde', { '/': [404, HTML], '/docs/': new Error('prazo') }, '/'],
  ] as const)('%s', async (_caso, paginas, esperada) => {
    expect(await paginaDeAbertura('/docs/', ORIGEM, buscar(paginas as never) as never)).toBe(esperada);
  });

  it.each([undefined, '/'])('sem outro caminho (%s), não consulta nada', async (caminho) => {
    const nenhuma = buscar({});
    expect(await paginaDeAbertura(caminho, ORIGEM, nenhuma as never)).toBe('/');
    expect(nenhuma).not.toHaveBeenCalled();
  });
});

it.each([
  ['/clientes?a=1#fim', '/clientes?a=1#fim'],
  [' swagger/index.html ', '/swagger/index.html'],
  ['', '/'],
  [`${ORIGEM}/clientes`, '/clientes'],
  ['salas.exemplo/clientes', '/clientes'],
  ['http://localhost:8080/swagger/index.html', '/swagger/index.html'],
  ['localhost:8080', '/'],
  ['127.0.0.1:5000/a', '/a'],
  ['localhost.fora.invalid/a', '/localhost.fora.invalid/a'],
  ['https://fora.invalid/', undefined],
  ['//fora.invalid/', undefined],
  ['/\\fora.invalid/', undefined],
  ['localhost//fora.invalid/', undefined],
  ['/\t/fora.invalid/', undefined],
  ['javascript:alert(1)', undefined],
  ['data:text/html,x', undefined],
  ['/_plataforma/', undefined],
  ['/a/../_PLATAFORMA/admin.html', undefined],
  ['http://localhost:8480/_plataforma', undefined],
  ['/_plataformas', '/_plataformas'],
  ['https://[', undefined],
])('lerEndereco(%j) → %j', (texto, esperado) => expect(lerEndereco(texto, LOCAL)).toBe(esperado));

it('enderecoAtual: o da página; vazio antes de ela abrir e fora da aplicação', () => {
  expect(enderecoAtual({ location: new URL(`${ORIGEM}/a?b=1#c`) }, ORIGEM)).toBe('/a?b=1#c');
  expect(enderecoAtual({ location: new URL('about:blank') }, ORIGEM)).toBe('');
  expect(enderecoAtual({ get location() { throw new Error('outra origem'); } }, ORIGEM)).toBe('');
});
