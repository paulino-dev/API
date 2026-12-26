import type { AmbienteDaPublicacao } from './publicacao.ts';

interface ApoioDoAgente { nome: string; porta: number; caminhos?: string[] }

export interface ReceitaDoAgente {
  compilar?: string;
  desfazerBanco?: string;
  instrucoes: string;
  reiniciarQuando?: string; // com os sinais; sem eles, toda publicação reinicia
  sinais?: { percebida: string; aplicada: string; caiu: string };
  porta: number;
  prontidao: { caminho: string; status: number; limiteSegundos?: number }; // uma plataforma de antes não manda o limite
  apoio?: ApoioDoAgente[]; // os outros processos da aplicação
}

/** O que o projeto já tem cadastrado, e a receita precisa respeitar. */
export interface DadosDoPreparo { dadosFicticios: boolean; demonstracao: boolean }

// Na prova da receita não há conversa nem IA. No preparo, a receita ainda não existe: é o que o agente vai escrever.
type PorModo =
  | { modo: 'conversa' | 'prova'; receita: ReceitaDoAgente & AmbienteDaPublicacao['receita'] }
  | { modo: 'preparo'; preparo: DadosDoPreparo };

export type Configuracao = PorModo & {
  token: string;
  modelo: string;
  pastaDeDados: string;
  ambienteDoAgente: Record<string, string>; // o que o processo do SDK herda deste
  segredos: Record<string, string>; // os de teste, por nome: só para os comandos da receita
};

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
    ...lerModo(ambiente),
    modelo: exigir(ambiente, 'API_AGENTE_MODELO'),
    pastaDeDados: ambiente.API_AGENTE_DADOS || PASTA_DE_DADOS_PADRAO,
    ambienteDoAgente: Object.fromEntries(herdadas),
    segredos,
  };
}

function lerModo(ambiente: NodeJS.ProcessEnv): PorModo {
  const modo = ambiente.API_AGENTE_MODO || 'conversa';
  if (modo === 'preparo') return { modo, preparo: lerPreparo(exigir(ambiente, 'API_AGENTE_PREPARO')) };
  if (modo !== 'conversa' && modo !== 'prova') throw new Error('Variável de ambiente inválida: API_AGENTE_MODO');
  return { modo, receita: lerReceita(exigir(ambiente, 'API_AGENTE_RECEITA')) };
}

function lerPreparo(json: string): DadosDoPreparo {
  try {
    const { dadosFicticios, demonstracao } = JSON.parse(json) as Record<string, unknown>;
    if (typeof dadosFicticios === 'boolean' && typeof demonstracao === 'boolean') return { dadosFicticios, demonstracao };
  } catch {
    // A mensagem é a mesma, e não mostra o valor.
  }
  throw new Error('Variável de ambiente inválida: API_AGENTE_PREPARO');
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
    return {
      ...(receita.compilar !== undefined && { compilar: texto(receita.compilar) }),
      ...(receita.desfazerBanco !== undefined && { desfazerBanco: texto(receita.desfazerBanco) }),
      instrucoes: texto(receita.instrucoes),
      ...(receita.sinais !== undefined && {
        reiniciarQuando: expressao(receita.reiniciarQuando), sinais: lerSinais(receita.sinais as Record<string, unknown>),
      }),
      porta: inteiro(receita.porta),
      prontidao: {
        caminho: texto(prontidao.caminho), status: inteiro(prontidao.status),
        ...(prontidao.limiteSegundos !== undefined && { limiteSegundos: inteiro(prontidao.limiteSegundos) }),
      },
      ...(receita.apoio !== undefined && { apoio: lerApoio(receita.apoio) }),
    };
  } catch {
    // A mensagem original do JSON.parse mostraria um pedaço do valor.
    throw new Error('Variável de ambiente inválida: API_AGENTE_RECEITA');
  }
}

function lerSinais({ percebida, aplicada, caiu }: Record<string, unknown>) {
  return { percebida: expressao(percebida), aplicada: expressao(aplicada), caiu: expressao(caiu) };
}

function lerApoio(valor: unknown): ApoioDoAgente[] {
  return lista(valor).map((item) => {
    const { nome, porta, caminhos } = item as Record<string, unknown>;
    if (!/^[a-z0-9-]{1,20}$/.test(texto(nome))) throw new Error('nome inválido'); // vai para um comando
    return { nome: nome as string, porta: inteiro(porta), ...(caminhos !== undefined && { caminhos: lista(caminhos).map(texto) }) };
  });
}

function lista(valor: unknown): unknown[] {
  if (!Array.isArray(valor)) throw new Error('lista esperada');
  return valor;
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
