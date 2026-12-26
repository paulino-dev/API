import type { Tecnologia } from './conhecimento.js';

export type Proximidade = 'mesma-versao' | 'outra-versao' | 'outra-tecnologia'; // sem versão de um dos lados, conta como outra

const SINONIMOS: Record<string, string> = { postgres: 'postgresql', dotnet: 'net' };

/** Uma mesma tecnologia tem um nome só: ".NET 10" e "dotnet", ou "Node.js" e "node". O `+` e o `#` separam C, C++ e C#. */
export function lerTecnologia({ nome, versao }: Tecnologia): { chave: string; principal?: string } {
  const [, semVersao = nome, noNome] = /^(.*\S)\s+v?(\d[\w.]*)$/i.exec(nome.trim()) ?? [];
  const limpo = semVersao.normalize('NFKD').toLowerCase().replace(/[^\p{L}\p{N}+#]/gu, '').replace(/(?<=..)js$/, '');
  const principal = /\d+/.exec(versao ?? noNome ?? '')?.[0];
  const chave = Object.hasOwn(SINONIMOS, limpo) ? SINONIMOS[limpo]! : limpo;
  return { chave: chave || nome, ...(principal !== undefined && { principal }) };
}

/** Quantas tecnologias da anotação o projeto também usa, na mesma versão principal e em qualquer uma. */
export function medidorDe(doProjeto: Tecnologia[]): (daAnotacao: Tecnologia[]) => { iguais: number; parecidas: number; proximidade: Proximidade } {
  const versoes = new Map<string, Set<string | undefined>>();
  for (const { chave, principal } of doProjeto.map(lerTecnologia)) versoes.set(chave, (versoes.get(chave) ?? new Set()).add(principal));
  return (daAnotacao) => {
    const comuns = daAnotacao.map(lerTecnologia).filter(({ chave }) => versoes.has(chave));
    const iguais = comuns.filter(({ chave, principal }) => principal !== undefined && versoes.get(chave)!.has(principal)).length;
    return { iguais, parecidas: comuns.length, proximidade: iguais > 0 ? 'mesma-versao' : comuns.length > 0 ? 'outra-versao' : 'outra-tecnologia' };
  };
}
