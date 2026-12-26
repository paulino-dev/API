import { rm } from 'node:fs/promises';
import { join } from 'node:path';
import { comPastaTemporaria } from '../pasta-temporaria.js';
import type { Receita } from '../receita.js';
import { AMBIENTE_DA_APLICACAO, enviarAmbienteDaAplicacao } from './ambiente-da-aplicacao.js';
import { PACOTE_DO_AGENTE, PASTA_DE_DADOS_DO_AGENTE, PASTA_DO_AGENTE, PASTA_DOS_NAVEGADORES } from './agente.js';
import type { CodigoObtido } from './codigo.js';
import { USUARIO_DA_SALA, type ClienteIncus, type InstanciaIncus } from './incus.js';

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

// Roda como sala, com o código novo em `chegada`. Só os arquivos que mudaram ganham data nova, e a
// compilação da imagem é aproveitada.
export const COMANDO_DE_ATUALIZACAO = [
  'set -e',
  `commit=$(git -C ${PASTA_DA_CHEGADA}/projeto rev-parse HEAD)`,
  `git -C ${PASTA_DO_PROJETO} fetch -q --no-tags ${PASTA_DA_CHEGADA}/projeto HEAD`,
  `for pasta in ${PASTA_DO_PROJETO} ${PASTA_DO_RASCUNHO}; do`,
  // Depois de extrair o pacote, o índice está defasado, e o `reset` regravaria até o que não mudou.
  '  git -C "$pasta" update-index -q --refresh',
  '  git -C "$pasta" reset -q --hard "$commit"',
  // Sem `-x`, para manter o que o git ignora, como `bin` e `obj`.
  '  git -C "$pasta" clean -qfd',
  'done',
  // De onde sai a branch da sala, e até onde o "desfazer" pode voltar.
  `git -C ${PASTA_DO_PROJETO} update-ref refs/sala/origem "$commit"`,
  `git -C ${PASTA_DO_PROJETO} update-ref refs/sala/inicio "$commit"`,
].join('\n');

// Sem `machine-id`, cada clone gera o seu; com o mesmo, todos pediriam o mesmo endereço à rede.
const LIMPEZA = 'apt-get clean && truncate -s 0 /etc/machine-id && rm -f /var/lib/dbus/machine-id';

// A publicação acompanha a aplicação pelo registro. Com o disco do host saturado, o journald travou 96 s ao
// gravar, e a linha esperada chegou atrasada; em memória, ele não depende do disco.
const REGISTRO_EM_MEMORIA =
  'mkdir -p /etc/systemd/journald.conf.d && ' +
  "printf '%s\\n' '[Journal]' 'Storage=volatile' 'RuntimeMaxUse=64M' 'RateLimitIntervalSec=0' " +
  '> /etc/systemd/journald.conf.d/sala.conf';

// Por padrão, o git não espera os objetos chegarem ao disco, e numa queda da VM um deles pode ficar vazio. Isto não salva o
// commit dos últimos segundos: nas medições, ele se perdeu do mesmo jeito (docs/medicoes/fatia-3.md).
const COMMIT_NO_DISCO = 'git config --system core.fsync committed';

const PREFIXO_DA_IMAGEM = 'api-base-';

export function nomeDaImagemBase(projetoId: string): string {
  return `${PREFIXO_DA_IMAGEM}${projetoId}`;
}

/** Ela só fica parada no fim da construção. */
export function projetoDaImagemPronta({ nome, status, config }: InstanciaIncus): string | undefined {
  return nome.startsWith(PREFIXO_DA_IMAGEM) && status === 'Stopped' && config ? nome.slice(PREFIXO_DA_IMAGEM.length) : undefined;
}

