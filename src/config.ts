import type { Prazos } from './salas/ciclo-de-vida.js';
import type { Limites } from './salas/salas.js';
import { TETO_MAXIMO_USD } from './teto.js';

export interface Configuracao {
  porta: number;
  primeiroAdministrador: { email?: string; senha?: string }; // só usado enquanto não há nenhum usuário
  banco: string;                      // URL do PostgreSQL, com a senha
  pastaDeDados: string;
  limites: Limites;
  prazos: Prazos;
  preparo: { tetoUsd: number; horas: number }; // de cada preparo de projeto; o teto pode ser outro no projeto
}

const PORTA_PADRAO = 8080;
const PASTA_DE_DADOS_PADRAO = './dados';
const SALAS_ATIVAS_PADRAO = 3;
const SALAS_NO_TOTAL_PADRAO = 8;
const PAUSA_APOS_MIN_PADRAO = 30;
const ENCERRAR_APOS_DIAS_PADRAO = 7;
const TETO_DO_PREPARO_USD_PADRAO = 10;
const HORAS_DO_PREPARO_PADRAO = 2;
const MAXIMO_DE_HORAS = 24;

/** Os projetos e as chaves deles ficam no banco. */
export function carregarConfiguracao(ambiente: NodeJS.ProcessEnv): Configuracao {
  return {
    porta: lerPorta(ambiente.API_PORTA),
    primeiroAdministrador: { email: ambiente.API_USUARIO, senha: ambiente.API_SENHA },
    banco: exigirVariavel(ambiente, 'API_BANCO'),
    pastaDeDados: ambiente.API_DADOS || PASTA_DE_DADOS_PADRAO,
    limites: {
      ativas: lerQuantidade(ambiente, 'API_SALAS_ATIVAS', SALAS_ATIVAS_PADRAO),
      total: lerQuantidade(ambiente, 'API_SALAS_TOTAL', SALAS_NO_TOTAL_PADRAO),
    },
    prazos: {
      pausaAposMin: lerQuantidade(ambiente, 'API_PAUSA_APOS_MIN', PAUSA_APOS_MIN_PADRAO),
      encerrarAposDias: lerQuantidade(ambiente, 'API_ENCERRAR_APOS_DIAS', ENCERRAR_APOS_DIAS_PADRAO),
    },
    preparo: {
      tetoUsd: lerQuantidade(ambiente, 'API_PREPARO_TETO_USD', TETO_DO_PREPARO_USD_PADRAO, TETO_MAXIMO_USD),
      horas: lerQuantidade(ambiente, 'API_PREPARO_HORAS', HORAS_DO_PREPARO_PADRAO, MAXIMO_DE_HORAS),
    },
  };
}

export function exigirVariavel(ambiente: NodeJS.ProcessEnv, nome: string): string {
  const valor = ambiente[nome];
  if (!valor) throw new Error(`Variável de ambiente obrigatória não informada: ${nome}`);
  return valor;
}

function lerQuantidade(ambiente: NodeJS.ProcessEnv, nome: string, padrao: number, maximo = Number.MAX_SAFE_INTEGER): number {
  const valor = ambiente[nome];
  if (!valor) return padrao;
  const quantidade = Number(valor);
  if (!/^\d+$/.test(valor) || quantidade < 1 || quantidade > maximo) {
    const faixa = maximo === Number.MAX_SAFE_INTEGER ? 'a partir de 1' : `de 1 a ${maximo}`;
    throw new Error(`${nome} inválida: "${valor}". Informe um número inteiro ${faixa}.`);
  }
  return quantidade;
}

function lerPorta(valor: string | undefined): number {
  if (!valor) return PORTA_PADRAO;
  const porta = Number(valor);
  if (!/^\d+$/.test(valor) || porta < 1 || porta > 65535) {
    throw new Error(`API_PORTA inválida: "${valor}". Informe um número inteiro de 1 a 65535.`);
  }
  return porta;
}
