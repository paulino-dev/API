import { describe, expect, it } from 'vitest';
import { criarFiltro } from '../../agente/src/segredos.ts';
import { ocultarSegredos } from '../../src/seguranca/ocultar.js';

// O filtro da sala e o da plataforma precisam achar os mesmos.
describe.each([
  ['da plataforma', (texto: string, valor: string) => ocultarSegredos(texto, [valor])],
  ['da sala', (texto: string, valor: string) => criarFiltro([valor])(texto).replaceAll('[removido]', '***')],
])('o filtro %s', (_qual, limpar) => {
  it.each(['  senha com pontas\t', 'se"nha\\ in/ventada', 'ação & ção=1'])('acha %j sem as pontas, num endereço e num JSON', (valor) => {
    const [limpo, noJson] = [valor.trim(), JSON.stringify(valor)];
    expect(limpar(`a ${limpo}; ${encodeURIComponent(limpo)}; ${noJson}; b`, valor)).toMatch(/^a \*\*\*; \*\*\*; "\s*\*\*\*(\\t)?"; b$/);
    expect(limpar(`a ${valor} b`, valor)).not.toContain(limpo);
  });
});

describe('criarFiltro, no fim de um texto que ainda está chegando', () => {
  it.each(['senha-inventada-123', 'curta-1234', '  "aspas" no valor  '])('nunca mostra mais da metade de %j, em nenhuma forma', (valor) => {
    const limpar = criarFiltro([valor], { chegando: true });
    for (const forma of [valor.trim(), encodeURIComponent(valor.trim()), JSON.stringify(valor.trim()).slice(1, -1)]) {
      for (let tamanho = Math.ceil(forma.length / 2); tamanho <= forma.length; tamanho++) {
        expect(limpar(`é ${forma.slice(0, tamanho)}`), String(tamanho)).toBe('é [removido]');
      }
    }
  });

  it('num texto já terminado, só o valor inteiro sai', () => {
    const [terminado, chegando] = [criarFiltro(['teste12345']), criarFiltro(['teste12345'], { chegando: true })];
    expect(terminado('Vou fazer um teste')).toBe('Vou fazer um teste');
    expect(chegando('Vou fazer um teste')).toBe('Vou fazer um [removido]');
    expect(terminado('É teste12345')).toBe('É [removido]');
  });
});

describe('ocultarSegredos', () => {
  it('tira os valores dados, também como aparecem num endereço e num JSON, e o resto do texto fica', () => {
    const valor = 'se"nha/ inventada$1';
    const texto = `antes ${valor}; https://x.invalid/?k=${encodeURIComponent(valor)}; ${JSON.stringify({ valor })}; depois`;
    expect(ocultarSegredos(texto, [valor])).toBe('antes ***; https://x.invalid/?k=***; {"valor":"***"}; depois');
  });

  it('o que contém outro sai inteiro', () => {
    expect(ocultarSegredos('a senha-inventada-longa b senha-inventada', ['senha-inventada', 'senha-inventada-longa'])).toBe('a *** b ***');
  });

  it('sem valores, continua tirando o que tem forma de credencial', () => {
    expect(ocultarSegredos('https://ana:segredo@x.invalid ghp_abc123 Bearer abc sk-ant-x1')).toBe('https://***@x.invalid *** Bearer *** ***');
  });
});
