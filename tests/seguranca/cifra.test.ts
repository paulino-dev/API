import { randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { criarCifra } from '../../src/seguranca/cifra.js';

const TEXTO = 'chave-de-exemplo-ção';
const cifra = criarCifra(randomBytes(32));

function mensagemAoDecifrar(cifrado: string, com = cifra): string {
  try {
    com.decifrar(cifrado);
  } catch (erro) {
    return String(erro);
  }
  throw new Error('decifrou');
}

describe('criarCifra', () => {
  it.each([TEXTO, ''])('decifra o que cifrou: "%s"', (texto) => {
    expect(cifra.decifrar(cifra.cifrar(texto))).toBe(texto);
  });

  it('o mesmo texto cifrado duas vezes dá resultados diferentes', () => {
    expect(cifra.cifrar(TEXTO)).not.toBe(cifra.cifrar(TEXTO));
  });

  it('com outra chave, recusa sem mostrar o conteúdo', () => {
    const cifrado = cifra.cifrar(TEXTO);
    const mensagem = mensagemAoDecifrar(cifrado, criarCifra(randomBytes(32)));
    expect(mensagem).toMatch(/Não foi possível decifrar/);
    expect(mensagem).not.toContain(TEXTO);
    expect(mensagem).not.toContain(cifrado);
  });

  it('recusa qualquer byte trocado', () => {
    const original = Buffer.from(cifra.cifrar(TEXTO), 'base64');
    for (let i = 0; i < original.length; i++) {
      const alterado = Buffer.from(original);
      alterado[i] ^= 1;
      expect(mensagemAoDecifrar(alterado.toString('base64')), `byte ${i}`).toMatch(/Não foi possível decifrar/);
    }
  });

  it.each(['', 'abc', 'não é base64'])('recusa o que não foi cifrado aqui: "%s"', (cifrado) => {
    expect(mensagemAoDecifrar(cifrado)).toMatch(/Não foi possível decifrar/);
  });
});