export async function construirImagemBase(
  incus: ClienteIncus,
  projetoId: string,
  receita: Receita,
  obterCodigo: () => Promise<CodigoObtido>,
  empacotarAgente: (destino: string) => Promise<void>,
  aoAvancar: (mensagem: string) => void = () => {},
  segredos: Record<string, string> = {}, // os de teste, para o aquecimento
): Promise<void> {
  const nome = nomeDaImagemBase(projetoId);

  if ((await incus.listar()).some((instancia) => instancia.nome === nome)) {
    aoAvancar('removendo a imagem base anterior');
    await incus.remover(nome);
  }

  aoAvancar(`criando a VM a partir de ${receita.imagemBase}`);
  await incus.lancarVm(receita.imagemBase, nome);
  aoAvancar('aguardando o agente da VM');
  await incus.aguardarAgente(nome, LIMITE_DO_AGENTE_MS);

  aoAvancar(`criando o usuário ${USUARIO_DA_SALA.nome}`);
  await incus.executarComSucesso(nome, `useradd -m -u ${USUARIO_DA_SALA.uid} -s /bin/bash ${USUARIO_DA_SALA.nome}`);
  for (const [indice, comando] of receita.preparo.entries()) {
    aoAvancar(`executando o preparo ${indice + 1} de ${receita.preparo.length}`);
    await incus.executarComSucesso(nome, comando);
  }

  aoAvancar('configurando o git da VM');
  await incus.executarComSucesso(nome, COMMIT_NO_DISCO); // depois do preparo, que instala o git
  await prepararCodigo(incus, nome, receita, obterCodigo, aoAvancar, segredos);
  await prepararAgente(incus, nome, empacotarAgente, aoAvancar);

  aoAvancar('configurando o registro da VM');
  await incus.executarComSucesso(nome, REGISTRO_EM_MEMORIA);
  aoAvancar('limpando a VM');
  await incus.executarComSucesso(nome, LIMPEZA);
  aoAvancar('parando a VM');
  await incus.parar(nome);
  aoAvancar('criando o snapshot');
  await incus.criarSnapshot(nome, SNAPSHOT_PRONTO);
  aoAvancar('imagem base pronta');
}

// O código, o rascunho em que o agente trabalha e a primeira compilação, para a sala abrir mais rápido.
async function prepararCodigo(
  incus: ClienteIncus,
  nome: string,
  receita: Receita,
  obterCodigo: () => Promise<CodigoObtido>,
  aoAvancar: (mensagem: string) => void,
  segredos: Record<string, string>,
): Promise<void> {
  const { nome: usuario } = USUARIO_DA_SALA;
  const comoSala = { comoSala: true, pasta: PASTA_DO_PROJETO };

  aoAvancar('preparando as pastas do código');
  // /srv é do root: o usuário da sala não conseguiria criar as pastas.
  await incus.executarComSucesso(nome, `install -d -o ${usuario} -g ${usuario} ${PASTA_DO_PROJETO} ${PASTA_DO_RASCUNHO}`);
  aoAvancar('obtendo o código');
  const { arquivoTar } = await obterCodigo();
  try {
    aoAvancar('enviando o código');
    await incus.enviarArquivo(nome, arquivoTar, PACOTE_NA_VM);
  } finally {
    await rm(arquivoTar, { force: true });
  }
  await incus.executarComSucesso(nome, comandoDeExtracao('/srv', PASTA_DO_PROJETO));

  aoAvancar('criando o rascunho');
  await incus.executarComSucesso(
    nome,
    `git -C ${PASTA_DO_PROJETO} worktree add -q -b ${BRANCH_DO_RASCUNHO} ${PASTA_DO_RASCUNHO}`,
    comoSala,
  );
  if (receita.aquecimento.length === 0) return;
  aoAvancar('enviando o ambiente da aplicação');
  await enviarAmbienteDaAplicacao(incus, nome, receita, segredos);
  for (const [indice, comando] of receita.aquecimento.entries()) {
    aoAvancar(`aquecendo ${indice + 1} de ${receita.aquecimento.length}`);
    await incus.executarComSucesso(nome, comando, { ...comoSala, arquivoDeAmbiente: AMBIENTE_DA_APLICACAO });
  }
  await incus.executarComSucesso(nome, `rm -f ${AMBIENTE_DA_APLICACAO}`); // cada sala recebe o dela
}

// O serviço e o navegador dele são do root: `sala` lê e executa, mas não muda.
async function prepararAgente(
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
  await incus.executarComSucesso(nome, 'npm ci --omit=dev', naPasta);
  aoAvancar('instalando o navegador do agente');
  await incus.executarComSucesso(
    nome,
    `PLAYWRIGHT_BROWSERS_PATH=${PASTA_DOS_NAVEGADORES} ` +
      'node node_modules/playwright-core/cli.js install --with-deps --only-shell chromium',
    naPasta,
  );
  await incus.executarComSucesso(
    nome,
    `chmod -R u=rwX,go=rX ${PASTA_DO_AGENTE} ${PASTA_DOS_NAVEGADORES} && ` +
      `install -d -m 700 -o ${usuario} -g ${usuario} ${PASTA_DE_DADOS_DO_AGENTE}`,
  );
}
