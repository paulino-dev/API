import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { LinhasNumeradas } from './linhas-numeradas.ts';
import type { Anotacao, Tecnologia } from './protocolo.ts';

export const TIPOS = ['como-rodar', 'problema', 'dica'] as const;
/** Em caracteres, menos `tecnologias`, que é a quantidade. A plataforma recusa o que passar deles. */
export const LIMITES = { assunto: 120, texto: 4000, tecnologias: 10, nomeDaTecnologia: 60, versaoDaTecnologia: 30 } as const;

type SemNumero<A> = A extends Anotacao ? Omit<A, 'n'> : never;
export type NovaAnotacao = SemNumero<Anotacao>;

/** O que o agente aprende nesta VM, em anotacoes.jsonl, até a plataforma buscar. */
export class Anotacoes {
  private readonly linhas: LinhasNumeradas<Anotacao>;

  constructor(pasta: string) {
    this.linhas = new LinhasNumeradas(join(pasta, 'anotacoes.jsonl'), (anotacao) => !problemaDa(anotacao));
    try {
      mkdirSync(pasta, { recursive: true });
      this.linhas.ler();
    } catch (erro) {
      console.error(`As anotações anteriores não puderam ser lidas: ${(erro as Error).message}`);
    }
  }

  /** Vazia se ainda não puderem ser lidas. */
  get todas(): readonly Anotacao[] {
    try {
      return this.linhas.ler();
    } catch {
      return [];
    }
  }

  /** Lança se ela não servir, com o motivo para o agente, ou se não puder ser gravada. */
  acrescentar(nova: NovaAnotacao): Anotacao {
    const problema = problemaDa(nova);
    if (problema) throw new Error(problema);
    return this.linhas.acrescentar(semVazios(nova));
  }

  /** As primeiras com `n` maior que `n`. Ao menos uma, se houver. Lança se o arquivo não puder ser lido. */
  desde(n: number): Anotacao[] {
    return this.linhas.desde(n);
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
