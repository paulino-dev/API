import { resolve } from 'node:path';
import type { Executor } from '../comando.js';
import { eNumero } from '../conhecimento/filtro.js';
import { eObjeto } from '../json.js';
import { comPastaTemporaria } from '../pasta-temporaria.js';

/**
 * `passageiro`: a issue não foi criada, e basta tentar de novo. `depende-de-alguem`: não adianta tentar antes de alguém agir.
 * `incerto`: ela pode ter sido criada. A mensagem é para o administrador, e nunca traz a chave nem a resposta do GitHub.
 */
export class ErroDeIssue extends Error {
  /** `doConteudo`: o problema é o texto desta issue, e não a chave nem o repositório. */
  constructor(
    mensagem: string, readonly tipo: 'passageiro' | 'depende-de-alguem' | 'incerto', readonly esperarMs?: number, readonly doConteudo = false,
  ) {
    super(mensagem);
    this.name = 'ErroDeIssue';
  }
}

/** `desligadas`: as issues, no repositório. `recusada`: a chave, para tudo. */
export type PermissaoDeIssues = 'cria' | 'nao-cria' | 'desligadas' | 'recusada' | 'desconhecida';
/** O texto alternativo de uma imagem anexada. */
export type NomeDaImagem = 'Antes' | 'Depois';

const API = 'https://api.github.com';
const LIMITE_MS = 30_000;
const LIMITE_DA_CONFERENCIA_MS = 10_000;
const LIMITE_DOS_ANEXOS_MS = 120_000;
const ESPERA_SEM_PRAZO_MS = 60_000; // o mínimo que o GitHub pede quando não diz quanto esperar
const MAIOR_ESPERA_MS = 24 * 60 * 60_000;
const LIMITE_DA_RESPOSTA = 1024 * 1024; // em bytes
// Um corpo tem até 65.536 caracteres, e cada um pode ocupar seis bytes no JSON: cem deles chegam a 38 MB.
const LIMITE_DA_LISTA = 64 * 1024 * 1024;
const FOLGA_DO_RELOGIO_MS = 10 * 60_000; // entre o da plataforma e o do GitHub
const POR_PAGINA = 100;
const MAXIMO_DE_PAGINAS = 50;
const REPOSITORIO = /^https:\/\/github\.com\/([A-Za-z0-9][\w-]*)\/([\w.-]+?)(?:\.git)?$/i;
export const TENTA_DE_NOVO = 'A plataforma tenta de novo.';

const dependeDeAlguem = (mensagem: string) => new ErroDeIssue(mensagem, 'depende-de-alguem');
const REPOSITORIO_MUDOU = 'O repositório mudou de endereço no GitHub. Atualize o endereço no cadastro do projeto. '
  + 'Os pontos já enviados das salas abertas com o endereço antigo não irão ao endereço novo.';
const MOTIVOS: Record<number, string> = {
  301: REPOSITORIO_MUDOU, 302: REPOSITORIO_MUDOU, 307: REPOSITORIO_MUDOU, 308: REPOSITORIO_MUDOU,
  401: 'O GitHub não aceita a chave do projeto: ela venceu ou foi revogada. Cadastre outra no projeto.',
  403: 'A chave do projeto não pode criar issues. Dê à chave a permissão Issues: Read and write. '
    + 'Se ela já tem, o repositório pode estar arquivado: desarquive-o no GitHub. Depois, salve o projeto de novo.',
  404: 'O GitHub não encontrou o repositório, ou a chave não tem acesso a ele. Confira o endereço e a chave no cadastro do projeto.',
  410: 'As issues estão desligadas no repositório. Ligue-as nas configurações dele, no GitHub. Depois, salve o projeto de novo.',
  422: 'O GitHub recusou o conteúdo da issue. Tire o ponto da fila e peça que ele seja enviado de novo com outro texto.',
};
const ISSUE_SUMIU = 'A issue mudou de lugar ou foi apagada, ou a chave não tem mais acesso a ela. Confira o endereço e a chave no cadastro do projeto.';
const MOTIVOS_DE_UMA_ISSUE = { ...MOTIVOS, 301: ISSUE_SUMIU, 404: ISSUE_SUMIU, 410: ISSUE_SUMIU };

function donoENome(repositorio: string): string {
  const [, dono, nome] = REPOSITORIO.exec(repositorio) ?? [];
  if (!dono || !nome || ['.', '..', '.git'].includes(nome.toLowerCase())) throw dependeDeAlguem('O repositório do projeto não é do GitHub. Confira o endereço no cadastro do projeto.');
  return `${dono}/${nome}`;
}

