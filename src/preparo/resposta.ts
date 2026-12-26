import { trazChaveOuSegredo } from '../conhecimento/filtro.js';

/** A mensagem pode ir para a tela, ao lado do `campo`, quando há um. */
export class ErroDePreparo extends Error {
  constructor(mensagem: string, readonly status: 400 | 404 | 409 = 400, readonly campo?: 'texto' | 'tipo') {
    super(mensagem);
  }
}

const LIMITE = 4000;

// Além dos que o filtro das anotações conhece. Na dúvida, recusa: quem responde pode escrever de outro jeito.
const FORMATOS = [
  /\bsk[-_](?:live|test|proj|ant)?[-_]?[A-Za-z0-9]{8}/, /\bxox[a-z]-\w/, /\bglpat-\w/, /\bAIza[\w-]{10}/, /\bnpm_\w{10}/,
  /\beyJ[\w-]{5,}\.[\w-]{5,}/, // um JWT
  /\w:\/\/[^\s/:@]*:[^\s/@]+@/, // um endereço com a senha
  /(?:senha|password|passwd|pwd|token|secret|segredo|api[-_ ]?key|chave)\s*[:=]\s*["']?(?=[^\s"']*\d)[^\s"']{6}/i,
  /(?<![A-Za-z0-9+/_=-])(?=[A-Za-z0-9+/_=-]*\d)(?=[A-Za-z0-9+/_=-]*[A-Za-z])(?![0-9a-f]{40}(?![0-9A-Za-z]))[A-Za-z0-9+_=]{32,}(?![A-Za-z0-9+/_=-])/, // longo e sem sentido, menos um commit
];

/** Devolve o texto pronto para o agente. O erro nunca cita o que veio. */
export function conferirResposta(texto: unknown, segredos: string[]): string {
  const recusar = (motivo: string): never => { throw new ErroDePreparo(motivo, 400, 'texto'); };
  if (typeof texto !== 'string' || !texto.trim()) return recusar('Escreva a resposta.');
  const resposta = texto.trim();
  if (resposta.length > LIMITE) return recusar(`A resposta passa de ${LIMITE} caracteres. Resuma.`);
  if (/[\0]/.test(resposta) || !resposta.isWellFormed()) return recusar('A resposta tem caracteres inválidos.');
  if (trazChaveOuSegredo(resposta, segredos) || FORMATOS.some((formato) => formato.test(resposta))) {
    return recusar('A resposta parece ter uma chave ou uma senha, e não foi enviada. Se o agente precisa de uma, só de teste, cadastre-a em ' +
      '"Segredos de teste", no projeto, e responda só com o nome dela. Nunca informe senha ou chave de produção.');
  }
  return resposta;
}
