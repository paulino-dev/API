import { posix } from 'node:path';
import { eObjeto } from './json.ts';
import { conferirReceita, type Receita } from './receita.ts';

// O que o agente do preparo entrega. Quem o confere por último é a plataforma, com este mesmo código.

/** Troca `de` por `para` em `arquivo`, do projeto, e o texto novo tem de aparecer em `pagina`, da aplicação. */
export interface MudancaDeTeste { arquivo: string; de: string; para: string; pagina: string }
/** `simulado`: o que o agente trocou por algo inventado, e por quê. O serviço das VMs mais antigas não o manda. */
export interface Entrega { receita: Receita; mudanca: MudancaDeTeste; simulado?: string }

/** Como terminou um pedido do preparo. */
export type DesfechoDoPreparo =
  | ({ tipo: 'receita' } & Entrega)
  | { tipo: 'pergunta'; pergunta: string }
  | { tipo: 'desistencia'; motivo: string; tentativas: string[] };

const LIMITE_DO_TEXTO_DA_MUDANCA = 500;
const LIMITE_DO_ARQUIVO = 500;
const LIMITE_DA_PAGINA = 2000;
/** Em caracteres, menos `tentativas`, que é a quantidade. */
export const LIMITES_DO_DESFECHO = { pergunta: 2000, motivo: 4000, tentativas: 30, tentativa: 1000, simulado: 500 } as const;

/** Confere tudo e devolve só os campos conhecidos. As falhas dizem o campo, e nunca citam o valor dele. */
export function conferirDesfecho(dados: unknown): DesfechoDoPreparo {
  if (!eObjeto(dados)) throw new Error('O desfecho do preparo deve ser um objeto.');
  if (dados.tipo === 'receita') return { tipo: 'receita', ...conferirEntrega(dados) };
  if (dados.tipo === 'pergunta') return { tipo: 'pergunta', pergunta: texto(dados.pergunta, 'pergunta', LIMITES_DO_DESFECHO.pergunta) };
  if (dados.tipo !== 'desistencia') throw new Error('O desfecho do preparo é de um tipo desconhecido.');
  const { tentativas } = dados;
  if (!Array.isArray(tentativas) || tentativas.length > LIMITES_DO_DESFECHO.tentativas) {
    throw new Error(`"tentativas" precisa ser uma lista de até ${LIMITES_DO_DESFECHO.tentativas} textos.`);
  }
  return {
    tipo: 'desistencia',
    motivo: texto(dados.motivo, 'motivo', LIMITES_DO_DESFECHO.motivo),
    tentativas: tentativas.map((tentativa, i) => texto(tentativa, `tentativas[${i}]`, LIMITES_DO_DESFECHO.tentativa)),
  };
}

export function conferirEntrega(dados: Record<string, unknown>): Entrega {
  const receita = conferirReceita(dados.receita);
  if (!eObjeto(dados.mudanca)) throw new Error('"mudanca" precisa ter "arquivo", "de", "para" e "pagina".');
  const { arquivo, de, para, pagina } = dados.mudanca as unknown as MudancaDeTeste;
  const mudanca = { arquivo, de, para, pagina };
  conferirMudanca(mudanca);
  // Em branco, é como não informar.
  const nada = dados.simulado === undefined || dados.simulado === null || (typeof dados.simulado === 'string' && !dados.simulado.trim());
  return { receita, mudanca, ...(!nada && { simulado: texto(dados.simulado, 'simulado', LIMITES_DO_DESFECHO.simulado) }) };
}

function texto(valor: unknown, campo: string, limite: number): string {
  // O banco não guarda o caractere nulo nem um texto malformado.
  if (typeof valor !== 'string' || !valor.trim() || valor.includes('\0') || !valor.isWellFormed()) throw new Error(`"${campo}" precisa ser um texto, e não pode ficar vazio.`);
  if (valor.length > limite) throw new Error(`"${campo}" passa de ${limite} caracteres. Resuma.`);
  return valor;
}

/** Lança se `mudanca`, que vem de um agente ou de um arquivo, não servir ou apontar para fora do projeto ou da aplicação. */
export function conferirMudanca({ arquivo, de, para, pagina }: MudancaDeTeste): void {
  const recusar = (motivo: string): never => { throw new Error(`Na mudança de teste, ${motivo}`); };
  const eTexto = (valor: unknown, limite: number) => typeof valor === 'string' && valor.trim() !== '' && valor.length <= limite && !valor.includes('\0') && valor.isWellFormed();
  const partes = eTexto(arquivo, LIMITE_DO_ARQUIVO) && !/[\\\x00-\x1f\x7f]/.test(arquivo) ? arquivo.split('/') : [];
  if (partes.length === 0 || partes.some((parte) => ['', '.', '..', '.git'].includes(parte.toLowerCase()))) {
    recusar('"arquivo" precisa ser o caminho de um arquivo do projeto, a partir da raiz dele.');
  }
  if (!eTexto(de, LIMITE_DO_TEXTO_DA_MUDANCA) || !eTexto(para, LIMITE_DO_TEXTO_DA_MUDANCA)) recusar(`"de" e "para" precisam ser textos de 1 a ${LIMITE_DO_TEXTO_DA_MUDANCA} caracteres.`);
  if (comparavel(de) === comparavel(para)) recusar('"de" e "para" precisam ser diferentes.');
  if (!eTexto(pagina, LIMITE_DA_PAGINA) || !/^\/(?![/\\])[^\\\x00-\x20\x7f]*$/.test(pagina) || /^\/_plataforma(\/|$)/.test(posix.normalize(pagina.replace(/[?#].*$/s, '')))) {
    recusar('"pagina" precisa ser um caminho da aplicação, como "/inicio".');
  }
}

// A página pode mostrar o texto com outros espaços, ou em maiúsculas pelo estilo dela.
export const comparavel = (texto: string) => texto.normalize('NFC').replace(/\s+/g, ' ').trim().toLowerCase();
export const contem = (texto: string, parte: string) => comparavel(texto).includes(comparavel(parte));
