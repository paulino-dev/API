import { randomBytes } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, rename, rm } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import type { Executor, Resultado } from '../comando.js';
import { criarGit } from '../github/git.js';
import type { Projeto } from '../projetos/projetos.js';

/** O cache do repositório, sem uma cópia dos arquivos. */
const caminhoDoCache = (pastaDeDados: string, projetoId: string) => join(resolve(pastaDeDados, 'repos'), `${projetoId}.git`);

export interface CodigoObtido { arquivoTar: string; commit: string }

// Nome da pasta na raiz do pacote.
const PASTA_DO_PROJETO = 'projeto';
// As branches das salas são da plataforma para o GitHub: de volta, iriam parar nas salas seguintes. Quem baixa da
// primeira vez também é o `fetch`, porque o `clone` ignora a exclusão.
const BAIXAR = ['fetch', 'origin', '+refs/heads/*:refs/heads/*', '^refs/heads/sala/*', '--prune'];

// Duas chamadas ao mesmo tempo para o mesmo projeto disputariam o cache: quem chama enfileira.
export async function obterCodigo(
  executor: Executor,
  projeto: Projeto,
  token: string,
  pastaDeDados: string,
): Promise<CodigoObtido> {
  const { git, gitNaRede, executar } = criarComandos(executor, token);
  const temporarios = resolve(pastaDeDados, 'tmp');
  const cache = caminhoDoCache(pastaDeDados, projeto.id);
  await mkdir(dirname(cache), { recursive: true });
  await mkdir(temporarios, { recursive: true });

  const trabalho = await mkdtemp(join(temporarios, `${projeto.id}-`));
  try {
    if (existsSync(cache)) {
      // O endereço pode ter mudado na configuração desde o primeiro download.
      await git('-C', cache, 'remote', 'set-url', 'origin', projeto.repositorio);
      await removerBranchesDasSalas(git, cache);
      await gitNaRede('-C', cache, ...BAIXAR);
    } else {
      // Só vira cache depois de completo: um download interrompido não pode ser reaproveitado.
      const novo = join(trabalho, 'cache.git');
      await git('init', '-q', '--bare', novo);
      await git('-C', novo, 'config', 'remote.origin.url', projeto.repositorio);
      await gitNaRede('-C', novo, ...BAIXAR);
      await rename(novo, cache);
    }

    const branches = await git('-C', cache, 'for-each-ref', '--format=%(refname)', 'refs/heads');
    if (!branches.split('\n').includes(`refs/heads/${projeto.branch}`)) {
      throw new Error(`A branch '${projeto.branch}' não existe no repositório.`);
    }

    const copia = join(trabalho, PASTA_DO_PROJETO);
    // `--no-local`: copiando a pasta, o git levaria à VM tudo o que o cache tem, até o que já saiu do GitHub.
    await git('clone', '--no-local', `--branch=${projeto.branch}`, '--single-branch', cache, copia);
    await git('-C', copia, 'remote', 'remove', 'origin');
    const commit = (await git('-C', copia, 'rev-parse', 'HEAD')).trim();

    const pacote = join(trabalho, 'pacote.tar.gz');
    await executar('tar', ['-czf', pacote, '-C', trabalho, PASTA_DO_PROJETO]);
    // Quem pediu apaga o pacote depois de usá-lo, e outro pode estar usando o do mesmo commit.
    const arquivoTar = join(temporarios, `${projeto.id}-${commit}-${randomBytes(4).toString('hex')}.tar.gz`);
    await rename(pacote, arquivoTar);
    return { arquivoTar, commit };
  } finally {
    await rm(trabalho, { recursive: true, force: true });
  }
}

const FORMATO_DO_COMMIT = /^[0-9a-f]{40}$/;
const ARQUIVOS_ALTERADOS = 50;
const PRAZO_DA_COMPARACAO_MS = 5000;

/** O que mudou no repositório entre os dois, segundo o cache; `undefined` se ele não tiver um deles. */
export async function arquivosAlterados(
  executor: Executor, projetoId: string, pastaDeDados: string, de: string, ate: string,
): Promise<{ arquivos: string[]; total: number } | undefined> {
  if (![de, ate].every((commit) => FORMATO_DO_COMMIT.test(commit))) return undefined;
  const { git } = criarGit((programa, argumentos, ambiente) => executor(programa, argumentos, ambiente, PRAZO_DA_COMPARACAO_MS), '');
  const { codigo, saida } = await git('-C', caminhoDoCache(pastaDeDados, projetoId), 'diff', '--name-only', '--no-renames', '-z', de, ate, '--');
  if (codigo !== 0) return undefined;
  const arquivos = saida.split('\0').filter(Boolean);
  return { arquivos: arquivos.slice(0, ARQUIVOS_ALTERADOS), total: arquivos.length };
}

async function removerBranchesDasSalas(git: (...argumentos: string[]) => Promise<string>, cache: string): Promise<void> {
  const refs = await git('-C', cache, 'for-each-ref', '--format=%(refname)', 'refs/heads/sala/');
  for (const ref of refs.split('\n').filter(Boolean)) await git('-C', cache, 'update-ref', '-d', ref);
}

function criarComandos(executor: Executor, token: string) {
  const { git, gitNaRede, ocultarChave } = criarGit(executor, token, [
    // Uma sala aberta parte de um commit que pode sair de todas as branches: a limpeza automática não o apaga.
    ['gc.pruneExpire', 'never'],
  ]);

  function exigir(resultado: Resultado, comando: string[]): string {
    if (resultado.codigo === 0) return resultado.saida;
    const detalhe = resultado.erro.trim() || resultado.saida.trim() || `código ${resultado.codigo}`;
    throw new Error(ocultarChave(`Falha ao obter o código (${comando.join(' ')}): ${detalhe}`));
  }

  return {
    executar: async (programa: string, argumentos: string[]) =>
      exigir(await executor(programa, argumentos), [programa, ...argumentos]),
    git: async (...argumentos: string[]) => exigir(await git(...argumentos), ['git', ...argumentos]),
    gitNaRede: async (...argumentos: string[]) => exigir(await gitNaRede(...argumentos), ['git', ...argumentos]),
  };
}
