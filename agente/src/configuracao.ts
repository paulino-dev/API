import type { AmbienteDaPublicacao } from './publicacao.ts';

export interface ReceitaDoAgente {
  compilar: string;
  reiniciarQuando: string;
  desfazerBanco: string;
  instrucoes: string;
  sinais: { percebida: string; aplicada: string; caiu: string };
  porta: number;
  prontidao: { caminho: string; status: number };
}

export interface Configuracao {
  token: string;
  modelo: string;
  pastaDeDados: string;
  receita: ReceitaDoAgente & AmbienteDaPublicacao['receita'];
  ambienteDoAgente: Record<string, string>; // o que o processo do SDK herda deste
  segredos: Record<string, string>; // os de teste, por nome: só para os comandos da receita
}

const PASTA_DE_DADOS_PADRAO = '/srv/agente-dados';
/** Cada segredo de teste do projeto vem numa variável, com este começo e o nome dele. */
export const PREFIXO_DOS_SEGREDOS = 'API_AGENTE_SEGREDO_';

/** Tira o token e os segredos de teste de `ambiente`, para nenhum subprocesso os herdar. As falhas citam só o nome da variável. */
export function lerConfiguracao(ambiente: NodeJS.ProcessEnv): Configuracao {
  const token = exigir(ambiente, 'API_AGENTE_TOKEN');
  delete ambiente.API_AGENTE_TOKEN;
  const segredos: Record<string, string> = {};
  for (const [nome, valor] of Object.entries(ambiente)) {
    if (!nome.startsWith(PREFIXO_DOS_SEGREDOS) || valor === undefined) continue;
    segredos[nome.slice(PREFIXO_DOS_SEGREDOS.length)] = valor;
    delete ambiente[nome];
  }

  const herdadas = Object.entries(ambiente).filter(
    (par): par is [string, string] =>
      par[1] !== undefined && (['PATH', 'HOME', 'LANG'].includes(par[0]) || par[0].startsWith('DOTNET_')),
  );
  return {
    token,
    modelo: exigir(ambiente, 'API_AGENTE_MODELO'),
    pastaDeDados: ambiente.API_AGENTE_DADOS || PASTA_DE_DADOS_PADRAO,
    receita: lerReceita(exigir(ambiente, 'API_AGENTE_RECEITA')),
    ambienteDoAgente: Object.fromEntries(herdadas),
    segredos,
  };
}

function exigir(ambiente: NodeJS.ProcessEnv, nome: string): string {
  const valor = ambiente[nome];
  if (!valor) throw new Error(`Variável de ambiente obrigatória não informada: ${nome}`);
  return valor;
}

function lerReceita(json: string): ReceitaDoAgente {
  try {
    const receita = JSON.parse(json) as Record<string, unknown>;
    const prontidao = receita.prontidao as Record<string, unknown>;
    const sinais = receita.sinais as Record<string, unknown>;
    return {
      compilar: texto(receita.compilar),
      reiniciarQuando: expressao(receita.reiniciarQuando),
      desfazerBanco: texto(receita.desfazerBanco),
      instrucoes: texto(receita.instrucoes),
      sinais: {
        percebida: expressao(sinais.percebida),
        aplicada: expressao(sinais.aplicada),
        caiu: expressao(sinais.caiu),
      },
      porta: inteiro(receita.porta),
      prontidao: { caminho: texto(prontidao.caminho), status: inteiro(prontidao.status) },
    };
  } catch {
    // A mensagem original do JSON.parse mostraria um pedaço do valor.
    throw new Error('Variável de ambiente inválida: API_AGENTE_RECEITA');
  }
}

function texto(valor: unknown): string {
  if (typeof valor !== 'string' || !valor) throw new Error('texto esperado');
  return valor;
}

function expressao(valor: unknown): string {
  const padrao = texto(valor);
  new RegExp(padrao); // lança se for inválida
  return padrao;
}

function inteiro(valor: unknown): number {
  if (!Number.isInteger(valor)) throw new Error('inteiro esperado');
  return valor as number;
}
