import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, open, readdir, rm } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import type { Executor } from '../comando.js';
import type { Projeto } from '../projetos/projetos.js';
import { eIdDeSala } from '../salas/configuracao-da-sala.js';
import { ErroDeEnvio, grandeDemais, LIMITE_EM_BYTES } from './erro-de-envio.js';
import { criarGit } from './git.js';
import { CONFIGURACAO, conter, eDoConteudo, exigir, passouDoLimite, Quarentena } from './quarentena.js';
import { limparCausa, recusarSegredos } from './segredos.js';

export { ErroDeEnvio };

/** Roda na VM, na pasta do projeto: o que foi publicado desde que a sala abriu. */
export const BUNDLE = 'git -c core.fsmonitor=false bundle create - HEAD ^refs/sala/origem';
/** Do nome das pastas em `<dados>/tmp`. Uma queda da plataforma pode deixá-las: na subida, todas podem ser apagadas. */
export const PREFIXO_DO_ENVIO = 'envio-';

export interface Envio {
  projeto: Projeto;
  salaId: string;
  origem: string; // o commit em que a sala abriu, conhecido pela plataforma
  bundle?: string; // caminho do arquivo; sem ele, a branch volta à origem
  segredos: string[];
}

const PRAZO_DO_PUSH_MS = 120_000;
const PRAZO_DA_CONSULTA_MS = 60_000;
const INICIO_DO_BUNDLE = '# v2 git bundle\n';
const RECEBIDA = 'refs/heads/recebida';

/**
 * Faz a branch `sala/<id>` ser igual ao código publicado na sala. O bundle vem da VM: é conferido num repositório à
 * parte, e nada dele é executado. Só lança `ErroDeEnvio`. Dois envios da mesma sala não podem se cruzar: quem chama
 * enfileira.
 */
export async function enviarBranch(
  executor: Executor,
  { projeto, salaId, origem, bundle, segredos }: Envio,
  chave: string,
  pastaDeDados: string,
): Promise<{ commit: string }> {
  if (!eIdDeSala(salaId)) throw new ErroDeEnvio('O id de sala é inválido.', true);
  if (!/^[0-9a-f]{40}$/.test(origem)) throw new ErroDeEnvio('O commit em que a sala abriu é inválido.', true);
  const temporarios = resolve(pastaDeDados, 'tmp');
  const { gitNaRede, ocultarChave } = criarGit(conter(executor, PRAZO_DO_PUSH_MS), chave, CONFIGURACAO);
  let pasta: string | undefined;
  try {
    if (bundle) await conferirArquivo(bundle);
    const cache = resolve(pastaDeDados, 'repos', `${projeto.id}.git`);
    if (!existsSync(cache)) throw semOrigem();
    await mkdir(temporarios, { recursive: true });
    pasta = await mkdtemp(join(temporarios, PREFIXO_DO_ENVIO));
    const quarentena = new Quarentena(executor, pasta);
    await quarentena.criar(join(cache, 'objects'));
    if (!(await quarentena.tem(origem))) throw semOrigem();

    const commits = bundle ? await receber(quarentena, resolve(bundle), origem) : [];
    await recusarSegredos(quarentena, origem, commits, segredos);
    const commit = commits[0] ?? origem;
    const envio = await gitNaRede(
      '-C', pasta, 'push', '--porcelain', projeto.repositorio, `+${commit}:refs/heads/sala/${salaId}`,
    );
    if (envio.codigo !== 0) throw traduzirRecusa(`${envio.erro}\n${envio.saida}`.trim());
    return { commit };
  } catch (motivo) {
    const erro = motivo instanceof ErroDeEnvio
      ? motivo
      : new ErroDeEnvio('Não foi possível preparar o envio. A plataforma tenta de novo.', false, (motivo as Error).message);
    if (erro.cause) erro.cause = limparCausa(ocultarChave(String(erro.cause)), chave, segredos);
    throw erro;
  } finally {
    // Um git encerrado pelo prazo pode deixar outro terminando de escrever.
    if (pasta) {
      await rm(pasta, { recursive: true, force: true, maxRetries: 3 }).catch((erro) =>
        console.error('Uma pasta temporária de envio não pôde ser removida:', erro));
    }
  }
}

/** Se a branch da sala está no GitHub. Só lança `ErroDeEnvio`. */
export async function branchExiste(
  executor: Executor, projeto: Projeto, salaId: string, chave: string, pastaDeDados: string,
): Promise<boolean> {
  const { gitNaRede, ocultarChave } = criarGit(conter(executor, PRAZO_DA_CONSULTA_MS), chave, CONFIGURACAO);
  // De dentro do cache: em outra pasta, valeria a configuração do repositório da plataforma.
  const cache = resolve(pastaDeDados, 'repos', `${projeto.id}.git`);
  const { codigo, saida, erro } = await gitNaRede('-C', cache, 'ls-remote', projeto.repositorio, `refs/heads/sala/${salaId}`);
  if (codigo === 0) return saida.trim() !== '';
  throw traduzirRecusa(limparCausa(ocultarChave(erro.trim()), chave, []));
}