/** O da página do repositório, sem o `.git`. */
export const enderecoDoRepositorio = (repositorio: string) => `https://github.com/${donoENome(repositorio)}`;

/** Pergunta ao GitHub o que a chave pode fazer, sem criar nada. Nunca lança. */
export async function conferirIssues(repositorio: string, chave: string): Promise<{ permissao: PermissaoDeIssues; publico?: boolean }> {
  const [permissao, dados] = await Promise.all([
    conferirPermissao(repositorio, chave).catch(() => 'desconhecida' as const),
    lerRepositorio(repositorio, chave).catch(() => ({} as Record<string, unknown>)),
  ]);
  return {
    permissao: dados.has_issues === false ? 'desligadas' : permissao,
    ...(typeof dados.private === 'boolean' && { publico: !dados.private }),
  };
}

const SEM_CRIAR: Record<number, PermissaoDeIssues> = { 401: 'recusada', 403: 'nao-cria', 404: 'nao-cria', 410: 'desligadas' };

async function conferirPermissao(repositorio: string, chave: string): Promise<PermissaoDeIssues> {
  // Sem título, o GitHub recusa a issue, mas antes confere a permissão.
  const resposta = await pedir(`${donoENome(repositorio)}/issues`, chave, LIMITE_DA_CONFERENCIA_MS, {});
  const espera = await esperaPedida(resposta);
  await descartar(resposta);
  if (espera !== undefined) return 'desconhecida';
  if ([201, 422].includes(resposta.status)) return 'cria';
  return SEM_CRIAR[resposta.status] ?? 'desconhecida';
}

async function lerRepositorio(repositorio: string, chave: string): Promise<Record<string, unknown>> {
  const resposta = await pedir(donoENome(repositorio), chave, LIMITE_DA_CONFERENCIA_MS);
  const dados = await lerJson(resposta);
  return resposta.status === 200 && eObjeto(dados) ? dados : {};
}

/** Devolve o número dela. Só lança `ErroDeIssue`. */
export async function criarIssue(repositorio: string, chave: string, { titulo, corpo }: { titulo: string; corpo: string }): Promise<number> {
  const caminho = `${donoENome(repositorio)}/issues`;
  const talvezCriada = (esperarMs?: number) => new ErroDeIssue(
    'O GitHub não confirmou se a issue foi criada. A plataforma procura por ela antes de tentar de novo.', 'incerto', esperarMs);
  let resposta: Response;
  try {
    resposta = await pedir(caminho, chave, LIMITE_MS, { title: titulo, body: corpo });
  } catch (motivo) {
    if (motivo instanceof ErroDeIssue) throw motivo;
    throw nemSaiu(motivo) ? semLigacao() : talvezCriada();
  }
  if (resposta.status !== 201) throw await traduzir(resposta, talvezCriada);
  const dados = await lerJson(resposta);
  if (!eObjeto(dados) || !eNumero(dados.number)) throw talvezCriada();
  return dados.number;
}

/**
 * A issue com a marca, entre as mudadas desde a data, abertas ou fechadas. Só lança `ErroDeIssue`.
 * A lista do GitHub demora a mostrar uma issue nova (8 s, na medição): `undefined` só vale 60 s depois da tentativa de criar.
 */
export async function procurarIssue(repositorio: string, chave: string, marca: string, desde: Date): Promise<number | undefined> {
  const caminho = `${donoENome(repositorio)}/issues`;
  for (let pagina = 1; pagina <= MAXIMO_DE_PAGINAS; pagina++) {
    const consulta = new URLSearchParams({
      state: 'all', since: new Date(desde.getTime() - FOLGA_DO_RELOGIO_MS).toISOString(),
      sort: 'created', direction: 'asc', per_page: String(POR_PAGINA), page: String(pagina),
    });
    const issues = await ler(`${caminho}?${consulta}`, chave, { limite: LIMITE_DA_LISTA });
    if (!Array.isArray(issues)) throw ilegivel();
    for (const issue of issues as unknown[]) {
      // A lista do GitHub também traz os pull requests.
      if (eObjeto(issue) && !issue.pull_request && eNumero(issue.number) && typeof issue.body === 'string' && issue.body.includes(marca)) return issue.number;
    }
    if (issues.length < POR_PAGINA) return undefined;
  }
  throw new ErroDeIssue(`Há issues demais no repositório para procurar a deste ponto. ${TENTA_DE_NOVO}`, 'passageiro');
}

