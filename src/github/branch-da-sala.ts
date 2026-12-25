import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, open, rm, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import type { Executor, Resultado } from '../comando.js';
import type { Projeto } from '../projetos/projetos.js';
import { eIdDeSala } from '../salas/configuracao-da-sala.js';
import { criarGit } from './git.js';

/** Roda na VM, na pasta do projeto: o que foi publicado desde que a sala abriu. */
export const BUNDLE = 'git -c core.fsmonitor=false bundle create - HEAD ^refs/sala/origem';

export interface Envio {
  projeto: Projeto;
  salaId: string;
  origem: string; // o commit em que a sala abriu, conhecido pela plataforma
  bundle?: string; // caminho do arquivo; sem ele, a branch volta à origem
  segredos: string[];
}

/** `definitivo`: tentar de novo não adianta enquanto o conteúdo ou a configuração não mudar. */
export class ErroDeEnvio extends Error {
  constructor(mensagem: string, readonly definitivo: boolean) {
    super(mensagem);
    this.name = 'ErroDeEnvio';
  }
}

const LIMITE_EM_BYTES = 50 * 1024 * 1024; // do bundle e de cada arquivo que sai dele
const LIMITE_LOCAL_MS = 60_000;
const LIMITE_DO_PUSH_MS = 120_000;
// Um bundle pequeno pode se abrir em muito mais. Valem também para os processos que o git cria.
const CONTENCAO = ['--as=2147483648', '--fsize=536870912', '--cpu=60', '--core=0'];
const INICIO_DO_BUNDLE = '# v2 git bundle\n';
const RECEBIDA = 'refs/heads/recebida';
const PASSAGEIRA = /Não foi possível executar|não terminou em|No space left on device|Disk quota exceeded/;

const CONFIGURACAO: [string, string][] = [
  ['core.hooksPath', '/dev/null'],
  ['transfer.fsckObjects', 'true'],
  ['fetch.unpackLimit', '1'], // guarda o pacote como veio, em vez de abrir cada objeto no disco
  ['maintenance.auto', 'false'],
  // Cabem no limite de memória mesmo com um cache grande.
  ['core.packedGitWindowSize', '32m'],
  ['core.packedGitLimit', '256m'],
  ['pack.threads', '1'],
];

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
  let quarentena: string | undefined;
  try {
    if (bundle) await conferirArquivo(bundle);
    const cache = resolve(pastaDeDados, 'repos', `${projeto.id}.git`);
    if (!existsSync(cache)) throw semOrigem();
    await mkdir(temporarios, { recursive: true });
    quarentena = await mkdtemp(join(temporarios, 'envio-'));

    const { git, gitNaRede, ocultarChave } = criarGit(conter(executor), chave, CONFIGURACAO);
    exigir(await git('init', '-q', '--bare', '--template=', quarentena));
    await mkdir(join(quarentena, 'objects', 'info'), { recursive: true });
    await writeFile(join(quarentena, 'objects', 'info', 'alternates'), `${join(cache, 'objects')}\n`);
    const naQuarentena = (...argumentos: string[]) => git('-C', quarentena!, ...argumentos);
    if ((await naQuarentena('cat-file', '-e', `${origem}^{commit}`)).codigo !== 0) throw semOrigem();

    const commit = bundle ? await receber(naQuarentena, resolve(bundle), origem) : origem;
    if (commit !== origem) await procurarSegredos(naQuarentena, `${origem}..${commit}`, segredos);

    const destino = `+${commit}:refs/heads/sala/${salaId}`;
    const envio = await gitNaRede('-C', quarentena, 'push', '--porcelain', projeto.repositorio, destino);
    if (envio.codigo !== 0) throw traduzirRecusa(ocultarChave(`${envio.erro}\n${envio.saida}`.trim()));
    return { commit };
  } catch (erro) {
    if (erro instanceof ErroDeEnvio) throw erro;
    throw comCausa(new ErroDeEnvio('Não foi possível preparar o envio. A plataforma tenta de novo.', false), String(erro));
  } finally {
    // Um git encerrado pelo prazo pode deixar outro terminando de escrever.
    if (quarentena) {
      await rm(quarentena, { recursive: true, force: true, maxRetries: 3 }).catch((erro) =>
        console.error('Uma pasta temporária de envio não pôde ser removida:', erro));
    }
  }
}

type Git = (...argumentos: string[]) => Promise<Resultado>;

function conter(executor: Executor): Executor {
  return (programa, argumentos, ambiente) =>
    executor('prlimit', [...CONTENCAO, programa, ...argumentos], {
      ...ambiente,
      GIT_CONFIG_GLOBAL: '/dev/null', // a configuração pessoal poderia trazer ganchos ou outro destino
      GIT_CONFIG_NOSYSTEM: '1',
      LC_ALL: 'C', // as recusas são reconhecidas pelo texto
    }, argumentos.includes('push') ? LIMITE_DO_PUSH_MS : LIMITE_LOCAL_MS);
}

