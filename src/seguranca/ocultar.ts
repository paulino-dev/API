import { formasDe, procurarSenha, senhasProcuradas } from '../../agente/src/segredos.ts';
import { ocultarChaves } from './chaves.js';

const NOMES = /SENHA|TOKEN|KEY|API_BANCO/; // das variáveis cujo valor não pode aparecer
const FORMAS: [RegExp, string][] = [
  [/-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[^]*?(?:-----END [A-Z0-9 ]*PRIVATE KEY-----|$)/g, '***'],
  [/(\w:\/\/)[^\s/@]+@/g, '$1***@'],
  [/\b(Basic|Bearer)\s+[\w.+/=-]+/gi, '$1 ***'],
];
const MARCA_DA_CHAVE_PRIVADA = /-----(BEGIN|END) [A-Z0-9 ]*PRIVATE KEY-----/g;
const ANTES_DE_UMA_CREDENCIAL = /\b(?:Basic|Bearer)\s+$/i;
const PALAVRA = /\S/;

/** Em caracteres, do texto que não cabe nos dois. */
export const GUARDADO = { primeiraLinha: 2 * 1024, fim: 16 * 1024 };
const CORTE = '\n[…]\n';

/**
 * Para um texto que ninguém escolheu, como o de uma falha, poder ir para o registro ou a tela. `segredos`: os de teste do
 * projeto. `senhas`: as de demonstração. De um texto longo, ficam só a primeira linha e o fim: ele pode ter dezenas de MB, e
 * procurar chaves em tudo prenderia a plataforma.
 */
export function ocultarSegredos(texto: string, segredos: string[] = [], senhas: string[] = []): string {
  const daPlataforma = Object.entries(process.env).flatMap(([nome, valor]) => (NOMES.test(nome) && valor && valor.length >= 8 ? [valor] : []));
  const valores = [...daPlataforma, ...segredos.flatMap(formasDe)].sort((a, b) => b.length - a.length); // um pode conter outro
  const procuradas = senhasProcuradas(senhas).sort((a, b) => b.length - a.length);
  // Cada parte à parte: uma chave privada que começa na primeira linha não esconde o fim.
  return recortar(texto, [...valores, ...procuradas.flatMap(formasDe)]).map((parte) => {
    const semValores = valores.reduce((resto, valor) => resto.replaceAll(valor, '***'), parte);
    const semSenhas = procuradas.reduce((resto, senha) => resto.replace(procurarSenha(senha), '***'), semValores);
    return FORMAS.reduce((resto, [forma, troca]) => resto.replace(forma, troca), ocultarChaves(semSenhas));
  }).join(CORTE);
}

/** O corte vem antes da procura: o que ele partiria sai inteiro, porque um pedaço de segredo não seria reconhecido depois. */
function recortar(texto: string, valores: string[]): string[] {
  if (texto.length <= GUARDADO.primeiraLinha + GUARDADO.fim) return [texto];
  const inicio = texto.slice(0, GUARDADO.primeiraLinha);
  const quebra = inicio.search(/[\r\n]/);
  const ate = assentar(quebra < 0 ? inicio.length : quebra, (corte) => antesDaPalavra(texto, foraDosValores(texto, corte, valores, false)));
  const desde = assentar(texto.length - GUARDADO.fim, (corte) => (
    depoisDaPalavra(texto, depoisDaChavePrivada(texto, foraDosValores(texto, corte, valores, true)))));
  return [texto.slice(0, ate), texto.slice(desde)];
}

/** Fugir de um segredo pode levar o corte para dentro de outro. */
function assentar(corte: number, mover: (corte: number) => number): number {
  for (;;) {
    const movido = mover(corte);
    if (movido === corte) return corte;
    corte = movido;
  }
}

/** Leva o corte para depois, ou antes, do valor conhecido que ele parte. Um deles pode ter espaços e quebras de linha. */
function foraDosValores(texto: string, corte: number, valores: string[], paraDepois: boolean): number {
  for (const valor of valores) {
    const de = Math.max(0, corte - valor.length + 1);
    const achado = texto.slice(de, corte + valor.length - 1).indexOf(valor);
    if (achado >= 0) corte = de + achado + (paraDepois ? valor.length : 0);
  }
  return corte;
}

const partePalavra = (texto: string, corte: number) => (
  corte > 0 && corte < texto.length && PALAVRA.test(texto[corte - 1]!) && PALAVRA.test(texto[corte]!));

function antesDaPalavra(texto: string, corte: number): number {
  while (partePalavra(texto, corte)) corte--;
  return corte;
}

function depoisDaPalavra(texto: string, corte: number): number {
  while (partePalavra(texto, corte)) corte++;
  while (corte < texto.length && !PALAVRA.test(texto[corte]!)) corte++;
  // Sem o "Bearer", a credencial seria uma palavra qualquer.
  if (ANTES_DE_UMA_CREDENCIAL.test(texto.slice(Math.max(0, corte - 100), corte))) while (corte < texto.length && PALAVRA.test(texto[corte]!)) corte++;
  return corte;
}

/** Sem o começo dela, as linhas de uma chave privada não se reconhecem. A que não termina vai até o fim do texto. */
function depoisDaChavePrivada(texto: string, corte: number): number {
  let aberta = false;
  for (const { index, 0: marca, 1: qual } of texto.matchAll(MARCA_DA_CHAVE_PRIVADA)) {
    if (!aberta && index >= corte) return corte;
    const fim = index + marca.length;
    if (qual === 'END' && fim > corte) return fim;
    aberta = qual === 'BEGIN';
  }
  return aberta ? texto.length : corte;
}