/** O que uma queda da plataforma deixou. Só na subida: nenhum envio pode estar em andamento. */
export async function limparEnvios(pastaDeDados: string): Promise<void> {
  const temporarios = resolve(pastaDeDados, 'tmp');
  const nomes = existsSync(temporarios) ? await readdir(temporarios) : [];
  for (const nome of nomes.filter((nome) => nome.startsWith(PREFIXO_DO_ENVIO))) {
    await rm(join(temporarios, nome), { recursive: true, force: true });
  }
}

async function conferirArquivo(bundle: string): Promise<void> {
  const arquivo = await open(bundle).catch((erro: NodeJS.ErrnoException) => {
    if (erro.code !== 'ENOENT') throw erro;
    throw new ErroDeEnvio('As alterações copiadas da sala não foram encontradas na plataforma.', true);
  });
  try {
    const { size } = await arquivo.stat();
    if (size > LIMITE_EM_BYTES) throw grandeDemais();
    // Um arquivo comum com `gitdir:` faria o git ler outro repositório da workstation.
    const inicio = Buffer.alloc(INICIO_DO_BUNDLE.length);
    await arquivo.read(inicio, 0, inicio.length, 0);
    if (inicio.toString('latin1') !== INICIO_DO_BUNDLE) throw invalido();
  } finally {
    await arquivo.close();
  }
}

/** Traz o HEAD do bundle, e só ele. Devolve os commits novos, do último ao primeiro, conferindo que formam uma linha. */
async function receber(quarentena: Quarentena, bundle: string, origem: string): Promise<string[]> {
  const recebido = await quarentena.git('fetch', '-q', '--no-tags', '--no-write-fetch-head', bundle, `+HEAD:${RECEBIDA}`);
  if (recebido.codigo !== 0 && eDoConteudo(recebido)) throw invalido(recebido.erro.trim());
  exigir(recebido);
  const commit = (await quarentena.exigir('rev-parse', '--verify', `${RECEBIDA}^{commit}`)).trim();
  if (commit === origem) return [];

  // Cada linha traz um commit e os pais dele, do mais novo ao mais antigo.
  const linhas = (await quarentena.exigir('rev-list', '--topo-order', '--parents', `${origem}..${commit}`)).trim().split('\n');
  const commits: string[] = [];
  let esperado = commit;
  for (const linha of linhas) {
    const [atual, pai, ...outros] = linha.split(' ');
    if (atual !== esperado || !pai || outros.length > 0) throw foraDaLinha();
    commits.push(atual);
    esperado = pai;
  }
  if (esperado !== origem) throw foraDaLinha();

  const objetos = await quarentena.exigir(
    'rev-list', '--objects', `--filter=blob:limit=${LIMITE_EM_BYTES + 1}`, '--filter-print-omitted', `${origem}..${commit}`,
  );
  if (/^~/m.test(objetos)) throw grandeDemais();
  return commits;
}

const semOrigem = () => new ErroDeEnvio('A plataforma não tem o commit em que a sala abriu. Ela tenta de novo.', false);
const invalido = (causa?: string) =>
  new ErroDeEnvio('As alterações copiadas da sala estão corrompidas ou não têm o formato esperado.', true, causa);
const foraDaLinha = () => new ErroDeEnvio('O histórico da sala não parte, em linha reta, do commit em que ela abriu.', true);

const RECUSAS: [RegExp, string][] = [
  [/refusing to allow .*workflow/i,
    'O GitHub não deixa esta chave mudar os arquivos de automações (.github/workflows), e a sala mudou um deles.'],
  [/'refs\/heads\/sala' exists|refname conflict/,
    'O repositório tem uma branch chamada "sala", que impede criar as das salas. Renomeie ou apague essa branch.'],
  [/\bGH\d{3}: |hook declined|push declined/, 'Uma regra do repositório no GitHub recusou a alteração.'],
  [/returned error: 403/, 'A chave do GitHub não pode gravar no repositório. Dê a ela a permissão Contents: Read and write.'],
  [/could not read (Username|Password)|Authentication failed|returned error: 401/,
    'O GitHub recusou a chave do projeto. Ela pode ter vencido ou sido apagada.'],
  [/repository .*not found/i, 'O GitHub não encontrou o repositório, ou a chave do projeto não tem acesso a ele.'],
];

function traduzirRecusa(resposta: string): ErroDeEnvio {
  const mensagem = RECUSAS.find(([forma]) => forma.test(resposta))?.[1];
  if (mensagem) return new ErroDeEnvio(mensagem, true, resposta);
  if (passouDoLimite(resposta.replace(/^remote: .*$/gm, ''))) return grandeDemais(resposta);
  return new ErroDeEnvio('Não foi possível enviar ao GitHub agora. A plataforma tenta de novo.', false, resposta);
}