/**
 * Anexa à issue as imagens que ela ainda não tem, e pode ser repetida. `arquivo` é um caminho da plataforma. Só lança
 * `ErroDeIssue`.
 */
export async function anexarImagens(
  executor: Executor, repositorio: string, chave: string, issue: number, imagens: { arquivo: string; nome: NomeDaImagem }[],
): Promise<void> {
  const caminho = donoENome(repositorio);
  // Para o `gh`, o `#` separa o texto alternativo.
  if (imagens.some(({ arquivo }) => resolve(arquivo).includes('#'))) {
    throw dependeDeAlguem('O caminho da pasta de dados da plataforma tem um "#", e o gh não aceita imagens de lá. Use uma pasta sem esse sinal.');
  }
  const faltam = async () => {
    const dados = await ler(`${caminho}/issues/${issue}`, chave, { motivos: MOTIVOS_DE_UMA_ISSUE });
    if (!eObjeto(dados)) throw ilegivel();
    const corpo = typeof dados.body === 'string' ? dados.body : '';
    // É como o `gh` as escreve. No texto de fora, os colchetes levam uma barra.
    return imagens.filter(({ nome }) => !corpo.includes(`![${nome}](`));
  };
  const anexar = await faltam();
  if (!anexar.length) return;
  const { codigo, erro } = await comPastaTemporaria('api-gh-', (configuracao) => executor(
    'gh',
    ['issue', 'edit', String(issue), '-R', caminho, ...anexar.flatMap(({ arquivo, nome }) => ['--attach', `${resolve(arquivo)}#${nome}`])],
    {
      GH_TOKEN: chave,
      GH_CONFIG_DIR: configuracao, // vazia: a conta do GitHub do dono da máquina nunca é usada
      GH_HOST: 'github.com', GH_PROMPT_DISABLED: '1', GH_NO_UPDATE_NOTIFIER: '1', GH_TELEMETRY: 'false', GH_DEBUG: '',
    },
    LIMITE_DOS_ANEXOS_MS,
  )).catch(() => {
    throw new ErroDeIssue(`A pasta temporária para anexar as imagens falhou. Confira o espaço em disco da máquina da plataforma. ${TENTA_DE_NOVO}`, 'passageiro');
  });
  if (codigo === 0) return;
  if (/^Não foi possível executar "gh".*ENOENT/m.test(erro)) throw dependeDeAlguem('O programa gh não está na máquina da plataforma. Instale o gh para anexar as imagens.');
  if (erro.includes('unknown flag')) throw dependeDeAlguem('O programa gh da máquina da plataforma não sabe anexar imagens. Atualize o gh.');
  // Ele falha também quando só uma parte entrou, ou quando o prazo acabou depois do envio.
  if (!(await faltam()).length) return;
  if (/not accessible|requires write access|HTTP 40[13]/i.test(erro) && !/rate limit/i.test(erro)) {
    throw dependeDeAlguem('A chave do projeto não pode anexar imagens. Dê à chave as permissões Contents: Read and write e Issues: Read and write.');
  }
  throw new ErroDeIssue(`As imagens não puderam ser anexadas à issue. ${TENTA_DE_NOVO}`, 'passageiro');
}

/** Com `corpo`, é um POST. Um redirecionamento não é seguido: levaria a chave ou o pedido a outro lugar. */
async function pedir(caminho: string, chave: string, limiteMs: number, corpo?: object): Promise<Response> {
  // O erro do fetch para um cabeçalho inválido repete o valor, que é a chave.
  if (!/^[\x21-\x7e]+$/.test(chave)) throw dependeDeAlguem('O projeto está sem uma chave do GitHub válida. Cadastre a chave no projeto.');
  return fetch(`${API}/repos/${caminho}`, {
    method: corpo ? 'POST' : 'GET',
    headers: {
      authorization: `Bearer ${chave}`, accept: 'application/vnd.github+json', 'x-github-api-version': '2022-11-28',
      'user-agent': 'plataforma-de-prototipos', ...(corpo && { 'content-type': 'application/json' }),
    },
    ...(corpo && { body: JSON.stringify(corpo) }),
    redirect: 'manual',
    signal: AbortSignal.timeout(limiteMs),
  });
}

