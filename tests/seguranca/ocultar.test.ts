import { describe, expect, it } from 'vitest';
import { ocultarSegredos } from '../../src/seguranca/ocultar.js';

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
