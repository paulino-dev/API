import { appendFileSync, mkdirSync, readFileSync, statSync, truncateSync } from 'node:fs';
import { join } from 'node:path';
import type { Anotacao, Tecnologia } from './protocolo.ts';

export const TIPOS = ['como-rodar', 'problema', 'dica'] as const;
/** Em caracteres, menos `tecnologias`, que é a quantidade. A plataforma recusa o que passar deles. */
export const LIMITES = { assunto: 120, texto: 4000, tecnologias: 10, nomeDaTecnologia: 60, versaoDaTecnologia: 30 } as const;

// A plataforma ignora uma resposta de mais de 1 MB. O que não couber vai na próxima busca.
const ANOTACOES_POR_VEZ = 50;
const BYTES_POR_VEZ = 512 * 1024;

type SemNumero<A> = A extends Anotacao ? Omit<A, 'n'> : never;
export type NovaAnotacao = SemNumero<Anotacao>;

/** O que o agente aprende nesta VM, em anotacoes.jsonl, até a plataforma buscar. */
export class Anotacoes {
  private lidas: Anotacao[] | undefined; // falta enquanto o arquivo não puder ser lido
  private readonly caminho: string;
  private tamanho = 0; // até onde o arquivo está inteiro, em bytes

  constructor(pasta: string) {
    this.caminho = join(pasta, 'anotacoes.jsonl');
    try {
      mkdirSync(pasta, { recursive: true });
      this.ler();
    } catch (erro) {
      console.error(`As anotações anteriores não puderam ser lidas: ${(erro as Error).message}`);
    }
  }

  /** Vazia se ainda não puderem ser lidas. */
  get todas(): readonly Anotacao[] {
    try {
      return this.ler();
    } catch {
      return [];
    }
  }

  /** Lança se ela não servir, com o motivo para o agente, ou se não puder ser gravada. */
  acrescentar(nova: NovaAnotacao): Anotacao {
    const problema = problemaDa(nova);
    if (problema) throw new Error(problema);
    // Sem saber o que há no arquivo, gravar poderia cortá-lo e repetir números: neste caso, lança.
    const todas = this.ler();
    const anotacao = { n: (todas.at(-1)?.n ?? 0) + 1, ...semVazios(nova) } as Anotacao;
    const linha = `${JSON.stringify(anotacao)}\n`;
    // Sobra de uma gravação que não terminou.
    if (existe(this.caminho) && statSync(this.caminho).size > this.tamanho) truncateSync(this.caminho, this.tamanho);
    appendFileSync(this.caminho, linha);
    this.tamanho += Buffer.byteLength(linha);
    todas.push(anotacao);
    return anotacao;
  }

  /** As primeiras com `n` maior que `n`. Ao menos uma, se houver. Lança se o arquivo não puder ser lido. */
  desde(n: number): Anotacao[] {
    const parte: Anotacao[] = [];
    let bytes = 0;
    for (const anotacao of this.ler()) {
      if (anotacao.n <= n) continue;
      bytes += Buffer.byteLength(JSON.stringify(anotacao));
      if (parte.length === ANOTACOES_POR_VEZ || (parte.length > 0 && bytes > BYTES_POR_VEZ)) break;
      parte.push(anotacao);
    }
    return parte;
  }

  /** Do disco, só até a primeira leitura que der certo. */
  private ler(): Anotacao[] {
    if (this.lidas) return this.lidas;
    const conteudo = existe(this.caminho) ? readFileSync(this.caminho) : Buffer.alloc(0);
    const lidas: Anotacao[] = [];
    this.tamanho = conteudo.lastIndexOf('\n') + 1;
    for (const linha of conteudo.toString('utf8', 0, this.tamanho).split('\n')) {
      if (!linha) continue;
      const anotacao = lerLinha(linha);
      if (anotacao && anotacao.n > (lidas.at(-1)?.n ?? 0)) lidas.push(anotacao);
      else console.error('Linha inválida em anotacoes.jsonl ignorada.');
    }
    return (this.lidas = lidas);
  }
}

/** Lança quando não dá para saber: `existsSync` diria que não. */
const existe = (caminho: string) => statSync(caminho, { throwIfNoEntry: false }) !== undefined;

/** O arquivo é do mesmo usuário que o agente: pode ter sido mexido. */
function lerLinha(linha: string): Anotacao | undefined {
  try {
    const anotacao = JSON.parse(linha) as Anotacao;
    return Number.isSafeInteger(anotacao.n) && !problemaDa(anotacao) ? anotacao : undefined;
  } catch {
    return undefined;
  }
}

function problemaDa(nova: NovaAnotacao): string | undefined {
  const assunto = problemaDoTexto('O assunto', nova.assunto, LIMITES.assunto);
  if (assunto) return assunto;
  if (nova.sobre === 'produto') return problemaDoTexto('O texto', nova.texto, LIMITES.texto);
  if (nova.sobre !== 'tecnico' || !TIPOS.includes(nova.tipo)) return `O tipo precisa ser um destes: ${TIPOS.join(', ')}.`;
  const { tecnologias, funcionou, naoFuncionou } = nova;
  if (!Array.isArray(tecnologias) || tecnologias.length === 0 || tecnologias.length > LIMITES.tecnologias) {
    return `Informe de 1 a ${LIMITES.tecnologias} tecnologias.`;
  }
  for (const { nome, versao } of tecnologias) {
    const problema = problemaDoTexto('O nome da tecnologia', nome, LIMITES.nomeDaTecnologia)
      ?? (versao ? problemaDoTexto('A versão da tecnologia', versao, LIMITES.versaoDaTecnologia) : undefined);
    if (problema) return problema;
  }
  return problemaDoTexto('O que funcionou', funcionou, LIMITES.texto)
    ?? (naoFuncionou ? problemaDoTexto('O que não funcionou', naoFuncionou, LIMITES.texto) : undefined);
}

function problemaDoTexto(qual: string, valor: unknown, limite: number): string | undefined {
  if (typeof valor !== 'string' || !valor.trim()) return `${qual} não pode ficar vazio.`;
  const { length } = valor.normalize('NFC'); // como a plataforma mede
  return length > limite ? `${qual} tem ${length} caracteres, e o máximo é ${limite}. Resuma e anote de novo.` : undefined;
}

function semVazios(nova: NovaAnotacao): NovaAnotacao {
  if (nova.sobre === 'produto') return nova;
  const { naoFuncionou, tecnologias, ...resto } = nova;
  return {
    ...resto,
    tecnologias: tecnologias.map(({ nome, versao }): Tecnologia => ({ nome, ...(versao && { versao }) })),
    ...(naoFuncionou && { naoFuncionou }),
  };
}