async function conferirArquivo(bundle: string): Promise<void> {
  const arquivo = await open(bundle).catch(() => {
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

/** Traz o HEAD do bundle, e só ele. Devolve o commit, depois de conferir que o histórico é uma linha a partir da origem. */
async function receber(git: Git, bundle: string, origem: string): Promise<string> {
  const recebido = await git('fetch', '-q', '--no-tags', '--no-write-fetch-head', bundle, `+HEAD:${RECEBIDA}`);
  if (recebido.codigo !== 0 && !PASSAGEIRA.test(recebido.erro)) throw invalido();
  exigir(recebido);
  const commit = exigir(await git('rev-parse', '--verify', `${RECEBIDA}^{commit}`)).trim();
  if (commit === origem) return commit;

  // Cada linha traz um commit e os pais dele, do mais novo ao mais antigo.
  const linhas = exigir(await git('rev-list', '--topo-order', '--parents', `${origem}..${commit}`)).trim().split('\n');
  let esperado = commit;
  for (const linha of linhas) {
    const [atual, pai, ...outros] = linha.split(' ');
    if (atual !== esperado || !pai || outros.length > 0) throw foraDaLinha();
    esperado = pai;
  }
  if (esperado !== origem) throw foraDaLinha();

  const objetos = exigir(await git(
    'rev-list', '--objects', `--filter=blob:limit=${LIMITE_EM_BYTES + 1}`, '--filter-print-omitted', `${origem}..${commit}`,
  ));
  if (/^~/m.test(objetos)) throw grandeDemais();
  return commit;
}

/** Olha o que cada commit acrescenta, e não só o resultado: o que um tirou continua no histórico do outro. */
async function procurarSegredos(git: Git, intervalo: string, segredos: string[]): Promise<void> {
  const procurados = segredos.map((segredo) => normalizar(segredo).trim()).filter(Boolean);
  if (procurados.length === 0) return;
  const commits = await lerRegistro(git, '--format=raw', '--no-patch', intervalo);
  const mudancas = await lerRegistro(
    git, '--format=', '--patch', '--text', '--no-ext-diff', '--no-textconv', '--no-renames', '--unified=0', intervalo,
  );
  const textos = [
    commits.replace(/^ {4}/gm, ''), // o recuo que o git põe na mensagem
    // Inclui a linha `+++`, que traz o nome do arquivo.
    mudancas.split('\n').filter((linha) => linha.startsWith('+')).map((linha) => linha.slice(1)).join('\n'),
  ].map(normalizar);
  if (procurados.some((segredo) => textos.some((texto) => texto.includes(segredo)))) {
    throw new ErroDeEnvio('Uma alteração da sala traz o valor de um segredo de teste do projeto, por isso não foi enviada.', true);
  }
}

async function lerRegistro(git: Git, ...opcoes: string[]): Promise<string> {
  const resultado = await git('-c', 'core.quotePath=false', 'log', '--no-color', ...opcoes);
  if (resultado.erro.includes('maxBuffer')) throw grandeDemais(); // passou do que o executor lê
  return exigir(resultado);
}

/** Sem o que muda com o fim de linha, e sem os zeros entre as letras de um arquivo UTF-16. */
function normalizar(texto: string): string {
  return texto.replace(/[\r\0]/g, '');
}

function exigir({ codigo, saida, erro }: Resultado): string {
  if (codigo !== 0) throw new Error(erro.trim() || `código ${codigo}`);
  return saida;
}

const semOrigem = () => new ErroDeEnvio('A plataforma não tem o commit em que a sala abriu. Ela tenta de novo.', false);
const invalido = () => new ErroDeEnvio('As alterações copiadas da sala estão corrompidas ou não têm o formato esperado.', true);
const foraDaLinha = () => new ErroDeEnvio('O histórico da sala não parte, em linha reta, do commit em que ela abriu.', true);
const grandeDemais = () => new ErroDeEnvio('As alterações da sala passam de 50 MB, o máximo que a plataforma envia.', true);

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
  const erro = mensagem
    ? new ErroDeEnvio(mensagem, true)
    : new ErroDeEnvio('Não foi possível enviar ao GitHub agora. A plataforma tenta de novo.', false);
  return comCausa(erro, resposta);
}

/** A causa é para o registro; a mensagem, para a tela. */
function comCausa(erro: ErroDeEnvio, causa: string): ErroDeEnvio {
  erro.cause = causa;
  return erro;
}
