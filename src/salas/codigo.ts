import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, rename, rm } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import type { Executor, Resultado } from '../comando.js';
import type { Projeto } from '../projetos/projetos.js';

export interface CodigoObtido { arquivoTar: string; commit: string }

// Nome da pasta na raiz do pacote.
const PASTA_DO_PROJETO = 'projeto';

// Duas chamadas ao mesmo tempo para o mesmo projeto disputariam o cache e o pacote: quem chama enfileira.
export async function obterCodigo(
  executor: Executor,
  projeto: Projeto,
  token: string,
  pastaDeDados: string,
): Promise<CodigoObtido> {
  const { git, gitNaRede, executar } = criarComandos(executor, token);
  const repositorios = resolve(pastaDeDados, 'repos');
  const temporarios = resolve(pastaDeDados, 'tmp');
  await mkdir(repositorios, { recursive: true });
  await mkdir(temporarios, { recursive: true });

  const cache = join(repositorios, `${projeto.id}.git`);
  const trabalho = await mkdtemp(join(temporarios, `${projeto.id}-`));
  try {
    if (existsSync(cache)) {
      // O endereço pode ter mudado na configuração desde o primeiro clone.
      await git('-C', cache, 'remote', 'set-url', 'origin', projeto.repositorio);
      await gitNaRede('-C', cache, 'fetch', 'origin', '+refs/heads/*:refs/heads/*', '--prune');
    } else {
      // Só vira cache depois de completo: um clone interrompido não pode ser reaproveitado.
      const novo = join(trabalho, 'cache.git');
      await gitNaRede('clone', '--bare', projeto.repositorio, novo);
      await rename(novo, cache);
    }

    const branches = await git('-C', cache, 'for-each-ref', '--format=%(refname)', 'refs/heads');
    if (!branches.split('\n').includes(`refs/heads/${projeto.branch}`)) {
      throw new Error(`A branch '${projeto.branch}' não existe no repositório.`);
    }

    const copia = join(trabalho, PASTA_DO_PROJETO);
    await git('clone', `--branch=${projeto.branch}`, '--single-branch', cache, copia);
    await git('-C', copia, 'remote', 'remove', 'origin');
    const commit = (await git('-C', copia, 'rev-parse', 'HEAD')).trim();

    const pacote = join(trabalho, 'pacote.tar.gz');
    await executar('tar', ['-czf', pacote, '-C', trabalho, PASTA_DO_PROJETO]);
    const arquivoTar = join(temporarios, `${projeto.id}-${commit}.tar.gz`);
    await rename(pacote, arquivoTar);
    return { arquivoTar, commit };
  } finally {
    await rm(trabalho, { recursive: true, force: true });
  }
}

function criarComandos(executor: Executor, token: string) {
  const tokenCodificado = Buffer.from(`x-access-token:${token}`).toString('base64');

  // Sem isto, um token recusado faria o git usar as credenciais pessoais de quem roda a plataforma
  // ou esperar por uma senha.
  const semCredenciais: [string, string][] = [['credential.helper', '']];
  const deRede: [string, string][] = [
    ...semCredenciais,
    // Desiste de uma transferência parada: menos de 1000 bytes/s durante 60 s.
    ['http.lowSpeedLimit', '1000'],
    ['http.lowSpeedTime', '60'],
  ];
  if (token) deRede.push(['http.extraHeader', `Authorization: Basic ${tokenCodificado}`]);

  function ocultarToken(texto: string): string {
    if (!token) return texto;
    return texto.replaceAll(tokenCodificado, '***').replaceAll(token, '***');
  }

  function exigir(resultado: Resultado, comando: string): string {
    if (resultado.codigo === 0) return resultado.saida;
    const detalhe = resultado.erro.trim() || resultado.saida.trim() || `código ${resultado.codigo}`;
    throw new Error(ocultarToken(`Falha ao obter o código (${comando}): ${detalhe}`));
  }

  async function executar(programa: string, argumentos: string[]): Promise<string> {
    return exigir(await executor(programa, argumentos), [programa, ...argumentos].join(' '));
  }

  // A configuração vai pelo ambiente porque os argumentos do git ficam visíveis no `ps`.
  async function executarGit(configuracoes: [string, string][], argumentos: string[]): Promise<string> {
    const ambiente: Record<string, string> = {
      GIT_TERMINAL_PROMPT: '0',
      GIT_ASKPASS: '',
      GIT_CONFIG_COUNT: String(configuracoes.length),
    };
    for (const [i, [chave, valor]] of configuracoes.entries()) {
      ambiente[`GIT_CONFIG_KEY_${i}`] = chave;
      ambiente[`GIT_CONFIG_VALUE_${i}`] = valor;
    }
    const resultado = await executor('git', argumentos, ambiente);
    return exigir(resultado, ['git', ...argumentos].join(' '));
  }

  return {
    executar,
    git: (...argumentos: string[]) => executarGit(semCredenciais, argumentos),
    gitNaRede: (...argumentos: string[]) => executarGit(deRede, argumentos),
  };
}
