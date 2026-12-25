import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';

export interface Banco {
  consultar<T>(sql: string, parametros?: unknown[]): Promise<T[]>;
  transacao<T>(tarefa: (banco: Banco) => Promise<T>): Promise<T>; // desfeita se a tarefa lançar
  fechar(): Promise<void>;
}

/** O banco não respondeu: não é culpa do pedido, que pode ser repetido depois. */
export class ErroDoBanco extends Error {
  constructor(causa: unknown) {
    super(`O banco da plataforma está fora do ar: ${causa instanceof Error ? causa.message : String(causa)}`, { cause: causa });
  }
}

const PASTA_DE_MIGRACOES = fileURLToPath(new URL('./migracoes', import.meta.url));
const COMANDO_QUE_SOBE = 'docker compose -f infra/compose.yaml up -d';
const PRAZO_DE_CONEXAO_MS = 10_000;
const PRAZO_DA_CONSULTA_MS = 10_000; // um banco travado não pode prender os pedidos
// Conexão, falta de recursos e intervenção do operador, como a parada e a subida: https://www.postgresql.org/docs/current/errcodes-appendix.html
const CLASSES_DE_FORA_DO_AR = /^(08|53|57)/;
const TRAVA_DAS_MIGRACOES = 5471; // um número qualquer, igual em todas as subidas

/** Conecta e aplica as migrações que faltam. */
export async function abrirBanco(url: string, pastaDeMigracoes = PASTA_DE_MIGRACOES): Promise<Banco> {
  await migrar(url, pastaDeMigracoes);
  const conexoes = new pg.Pool({
    connectionString: url, connectionTimeoutMillis: PRAZO_DE_CONEXAO_MS, query_timeout: PRAZO_DA_CONSULTA_MS,
  });
  // Sem quem ouça, a queda de uma conexão parada derrubaria a plataforma. A próxima consulta abre outra.
  conexoes.on('error', (erro) => console.warn(`Aviso: uma conexão com o banco caiu. ${erro.message}`));
  return {
    consultar: (sql, parametros) => consultar(conexoes, sql, parametros),
    transacao: (tarefa) => emTransacao(conexoes, tarefa),
    fechar: () => conexoes.end(),
  };
}

/** Uma conexão avulsa; quem chama a encerra. Nenhuma mensagem de erro mostra a URL, que contém a senha. */
export async function conectar(url: string): Promise<pg.Client> {
  if (!URL.canParse(url)) throw new Error('API_BANCO inválida: informe o endereço completo, como em .env.exemplo.');
  const conexao = new pg.Client({ connectionString: url, connectionTimeoutMillis: PRAZO_DE_CONEXAO_MS });
  conexao.on('error', ignorarQueda);
  try {
    await conexao.connect();
  } catch (erro) {
    if ((erro as NodeJS.ErrnoException).code !== 'ECONNREFUSED') throw erro;
    throw new Error(`O banco da plataforma não está no ar. Suba-o com: ${COMANDO_QUE_SOBE}`);
  }
  return conexao;
}

// A consulta em andamento, ou a seguinte, já falha com o motivo.
function ignorarQueda(): void {}

async function migrar(url: string, pasta: string): Promise<void> {
  const conexao = await conectar(url);
  try {
    // Outra subida ao mesmo tempo espera aqui. A trava é da conexão: some com ela, mesmo numa falha.
    await conexao.query('SELECT pg_advisory_lock($1)', [TRAVA_DAS_MIGRACOES]);
    await conexao.query(
      'CREATE TABLE IF NOT EXISTS migracoes (nome text PRIMARY KEY, aplicada_em timestamptz NOT NULL DEFAULT now())',
    );
    const { rows } = await conexao.query<{ nome: string }>('SELECT nome FROM migracoes');
    const aplicadas = new Set(rows.map(({ nome }) => nome));
    const faltam = readdirSync(pasta).filter((nome) => nome.endsWith('.sql') && !aplicadas.has(nome)).sort();
    for (const nome of faltam) await aplicar(conexao, nome, readFileSync(join(pasta, nome), 'utf8'));
  } finally {
    await conexao.end();
  }
}

async function aplicar(conexao: pg.Client, nome: string, sql: string): Promise<void> {
  try {
    await conexao.query('BEGIN');
    await conexao.query(sql);
    await conexao.query('INSERT INTO migracoes (nome) VALUES ($1)', [nome]);
    await conexao.query('COMMIT');
  } catch (erro) {
    // Sem ROLLBACK: a conexão se encerra em seguida, e o banco desfaz o que não foi confirmado.
    throw new Error(`A migração ${nome} falhou: ${(erro as Error).message}`, { cause: erro });
  }
}

async function consultar<T>(conexao: pg.Pool | pg.PoolClient, sql: string, parametros?: unknown[]): Promise<T[]> {
  return (await conexao.query(sql, parametros).catch(explicarFalha)).rows as T[];
}

/** Só o que o próprio banco recusou, como uma repetição, continua com o erro dele. */
function explicarFalha(erro: unknown): never {
  const recusado = erro instanceof pg.DatabaseError && !CLASSES_DE_FORA_DO_AR.test(erro.code ?? '');
  throw recusado ? erro : new ErroDoBanco(erro);
}

async function emTransacao<T>(conexoes: pg.Pool, tarefa: (banco: Banco) => Promise<T>): Promise<T> {
  const conexao = await conexoes.connect().catch(explicarFalha);
  conexao.on('error', ignorarQueda);
  let perdida = false;
  try {
    await conexao.query('BEGIN').catch(explicarFalha);
    const resultado = await tarefa({
      consultar: (sql, parametros) => consultar(conexao, sql, parametros),
      transacao: async () => {
        throw new Error('Uma transação não pode ser aberta dentro de outra.');
      },
      fechar: async () => {
        throw new Error('O banco não pode ser fechado dentro de uma transação.');
      },
    });
    // Depois de uma consulta que falhou, o COMMIT não dá erro: o banco desfaz tudo e responde ROLLBACK.
    const { command } = await conexao.query('COMMIT').catch(explicarFalha);
    if (command !== 'COMMIT') throw new Error('A transação foi desfeita, porque uma das consultas falhou.');
    return resultado;
  } catch (erro) {
    await conexao.query('ROLLBACK').catch(() => {
      perdida = true;
    });
    throw erro;
  } finally {
    conexao.off('error', ignorarQueda);
    conexao.release(perdida); // a perdida é descartada, e não volta para as livres
  }
}
