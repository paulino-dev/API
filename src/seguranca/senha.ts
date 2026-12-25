import { randomBytes, scrypt, timingSafeEqual, type ScryptOptions } from 'node:crypto';

// Uma das combinações recomendadas pela OWASP: 32 MB de memória por conferência.
const CUSTO = { N: 2 ** 15, r: 8, p: 3 };
const BYTES_DO_SAL = 16;
const BYTES_DA_CHAVE = 32;
const FORMATO = /^scrypt\$(\d+)\$(\d+)\$(\d+)\$([A-Za-z0-9+/]+=*)\$([A-Za-z0-9+/]+=*)$/;

/** O resumo leva os parâmetros e o sal: mudar o custo não invalida as senhas já guardadas. */
export async function resumirSenha(senha: string): Promise<string> {
  const sal = randomBytes(BYTES_DO_SAL);
  const chave = await derivar(senha, sal, BYTES_DA_CHAVE, CUSTO);
  return ['scrypt', CUSTO.N, CUSTO.r, CUSTO.p, sal.toString('base64'), chave.toString('base64')].join('$');
}

export async function conferirSenha(senha: string, resumo: string): Promise<boolean> {
  const partes = FORMATO.exec(resumo);
  const esperada = Buffer.from(partes?.[5] ?? '', 'base64');
  // Uma chave truncada pode decodificar para zero bytes, e a comparação de duas vazias aceitaria qualquer senha.
  if (!partes || esperada.length !== BYTES_DA_CHAVE) throw new Error('O resumo da senha é inválido.');
  const [N, r, p] = partes.slice(1, 4).map(Number);
  const chave = await derivar(senha, Buffer.from(partes[4], 'base64'), esperada.length, { N, r, p });
  return timingSafeEqual(chave, esperada);
}

function derivar(senha: string, sal: Buffer, bytes: number, custo: Required<Pick<ScryptOptions, 'N' | 'r' | 'p'>>) {
  // O limite padrão do Node, 32 MB, fica logo abaixo do que este custo usa.
  const opcoes = { ...custo, maxmem: 256 * custo.N * custo.r };
  return new Promise<Buffer>((resolver, rejeitar) => {
    // NFC: conforme o teclado, "ç" chega como um caractere ou como dois.
    scrypt(senha.normalize('NFC'), sal, bytes, opcoes, (erro, chave) => (erro ? rejeitar(erro) : resolver(chave)));
  });
}
