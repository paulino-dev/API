import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { parseEnv } from 'node:util';
import { conectar, type Banco } from '../../src/banco/banco.js';
import type { Sessoes } from '../../src/usuarios/sessoes.js';

export interface EsquemaDeTeste {
  url: string;                        // abrirBanco(url) trabalha só dentro do esquema
  apagar(): Promise<void>;            // feche o banco antes
}

/** Um esquema vazio no banco da plataforma: cada arquivo de teste cria o seu e o apaga no fim. */
export async function criarEsquemaDeTeste(): Promise<EsquemaDeTeste> {
  const esquema = `teste_${randomBytes(6).toString('hex')}`;
  const principal = lerUrl();
  await executar(principal, `CREATE SCHEMA ${esquema}`);
  const url = new URL(principal);
  url.searchParams.set('options', `-c search_path=${esquema}`);
  return { url: url.href, apagar: () => executar(principal, `DROP SCHEMA ${esquema} CASCADE`) };
}

/** Uma sessão sem passar pelo login, que custa caro. */
export async function abrirSessao(banco: Banco, sessoes: Sessoes, usuarioId: string): Promise<string> {
  const [linha] = await banco.consultar<{ resumo: string }>(
    'SELECT resumo_da_senha AS resumo FROM usuarios WHERE id = $1', [usuarioId],
  );
  return (await sessoes.abrir(usuarioId, linha!.resumo))!;
}

async function executar(url: string, sql: string): Promise<void> {
  const conexao = await conectar(url);
  try {
    await conexao.query(sql);
  } finally {
    await conexao.end();
  }
}

// As mensagens não mostram a URL, que contém a senha.
function lerUrl(): string {
  const url = process.env.API_BANCO || lerDoArquivo();
  if (!url || !URL.canParse(url)) {
    throw new Error('Os testes do banco precisam de uma API_BANCO válida, no ambiente ou no .env. Veja .env.exemplo.');
  }
  return url;
}

function lerDoArquivo(): string | undefined {
  try {
    return parseEnv(readFileSync(new URL('../../.env', import.meta.url), 'utf8')).API_BANCO;
  } catch (erro) {
    if ((erro as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw erro;
  }
}
