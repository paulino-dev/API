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
  const ate = quebra < 0 ? inicio.length : quebra;
  const desde = texto.length - GUARDADO.fim;
  return [
    texto.slice(0, corteParaTras(texto, ate, protegidos(texto, 0, ate, valores))),
    texto.slice(corteParaFrente(texto, desde, protegidos(texto, desde, texto.length, valores, chavesPrivadas(texto, desde)))),
  ];
}

type Trecho = [de: number, ate: number];

/*
 * O texto pode ser feito para demorar. Por isso o que não pode ser partido é marcado uma vez só, e cada corte
 * percorre as marcas uma vez: o trabalho cresce com o tamanho do texto e dos valores, nunca com um vezes o outro.
 */

function corteParaTras(texto: string, corte: number, protegido: Uint8Array): number {
  while (corte > 0 && (protegido[corte] || partePalavra(texto, corte))) corte--;
  return corte;
}

function corteParaFrente(texto: string, desde: number, protegido: Uint8Array): number {
  let corte = desde;
  while (corte < texto.length && (
    protegido[corte - desde] || partePalavra(texto, corte) || !PALAVRA.test(texto[corte]!)
    // Sem o "Bearer", a credencial seria uma palavra qualquer.
    || ANTES_DE_UMA_CREDENCIAL.test(texto.slice(Math.max(0, corte - 100), corte)))) corte++;
  return corte;
}

const partePalavra = (texto: string, corte: number) => (
  corte > 0 && corte < texto.length && PALAVRA.test(texto[corte - 1]!) && PALAVRA.test(texto[corte]!));

/** Para cada corte de `de` a `ate`, se ele parte um valor conhecido, que pode ter espaços e quebras de linha, ou um dos `trechos`. */
function protegidos(texto: string, de: number, ate: number, valores: string[], trechos: Trecho[] = []): Uint8Array {
  const fins = new Float64Array(ate - de + 1); // onde termina o maior trecho partido a partir deste corte
  const marcar = (inicio: number, fim: number) => {
    const primeiro = Math.max(inicio + 1, de) - de;
    if (primeiro < fins.length && fim > fins[primeiro]!) fins[primeiro] = fim;
  };
  for (const [inicio, fim] of trechos) marcar(inicio, fim);
  for (const valor of valores) procurar(texto, valor, Math.max(0, de - valor.length + 1), Math.min(texto.length, ate + valor.length - 1), marcar);
  const protegido = new Uint8Array(fins.length);
  let fim = 0;
  for (let i = 0; i < fins.length; i++) {
    fim = Math.max(fim, fins[i]!);
    protegido[i] = Number(de + i < fim);
  }
  return protegido;
}

/** Todas as vezes em que o valor aparece, mesmo umas por cima das outras, sem voltar atrás no texto (Knuth-Morris-Pratt). */
function procurar(texto: string, valor: string, de: number, ate: number, achou: (inicio: number, fim: number) => void): void {
  if (valor.length < 2) return; // não há como partir
  const volta = new Uint32Array(valor.length);
  for (let i = 1, iguais = 0; i < valor.length; i++) {
    while (iguais > 0 && valor[i] !== valor[iguais]) iguais = volta[iguais - 1]!;
    if (valor[i] === valor[iguais]) iguais++;
    volta[i] = iguais;
  }
  for (let i = de, iguais = 0; i < ate; i++) {
    while (iguais > 0 && texto[i] !== valor[iguais]) iguais = volta[iguais - 1]!;
    if (texto[i] === valor[iguais]) iguais++;
    if (iguais < valor.length) continue;
    achou(i + 1 - valor.length, i + 1);
    iguais = volta[iguais - 1]!;
  }
}

/** As que terminam depois de `desde`. Sem o começo dela, as linhas de uma chave privada não se reconhecem. A que não termina vai até o fim do texto. */
function chavesPrivadas(texto: string, desde: number): Trecho[] {
  const chaves: Trecho[] = [];
  let aberta: number | undefined;
  for (const { index, 0: marca, 1: qual } of texto.matchAll(MARCA_DA_CHAVE_PRIVADA)) {
    if (qual === 'BEGIN') {
      aberta ??= index;
      continue;
    }
    const fim = index + marca.length;
    if (fim > desde) chaves.push([aberta ?? index, fim]);
    aberta = undefined;
  }
  if (aberta !== undefined) chaves.push([aberta, texto.length]);
  return chaves;
}
