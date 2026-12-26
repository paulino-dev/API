/** Pelo começo, que cada serviço dá às suas. Uma lista só: a das anotações, a das respostas e a do que é escondido. */
const PREFIXOS = [
  /sk-ant-\w/i, /(?<![a-z0-9])gh[pousr]_\w/i, /github_pat_\w/i, /(?<![A-Z0-9])A[KS]IA[A-Z0-9]{8}/, /\bglpat-\w{6}/, /\bnpm_\w{10}/,
  /\b[srp]k_(?:live|test)_\w/, /\bsk-proj-\w{6}/, /\bsk-[A-Za-z0-9]{20}/, /\bwhsec_\w{6}/, /\bxox[a-z]-\w{6}/,
  /\bAIza[\w-]{10}/, /\bGOCSPX-\w{6}/, /\bSG\.[\w-]{8,}\.[\w-]{8}/, /\beyJ[\w-]{5,}\.[\w-]{5}/, // o último é um JWT
];
const CHAVE_PRIVADA = /BEGIN [A-Z0-9 ]*PRIVATE KEY/i;
const INTEIRAS = PREFIXOS.map((prefixo) => new RegExp(`(?:${prefixo.source})[\\w.+/=-]*`, `g${prefixo.flags}`));

export const temFormatoDeChave = (texto: string): boolean => [...PREFIXOS, CHAVE_PRIVADA].some((formato) => formato.test(texto));

/** Num texto que ninguém escolheu. As privadas, de várias linhas, são de quem chama. */
export const ocultarChaves = (texto: string): string => INTEIRAS.reduce((resto, inteira) => resto.replace(inteira, '***'), texto);
