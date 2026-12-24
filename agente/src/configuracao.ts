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
  chave: string;
  token: string;
  modelo: string;
  tetoUsd: number;
  pastaDeDados: string;
  receita: ReceitaDoAgente & AmbienteDaPublicacao['receita'];
  ambienteDoAgente: Record<string, string>; // tudo o que o processo do SDK recebe
}

const PASTA_DE_DADOS_PADRAO = '/srv/agente-dados';

/** Tira a chave e o token de `ambiente`, para nenhum subprocesso os herdar. As falhas citam só o nome da variável. */
export function lerConfiguracao(ambiente: NodeJS.ProcessEnv): Configuracao {
  const retirar = (nome: string) => {
    const valor = exigir(ambiente, nome);
    delete ambiente[nome];
    return valor;
  };
  const chave = retirar('ANTHROPIC_API_KEY');
  const token = retirar('API_AGENTE_TOKEN');

  const tetoUsd = Number(exigir(ambiente, 'API_AGENTE_TETO_USD'));
  if (!Number.isFinite(tetoUsd) || tetoUsd <= 0) throw invalida('API_AGENTE_TETO_USD');

  const herdadas = Object.entries(ambiente).filter(
    (par): par is [string, string] =>
      par[1] !== undefined && (['PATH', 'HOME', 'LANG'].includes(par[0]) || par[0].startsWith('DOTNET_')),
  );
  return {
    chave,
    token,
    modelo: exigir(ambiente, 'API_AGENTE_MODELO'),
    tetoUsd,
    pastaDeDados: ambiente.API_AGENTE_DADOS || PASTA_DE_DADOS_PADRAO,
    receita: lerReceita(exigir(ambiente, 'API_AGENTE_RECEITA')),
    ambienteDoAgente: { ...Object.fromEntries(herdadas), ANTHROPIC_API_KEY: chave },
  };
}

function exigir(ambiente: NodeJS.ProcessEnv, nome: string): string {
  const valor = ambiente[nome];
  if (!valor) throw new Error(`Variável de ambiente obrigatória não informada: ${nome}`);
  return valor;
}

function invalida(nome: string): Error {
  return new Error(`Variável de ambiente inválida: ${nome}`);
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
    throw invalida('API_AGENTE_RECEITA');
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
