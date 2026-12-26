import { trazChaveOuSegredo } from '../conhecimento/filtro.js';

/** A mensagem pode ir para a tela, ao lado do `campo`, quando há um. */
export class ErroDePreparo extends Error {
  constructor(mensagem: string, readonly status: 400 | 404 | 409 = 400, readonly campo?: 'texto' | 'tipo') {
    super(mensagem);
  }
}

const LIMITE = 4000;

// Além dos formatos conhecidos. Na dúvida, recusa: quem responde pode escrever de outro jeito.
const ENDERECO = /\w+:\/\/\S+/g;
const ENDERECO_COM_SENHA = /\w:\/\/[^\s/:@]*:[^\s/@]+@/;
const ATRIBUIDA = /(?:senha|password|passwd|pwd|token|secret|segredo|api[-_ ]?key)["'`]?\s*[:=]\s*["'`]?([^\s"'`&]+)/gi;
const CHAVE_ATRIBUIDA = /chave["'`]?\s*[:=]\s*["'`]?([^\s"'`]+)/gi; // "chave" também é a primária: aqui, só com número
const EM_PROSA = /(?<!\p{L})(?:senha|password|token|segredo|secret)(?:[ \t]+[^\s.;:!?]+){0,5}?[ \t]+(?:é|eh|is|será|era)[ \t]+(["'`“]?)([^\s"'`”]+)(.?)/giu;
const UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const COMMIT = /(?<![0-9A-Za-z])[0-9a-f]{40}(?![0-9A-Za-z])/g;
const RESUMO = /\bsha(?:1|256|384|512)(?::[0-9a-f]{40,128}(?![0-9a-z])|-[A-Za-z0-9+/]{27,86}={0,2})/g; // o de uma imagem ou de um pacote
// Onde a senha é pedida ou o tipo dela, e não o valor.
const CAMINHO = /^(?:~|\.{1,2})?\/[\p{L}\d_.@/-]*$|^[\p{L}\d_.@/-]*\p{L}[\p{L}\d_-]*\.(?:[cm]?[jt]sx?|vue|svelte|astro|html?|css|scss|php|twig|py|rb|erb|java|kt|jsp|cs|cshtml|razor|go|sql|json|ya?ml|xml|toml|env|md|sh)$/iu;
const TIPO = /^(?:string|str|text|varchar|char|nvarchar|null|undefined|nullable|optional|required|securestring|password|passwordfield|hidden)(?:\(\d+\))?(?:\[\])?\??(?:\|null)?[.,;:)}]*$/i; // o valor inteiro: "Password@123" é uma senha
const PARTICIPIO = /^\p{L}+[ai]d[ao]s?$|^\p{L}*[à-ü]\p{L}*$/iu; // "renovado", "configurável": dizem como ela é
const NOME_DE_VARIAVEL = /^[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+$/; // o do segredo cadastrado, que é o que se pede para responder
// O que se diz de uma senha sem dizer qual é. Com um número, já é uma.
const COMUM = /^(?:qualquer|nenhum|mesm[ao]|igual|padr[ãa]o|ainda|precisa|diferente|sempre|apenas|somente|aquel[ea]|gerad|definid|pedid|obrigat|opciona|cadastrad|necess|usad|enviad|criad|guardad|informad|inv[áa]lid|v[áa]lid|desnecess|secret[ao]$|tempor)/i;
const MENOR_SENHA = 6;
const MENOR_CHAVE = 32;
const TROCAS_DE_UMA_CHAVE = 0.2; // por caractere. Num caminho ou num nome composto fica perto de 0,1; numa sorteada, de 0,4

/** Devolve o texto pronto para o agente. O erro nunca cita o que veio. */
export function conferirResposta(texto: unknown, segredos: string[]): string {
  const recusar = (motivo: string): never => { throw new ErroDePreparo(motivo, 400, 'texto'); };
  if (typeof texto !== 'string' || !texto.trim()) return recusar('Escreva a resposta.');
  const resposta = texto.trim();
  if (resposta.length > LIMITE) return recusar(`A resposta passa de ${LIMITE} caracteres. Resuma.`);
  if (/[\0]/.test(resposta) || !resposta.isWellFormed()) return recusar('A resposta tem caracteres inválidos.');
  if (trazChaveOuSegredo(resposta, segredos) || pareceTerSenha(resposta) || pareceTerChave(resposta)) {
    return recusar('A resposta parece ter uma chave ou uma senha, e não foi enviada. Se o agente precisa de uma, só de teste, cadastre-a em ' +
      '"Segredos de teste", no projeto, e responda só com o nome dela. Nunca informe senha ou chave de produção.');
  }
  return resposta;
}

function pareceTerSenha(texto: string): boolean {
  if (ENDERECO_COM_SENHA.test(texto)) return true;
  texto = texto.replace(RESUMO, ' ');
  if ([...texto.matchAll(ATRIBUIDA)].some(([, valor]) => podeSerSenha(valor!))) return true;
  if ([...texto.matchAll(CHAVE_ATRIBUIDA)].some(([, valor]) => podeSerSenha(valor!) && /\d/.test(valor!))) return true;
  return [...texto.matchAll(EM_PROSA)].some(([, aspas, valor, depois]) => {
    if (!podeSerSenha(valor!)) return false;
    // Uma palavra comum no meio da frase diz como a senha é; sozinha no fim, ou diferente de uma palavra, diz qual é.
    if (!aspas && PARTICIPIO.test(semPontuacao(valor!))) return false;
    return Boolean(aspas) || !/^\p{L}+$/u.test(semPontuacao(valor!)) || /[.;!?]$/.test(valor!) || !depois || depois === '\n';
  });
}

function podeSerSenha(valor: string): boolean {
  const limpo = semPontuacao(valor);
  if (limpo.length < MENOR_SENHA || TIPO.test(valor) || (COMUM.test(limpo) && !/\d/.test(limpo))) return false;
  return !NOME_DE_VARIAVEL.test(limpo) && !CAMINHO.test(limpo);
}

const semPontuacao = (palavra: string) => palavra.replace(/[.,;:!?)]+$/, '');

function pareceTerChave(texto: string): boolean {
  const palavras = texto.replace(ENDERECO, ' ').replace(RESUMO, ' ').replace(COMMIT, ' ').split(/[^A-Za-z0-9+/_.=-]+/);
  return palavras.map(semPontuacao).some((palavra) => UUID.test(palavra) || pareceSorteada(palavra));
}

/** Letras e números, com as trocas entre minúscula, maiúscula e número que um texto escrito por alguém não tem. */
function pareceSorteada(palavra: string): boolean {
  if (palavra.length < MENOR_CHAVE || !/\d/.test(palavra) || !/[A-Za-z]/.test(palavra)) return false;
  // Um nome composto: toda maiúscula começa uma palavra, e quase não há números.
  if (!/[A-Z](?![a-z])/.test(palavra) && palavra.match(/\d+/g)!.length <= 2) return false;
  const trocas = palavra.match(/(?<=[a-z])[A-Z0-9]|(?<=[A-Z])\d|(?<=\d)[A-Za-z]/g)?.length ?? 0;
  return trocas / palavra.replace(/[^A-Za-z0-9]/g, '').length >= TROCAS_DE_UMA_CHAVE;
}
