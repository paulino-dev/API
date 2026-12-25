import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';

const ALGORITMO = 'aes-256-gcm';
const BYTES_DO_NONCE = 12;
const BYTES_DA_MARCA = 16;

export interface Cifra {
  cifrar(texto: string): string;
  decifrar(cifrado: string): string;
}

/** Cifra as chaves guardadas no banco. O resultado é base64 de nonce, marca de autenticidade e conteúdo. */
export function criarCifra(chaveMestra: Buffer): Cifra {
  return {
    cifrar(texto) {
      const nonce = randomBytes(BYTES_DO_NONCE);
      const cifra = createCipheriv(ALGORITMO, chaveMestra, nonce);
      const conteudo = Buffer.concat([cifra.update(texto, 'utf8'), cifra.final()]);
      return Buffer.concat([nonce, cifra.getAuthTag(), conteudo]).toString('base64');
    },

    decifrar(cifrado) {
      const bytes = Buffer.from(cifrado, 'base64');
      const inicioDoConteudo = BYTES_DO_NONCE + BYTES_DA_MARCA;
      try {
        const decifra = createDecipheriv(ALGORITMO, chaveMestra, bytes.subarray(0, BYTES_DO_NONCE), {
          authTagLength: BYTES_DA_MARCA, // sem isto, uma marca mais curta seria aceita
        });
        decifra.setAuthTag(bytes.subarray(BYTES_DO_NONCE, inicioDoConteudo));
        return Buffer.concat([decifra.update(bytes.subarray(inicioDoConteudo)), decifra.final()]).toString('utf8');
      } catch {
        throw new Error('Não foi possível decifrar: a chave mestra não é a que cifrou, ou o conteúdo foi alterado.');
      }
    },
  };
}