/** Uma leitura não cria nada: o que não se sabe dela é passageiro. Devolve `undefined` se a resposta for ilegível. */
async function ler(caminho: string, chave: string, { motivos = MOTIVOS, limite = LIMITE_DA_RESPOSTA } = {}): Promise<unknown> {
  let resposta: Response;
  try {
    resposta = await pedir(caminho, chave, LIMITE_MS);
  } catch (motivo) {
    throw motivo instanceof ErroDeIssue ? motivo : semLigacao();
  }
  if (resposta.status !== 200) throw await traduzir(resposta, ilegivel, motivos);
  return lerJson(resposta, limite);
}

/** `undefined` se ela passar do limite ou não chegar inteira. */
async function lerTexto(resposta: Response, limite = LIMITE_DA_RESPOSTA): Promise<string | undefined> {
  const partes: Uint8Array[] = [];
  let bytes = 0;
  try {
    for await (const parte of resposta.body ?? []) {
      bytes += parte.length;
      if (bytes > limite) return undefined; // sair daqui encerra a leitura
      partes.push(parte);
    }
  } catch {
    return undefined;
  }
  return Buffer.concat(partes).toString('utf8');
}

async function lerJson(resposta: Response, limite?: number): Promise<unknown> {
  try {
    return JSON.parse(await lerTexto(resposta, limite) ?? '');
  } catch {
    return undefined;
  }
}

const semLigacao = () => new ErroDeIssue(`Não foi possível falar com o GitHub. ${TENTA_DE_NOVO}`, 'passageiro');
const ilegivel = (esperarMs?: number) => new ErroDeIssue(`O GitHub não respondeu como esperado. ${TENTA_DE_NOVO}`, 'passageiro', esperarMs);

/** O corpo pode já ter sido lido, e então não há o que cancelar. */
const descartar = (resposta: Response) => resposta.body?.cancel().catch(() => {});

/** `semResposta`: o erro de quando o GitHub não disse se fez o que foi pedido. */
async function traduzir(
  resposta: Response, semResposta: (esperarMs?: number) => ErroDeIssue, motivos = MOTIVOS,
): Promise<ErroDeIssue> {
  const { status } = resposta;
  const espera = await esperaPedida(resposta);
  await descartar(resposta);
  if (status < 300 || status === 408 || status >= 500) return semResposta(espera);
  if (espera !== undefined) return new ErroDeIssue(`O GitHub pediu para esperar, por excesso de pedidos. ${TENTA_DE_NOVO}`, 'passageiro', espera);
  const motivo = motivos[status] ?? `O GitHub recusou o pedido (código ${status}). Confira o repositório e a chave no cadastro do projeto.`;
  return new ErroDeIssue(motivo, 'depende-de-alguem', undefined, status === 422);
}

/** Quanto o GitHub mandou esperar, se mandou, até um dia. O 403 dele também serve para excesso de pedidos, às vezes só dito no texto. */
async function esperaPedida(resposta: Response): Promise<number | undefined> {
  const { status, headers } = resposta;
  const segundos = (nome: string) => (/^\d{1,10}$/.test(headers.get(nome) ?? '') ? Number(headers.get(nome)) : undefined);
  const ate = (ms: number) => Math.min(ms, MAIOR_ESPERA_MS);
  const pedida = segundos('retry-after');
  if (status >= 500) return pedida === undefined ? undefined : ate(pedida * 1000);
  const semRestantes = headers.get('x-ratelimit-remaining') === '0';
  const peloTexto = async () => /rate limit/i.test(await lerTexto(resposta) ?? '');
  if (status !== 429 && !(status === 403 && (headers.has('retry-after') || semRestantes || await peloTexto()))) return undefined;
  if (pedida !== undefined) return ate(pedida * 1000);
  const volta = semRestantes ? segundos('x-ratelimit-reset') : undefined;
  return volta === undefined ? ESPERA_SEM_PRAZO_MS : ate(Math.max(0, volta * 1000 - Date.now()) + 1000);
}

/** Só quando é certo: a ligação com o GitHub nem chegou a abrir. */
function nemSaiu(motivo: unknown): boolean {
  const causa = (motivo as { cause?: unknown }).cause;
  if (causa instanceof AggregateError) return true; // uma recusa de cada endereço
  const { code, syscall } = (causa ?? {}) as NodeJS.ErrnoException;
  return ['connect', 'getaddrinfo'].includes(syscall ?? '') || code === 'UND_ERR_CONNECT_TIMEOUT';
}
