import { randomBytes } from 'node:crypto';
import { chmod, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { ateDesistir } from '../com-limite.js';
import { comPastaTemporaria } from '../pasta-temporaria.js';
import type { Receita } from '../receita.js';
import { AMBIENTE_DA_APLICACAO, ambienteDaMontagem, enviarAmbienteDaAplicacao } from './ambiente-da-aplicacao.js';
import { PACOTE_DO_AGENTE, PASTA_DE_DADOS_DO_AGENTE, PASTA_DO_AGENTE, PASTA_DO_NODE, PASTA_DOS_NAVEGADORES } from './agente.js';
import type { CodigoObtido } from './codigo.js';
import { ErroDoIncus, USUARIO_DA_SALA, type ClienteIncus, type InstanciaIncus } from './incus.js';

export const SNAPSHOT_PRONTO = 'pronta';

const LIMITE_DO_AGENTE_MS = 180_000;

export const PASTA_DO_PROJETO = '/srv/projeto';
export const PASTA_DO_RASCUNHO = '/srv/rascunho';
export const PASTA_DA_CHEGADA = '/srv/chegada';
export const PACOTE_NA_VM = '/tmp/projeto.tar.gz';
const BRANCH_DO_RASCUNHO = 'rascunho';

// Extrai o pacote, cuja raiz é a pasta `projeto`, e entrega o resultado ao usuário da sala.
export function comandoDeExtracao(destino: string, dono: string): string {
  return (
    `tar -xzf ${PACOTE_NA_VM} -C ${destino} && ` +
    `chown -R ${USUARIO_DA_SALA.nome}:${USUARIO_DA_SALA.nome} ${dono} && rm ${PACOTE_NA_VM}`
  );
}

const AJUSTE_NA_VM = '/srv/ajuste.patch';
const NAO_SE_APLICA = 'ajuste-nao-se-aplica';
const MUDA_ATALHO = 'ajuste-muda-atalho';
const SO_ARQUIVOS_COMUNS = '^$|^:(000000|100644|100755) (000000|100644|100755) ';

// Se o ajuste da receita veio, cria sobre `$commit` um commit com ele, e deixa em `$inicio` o commit em que a sala começa.
// Num índice à parte, o ajuste entra inteiro ou não entra, e o git recusa o que sairia do projeto, por `../` ou por um
// atalho, e o que mexeria no `.git`.
const CRIAR_AJUSTE = [
  'inicio=$commit',
  `if [ -f ${AJUSTE_NA_VM} ]; then`,
  '  export GIT_INDEX_FILE=$(mktemp -u)',
  `  trap 'rm -f "$GIT_INDEX_FILE"' EXIT`,
  '  git read-tree "$commit"',
  `  git apply --cached --whitespace=nowarn ${AJUSTE_NA_VM} || { echo ${NAO_SE_APLICA} >&2; exit 1; }`,
  '  arvore=$(git write-tree)',
  // O patch nem sempre diz o modo do que muda, e o de um atalho só aparece aqui.
  '  mudou=$(git diff-tree -r --raw "$commit" "$arvore")',
  `  if printf '%s\\n' "$mudou" | grep -qvE '${SO_ARQUIVOS_COMUNS}'; then echo ${MUDA_ATALHO} >&2; exit 1; fi`,
  '  inicio=$(git -c user.name=sala -c user.email=sala@sala.invalid commit-tree "$arvore" -p "$commit" -m "Ajuste para rodar na sala")',
  '  rm -f "$GIT_INDEX_FILE"',
  '  unset GIT_INDEX_FILE',
  'fi',
];

/** Na construção da imagem, para o aquecimento já compilar o código com o ajuste. */
export const COMANDO_DO_AJUSTE = [
  'set -e',
  `cd ${PASTA_DO_PROJETO}`,
  'commit=$(git rev-parse HEAD)',
  ...CRIAR_AJUSTE,
  'git update-index -q --refresh || true',
  'git reset -q --hard "$inicio"',
].join('\n');

/** Deixa o ajuste onde o comando que o aplica o espera. O arquivo local não sobra. */
export async function enviarAjuste(
  incus: ClienteIncus, nome: string, ajuste: string, passo: (acao: () => Promise<unknown>) => Promise<unknown> = (acao) => acao(),
): Promise<void> {
  await comPastaTemporaria('api-ajuste-', async (pasta) => {
    const arquivo = join(pasta, 'ajuste.patch');
    await writeFile(arquivo, ajuste);
    await chmod(arquivo, 0o644); // quem o lê na VM é outro usuário
    await passo(() => incus.enviarArquivo(nome, arquivo, AJUSTE_NA_VM));
  });
}

export const REMOCAO_DA_CHEGADA = `rm -rf ${PASTA_DA_CHEGADA}`;
export const REMOCAO_COM_O_AJUSTE = `${REMOCAO_DA_CHEGADA} ${AJUSTE_NA_VM}`;

/** O erro do git sozinho não diz a quem abre a sala o que fazer. */
export function explicarAjuste(erro: unknown): unknown {
  const detalhe = erro instanceof ErroDoIncus ? erro.resultado.erro : undefined;
  if (detalhe?.includes(MUDA_ATALHO)) {
    return new Error('O ajuste que faz o projeto rodar na sala muda atalhos (links simbólicos) ou submódulos, o que não é aceito. Prepare o projeto de novo.');
  }
  if (!detalhe?.includes(NAO_SE_APLICA)) return erro;
  return new Error(
    'O ajuste que faz o projeto rodar na sala não se aplica mais ao código do repositório, que mudou. Prepare o projeto de novo.\n' +
      detalhe.replace(NAO_SE_APLICA, '').trim(),
  );
}

// Roda como sala, com o código novo em `chegada`. Só os arquivos que mudaram ganham data nova, e a
// compilação da imagem é aproveitada.
export const COMANDO_DE_ATUALIZACAO = [
  'set -e',
  `commit=$(git -C ${PASTA_DA_CHEGADA}/projeto rev-parse HEAD)`,
  `git -C ${PASTA_DO_PROJETO} fetch -q --no-tags ${PASTA_DA_CHEGADA}/projeto HEAD`,
  `cd ${PASTA_DO_PROJETO}`,
  ...CRIAR_AJUSTE,
  `for pasta in ${PASTA_DO_PROJETO} ${PASTA_DO_RASCUNHO}; do`,
  // Depois de extrair o pacote, o índice está defasado, e o `reset` regravaria até o que não mudou.
  '  git -C "$pasta" update-index -q --refresh',
  '  git -C "$pasta" reset -q --hard "$inicio"',
  // Sem `-x`, para manter o que o git ignora, como `bin` e `obj`.
  '  git -C "$pasta" clean -qfd',
  'done',
  // De onde sai a branch da sala, e até onde o "desfazer" pode voltar.
  `git -C ${PASTA_DO_PROJETO} update-ref refs/sala/origem "$commit"`,
  `git -C ${PASTA_DO_PROJETO} update-ref refs/sala/inicio "$inicio"`,
].join('\n');

/**
 * O pacote já está em `PACOTE_NA_VM`. A imagem base traz o código compilado: ele é extraído à parte, e só o que mudou é
 * reescrito. `passo` cerca cada comando.
 */
export async function atualizarCodigo(
  incus: ClienteIncus, nome: string, ajuste: string | undefined, passo: (acao: () => Promise<unknown>) => Promise<unknown> = (acao) => acao(),
): Promise<void> {
  const { nome: usuario } = USUARIO_DA_SALA;
  await passo(() => incus.executarComSucesso(
    nome,
    `rm -rf ${PASTA_DA_CHEGADA} && install -d -o ${usuario} -g ${usuario} ${PASTA_DA_CHEGADA} && ` + comandoDeExtracao(PASTA_DA_CHEGADA, PASTA_DA_CHEGADA),
  ));
  if (ajuste) await enviarAjuste(incus, nome, ajuste, passo);
  await passo(() => incus.executarComSucesso(nome, COMANDO_DE_ATUALIZACAO, { comoSala: true, pasta: PASTA_DO_PROJETO }))
    .catch((erro: unknown) => { throw explicarAjuste(erro); });
  await passo(() => incus.executarComSucesso(nome, ajuste ? REMOCAO_COM_O_AJUSTE : REMOCAO_DA_CHEGADA));
}

// Sem `machine-id`, cada clone gera o seu; com o mesmo, todos pediriam o mesmo endereço à rede.
const LIMPEZA = 'apt-get clean && truncate -s 0 /etc/machine-id && rm -f /var/lib/dbus/machine-id';

// A publicação acompanha a aplicação pelo registro. Com o disco do host saturado, o journald travou 96 s ao
// gravar, e a linha esperada chegou atrasada; em memória, ele não depende do disco.
const REGISTRO_EM_MEMORIA =
  'mkdir -p /etc/systemd/journald.conf.d && ' +
  "printf '%s\\n' '[Journal]' 'Storage=volatile' 'RuntimeMaxUse=64M' 'RateLimitIntervalSec=0' " +
  '> /etc/systemd/journald.conf.d/sala.conf';

const VERSAO_DO_NODE = 'v24.24.0';
// Do SHASUMS256.txt da versão, em nodejs.org/dist. Muda com ela.
const SOMA_DO_NODE = 'e18f625c59096773a08eabc889e41a9b44a265478ca3ad36441b66f8216dde17';
const REGRA_DO_REINICIO = 'sala ALL=(root) NOPASSWD: /usr/bin/systemctl restart api-app';

/**
 * O que toda sala precisa, seja qual for a tecnologia do projeto: roda como root, antes do preparo da receita. Pode rodar de
 * novo, sem efeito.
 */
export const PREPARO_COMUM = [
  `id -u ${USUARIO_DA_SALA.nome} >/dev/null 2>&1 || useradd -m -u ${USUARIO_DA_SALA.uid} -s /bin/bash ${USUARIO_DA_SALA.nome}`,
  'apt-get update && DEBIAN_FRONTEND=noninteractive apt-get install -y git curl ca-certificates sudo xz-utils',
  // Fora do PATH: se o projeto usa Node, a versão é ele quem escolhe.
  `[ "$(${PASTA_DO_NODE}/bin/node --version 2>/dev/null)" = ${VERSAO_DO_NODE} ] || { ` +
    `nome=node-${VERSAO_DO_NODE}-linux-x64.tar.xz && origem=https://nodejs.org/dist/${VERSAO_DO_NODE} && pasta=$(mktemp -d) && cd "$pasta" && ` +
    `curl -fsSLO "$origem/$nome" && echo "${SOMA_DO_NODE}  $nome" | sha256sum -c - && ` +
    `rm -rf ${PASTA_DO_NODE} && mkdir -p ${PASTA_DO_NODE} && tar -xJf "$nome" -C ${PASTA_DO_NODE} --strip-components=1 && cd / && rm -rf "$pasta"; }`,
  `usermod -aG systemd-journal ${USUARIO_DA_SALA.nome}`, // o agente lê o registro da aplicação
  `regra=$(mktemp) && echo '${REGRA_DO_REINICIO}' > "$regra" && visudo -cf "$regra" && ` +
    'install -m 440 "$regra" /etc/sudoers.d/api-app && rm "$regra"',
  // Por padrão, o git não espera os objetos chegarem ao disco, e numa queda da VM um deles pode ficar vazio. Isto não salva o
  // commit dos últimos segundos: nas medições, ele se perdeu do mesmo jeito (docs/medicoes/fatia-3.md).
  'git config --system core.fsync committed',
];

const PRAZO_PARA_DESLIGAR_MS = 60_000;
const PRAZO_PARA_GRAVAR_MS = 15_000;
const COM_O_NODE = `PATH=${PASTA_DO_NODE}/bin:$PATH`;

// A imagem em uso, a candidata, que ainda precisa passar na prova, e a que deixou de ser usada, até ser apagada.
const PREFIXOS = { base: 'api-base-', nova: 'api-nova-', velha: 'api-velha-' } as const;
export type PapelDaImagem = keyof typeof PREFIXOS;

/** A versão com que a imagem foi construída. O banco guarda a que vale, com a receita dela. */
export const CHAVE_DA_IMAGEM = 'user.api.imagem';
/** Só a que a troca tirou do uso. */
export const CHAVE_DA_TROCADA = 'user.api.trocada';

export function nomeDaImagem(papel: PapelDaImagem, projetoId: string): string {
  return `${PREFIXOS[papel]}${projetoId}`;
}

export const nomeDaImagemBase = (projetoId: string) => nomeDaImagem('base', projetoId);

/** De que projeto é, e em que papel, pelo nome. */
export function lerNomeDaImagem(nome: string): { papel: PapelDaImagem; projetoId: string } | undefined {
  for (const papel of Object.keys(PREFIXOS) as PapelDaImagem[]) {
    if (nome.startsWith(PREFIXOS[papel])) return { papel, projetoId: nome.slice(PREFIXOS[papel].length) };
  }
  return undefined;
}

/** Durante os segundos da troca só existe a que sai do uso: a sala aberta nessa hora espera a outra chegar ao nome dela. */
export function projetoDaImagemPronta({ nome, status, config }: InstanciaIncus): string | undefined {
  const { papel, projetoId } = lerNomeDaImagem(nome) ?? {};
  return papel && papel !== 'nova' && status === 'Stopped' && config ? projetoId : undefined;
}

export const novaVersao = () => randomBytes(8).toString('hex');

/** Constrói a candidata, que não muda nada para as salas até a troca. Devolve a versão dela. Quem desiste a remove. */
export async function construirImagemBase(
  cliente: ClienteIncus,
  projetoId: string,
  receita: Receita,
  obterCodigo: () => Promise<CodigoObtido>,
  empacotarAgente: (destino: string) => Promise<void>,
  aoAvancar: (mensagem: string) => void = () => {},
  segredos: Record<string, string> = {}, // os de teste, para o aquecimento
  senhas: string[] = [], // as de demonstração, também para ele
  desistir: AbortSignal = new AbortController().signal,
  versao = novaVersao(),
): Promise<string> {
  const incus = cliente.ateDesistir(desistir);
  const nome = nomeDaImagem('nova', projetoId);

  const sobra = (await incus.listar()).find((instancia) => instancia.nome === nome);
  if (sobra) {
    if (!sobra.config?.[CHAVE_DA_IMAGEM]) throw new Error(`Já existe uma VM ${nome}, que não foi criada pela plataforma, ou ainda está sendo criada.`);
    aoAvancar('removendo o que sobrou de uma construção interrompida');
    await incus.remover(nome);
  }

  aoAvancar('criando a máquina de teste');
  await incus.lancarVm(receita.imagemBase, nome, { [CHAVE_DA_IMAGEM]: versao }, { semSePassarPorOutra: true });
  aoAvancar('esperando a máquina de teste ligar');
  await incus.aguardarAgente(nome, LIMITE_DO_AGENTE_MS);

  for (const [indice, comando] of PREPARO_COMUM.entries()) {
    aoAvancar(`preparando a máquina de teste, ${indice + 1} de ${PREPARO_COMUM.length}`);
    await incus.executarComSucesso(nome, comando);
  }
  for (const [indice, comando] of receita.preparo.entries()) {
    aoAvancar(`instalando o que a aplicação precisa, ${indice + 1} de ${receita.preparo.length}`);
    await incus.executarComSucesso(nome, comando);
  }

  await prepararCodigo(incus, nome, receita, () => obterCodigoOuDesistir(obterCodigo, desistir), aoAvancar, segredos, senhas);
  await prepararAgente(incus, nome, empacotarAgente, aoAvancar);

  aoAvancar('configurando o registro da máquina de teste');
  await incus.executarComSucesso(nome, REGISTRO_EM_MEMORIA);
  aoAvancar('limpando a máquina de teste');
  await incus.executarComSucesso(nome, LIMPEZA);
  aoAvancar('desligando a máquina de teste');
  await desligar(incus, nome);
  await incus.voltarAPlacaDoPerfil(nome); // antes do snapshot, de que saem as salas
  aoAvancar('guardando a versão nova');
  await incus.criarSnapshot(nome, SNAPSHOT_PRONTO);
  aoAvancar('versão nova montada');
  return versao;
}

/** Um serviço instalado pela receita pode segurar o desligamento para sempre. */
async function desligar(incus: ClienteIncus, nome: string): Promise<void> {
  try {
    await incus.desligarNoPrazo(nome, PRAZO_PARA_DESLIGAR_MS);
  } catch (erro) {
    const parou = async () => (await incus.listar()).find((instancia) => instancia.nome === nome)?.status === 'Stopped';
    if (await parou()) return;
    await incus.executar(nome, 'sync', { limiteMs: PRAZO_PARA_GRAVAR_MS }).catch(() => {});
    await incus.desligarAForca(nome, PRAZO_PARA_DESLIGAR_MS).catch(() => {});
    if (!(await parou())) throw erro;
  }
}

/** Quem desiste não espera o GitHub, e o pacote que chegar depois é apagado. */
export async function obterCodigoOuDesistir(obterCodigo: () => Promise<CodigoObtido>, desistir: AbortSignal): Promise<CodigoObtido> {
  const codigo = obterCodigo();
  try {
    return await ateDesistir(desistir, () => codigo);
  } catch (erro) {
    void codigo.then(({ arquivoTar }) => rm(arquivoTar, { force: true })).catch(() => {});
    throw erro;
  }
}

/** Deixa em `PASTA_DO_PROJETO`, de `sala`, o código do repositório. Devolve o commit. O pacote local não sobra. */
export async function receberCodigo(
  incus: ClienteIncus, nome: string, obterCodigo: () => Promise<CodigoObtido>, aoAvancar: (mensagem: string) => void,
): Promise<string> {
  const { nome: usuario } = USUARIO_DA_SALA;
  aoAvancar('preparando as pastas do código');
  // /srv é do root: o usuário da sala não conseguiria criar as pastas.
  await incus.executarComSucesso(nome, `install -d -o ${usuario} -g ${usuario} ${PASTA_DO_PROJETO} ${PASTA_DO_RASCUNHO}`);
  aoAvancar('obtendo o código');
  const { arquivoTar, commit } = await obterCodigo();
  try {
    aoAvancar('enviando o código');
    await incus.enviarArquivo(nome, arquivoTar, PACOTE_NA_VM);
  } finally {
    await rm(arquivoTar, { force: true });
  }
  await incus.executarComSucesso(nome, comandoDeExtracao('/srv', PASTA_DO_PROJETO));
  return commit;
}

export async function criarRascunho(incus: ClienteIncus, nome: string): Promise<void> {
  await incus.executarComSucesso(
    nome,
    `git -C ${PASTA_DO_PROJETO} worktree add -q -b ${BRANCH_DO_RASCUNHO} ${PASTA_DO_RASCUNHO}`,
    { comoSala: true, pasta: PASTA_DO_PROJETO },
  );
}

// O código, o rascunho em que o agente trabalha e a primeira compilação, para a sala abrir mais rápido.
async function prepararCodigo(
  incus: ClienteIncus,
  nome: string,
  receita: Receita,
  obterCodigo: () => Promise<CodigoObtido>,
  aoAvancar: (mensagem: string) => void,
  segredos: Record<string, string>,
  senhas: string[],
): Promise<void> {
  const comoSala = { comoSala: true, pasta: PASTA_DO_PROJETO };
  await receberCodigo(incus, nome, obterCodigo, aoAvancar);

  if (receita.ajuste) {
    aoAvancar('aplicando o ajuste da receita');
    await enviarAjuste(incus, nome, receita.ajuste);
    await incus.executarComSucesso(nome, COMANDO_DO_AJUSTE, comoSala).catch((erro: unknown) => { throw explicarAjuste(erro); });
    await incus.executarComSucesso(nome, `rm -f ${AJUSTE_NA_VM}`);
  }
  aoAvancar('guardando o ponto de partida do código');
  await criarRascunho(incus, nome);
  if (receita.aquecimento.length === 0) return;
  aoAvancar('enviando as configurações da aplicação');
  await enviarAmbienteDaAplicacao(incus, nome, receita, segredos, senhas);
  for (const [indice, comando] of receita.aquecimento.entries()) {
    aoAvancar(`adiantando o que a aplicação faz ao ligar, ${indice + 1} de ${receita.aquecimento.length}`);
    await incus.executarComSucesso(nome, comando, { ...comoSala, arquivoDeAmbiente: ambienteDaMontagem(senhas) });
  }
  await incus.executarComSucesso(nome, `rm -f ${[...new Set([AMBIENTE_DA_APLICACAO, ambienteDaMontagem(senhas)])].join(' ')}`); // cada sala recebe o dela
}

// O serviço e o navegador dele são do root: `sala` lê e executa, mas não muda.
export async function prepararAgente(
  incus: ClienteIncus,
  nome: string,
  empacotar: (destino: string) => Promise<void>,
  aoAvancar: (mensagem: string) => void,
): Promise<void> {
  const { nome: usuario } = USUARIO_DA_SALA;
  const naPasta = { pasta: PASTA_DO_AGENTE };

  aoAvancar('instalando o serviço do agente');
  await incus.executarComSucesso(nome, `rm -rf ${PASTA_DO_AGENTE} && install -d -m 755 -o root -g root ${PASTA_DO_AGENTE}`);
  await comPastaTemporaria('api-agente-', async (pasta) => {
    const pacote = join(pasta, PACOTE_DO_AGENTE);
    await empacotar(pacote);
    await incus.enviarArquivo(nome, pacote, `${PASTA_DO_AGENTE}/${PACOTE_DO_AGENTE}`);
  });
  await incus.executarComSucesso(nome, `tar -xzf ${PACOTE_DO_AGENTE} --no-same-owner && rm ${PACOTE_DO_AGENTE}`, naPasta);
  aoAvancar('instalando as dependências do agente');
  // As opcionais ficam: uma delas é o executável do SDK.
  await incus.executarComSucesso(nome, `${COM_O_NODE} npm ci --omit=dev`, naPasta);
  aoAvancar('instalando o navegador do agente');
  await incus.executarComSucesso(
    nome,
    `${COM_O_NODE} PLAYWRIGHT_BROWSERS_PATH=${PASTA_DOS_NAVEGADORES} ` +
      'node node_modules/playwright-core/cli.js install --with-deps --only-shell chromium',
    naPasta,
  );
  await incus.executarComSucesso(
    nome,
    `chmod -R u=rwX,go=rX ${PASTA_DO_AGENTE} ${PASTA_DOS_NAVEGADORES} && ` +
      `install -d -m 700 -o ${usuario} -g ${usuario} ${PASTA_DE_DADOS_DO_AGENTE}`,
  );
}
