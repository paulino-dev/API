import { fileURLToPath } from 'node:url';
import { PREFIXO_DOS_SEGREDOS } from '../../agente/src/configuracao.ts';
import type { Executor } from '../comando.js';
import type { Projeto } from '../projetos/projetos.js';
import type { Receita } from '../receita.js';
import { USUARIO_DA_SALA } from './incus.js';

// O serviço do agente dentro da VM: onde fica, o que recebe e como inicia.

const PASTA_LOCAL = fileURLToPath(new URL('../../agente', import.meta.url));

export const PASTA_DO_AGENTE = '/srv/agente';
export const PASTA_DOS_NAVEGADORES = '/srv/navegadores';
export const PASTA_DE_DADOS_DO_AGENTE = '/srv/agente-dados';
export const UNIDADE_DO_AGENTE = 'api-agente';
/** O Node do agente. O projeto pode ter outro, e é o dele que fica no PATH. */
export const PASTA_DO_NODE = '/usr/local/node';
export const PACOTE_DO_AGENTE = 'agente.tar.gz';

const AMBIENTE = '/etc/api-agente.env';
const NOME_DO_AMBIENTE = 'api-agente.env';
const NOME_DA_DEMONSTRACAO = 'demonstracao.json';
const NOME_DO_CONHECIMENTO = 'conhecimento.json';
// Só o root entra: o arquivo com o token não fica legível para `sala` em nenhum momento.
const PASTA_DE_ENVIO = '/srv/envio-do-agente';

export const DEPENDENCIAS_DIFERENTES = 'dependencias-diferentes';

export const PREPARO_DO_ENVIO = `rm -rf ${PASTA_DE_ENVIO} && install -d -m 700 -o root -g root ${PASTA_DE_ENVIO}`;
export const ENVIOS = {
  pacote: `${PASTA_DE_ENVIO}/${PACOTE_DO_AGENTE}`,
  ambiente: `${PASTA_DE_ENVIO}/${NOME_DO_AMBIENTE}`,
  demonstracao: `${PASTA_DE_ENVIO}/${NOME_DA_DEMONSTRACAO}`,
  conhecimento: `${PASTA_DE_ENVIO}/${NOME_DO_CONHECIMENTO}`,
} as const;

// Os dois só vêm quando há o que mandar.
const instalarSeVeio = (nome: string) =>
  `[ ! -f ${nome} ] || install -m 600 -o ${USUARIO_DA_SALA.nome} -g ${USUARIO_DA_SALA.nome} ${nome} ${PASTA_DE_DADOS_DO_AGENTE}/${nome}`;

// As dependências são as da imagem; o código, o que acabou de chegar.
export const INSTALACAO_DO_AGENTE = [
  'set -e',
  `trap 'rm -rf ${PASTA_DE_ENVIO}' EXIT`,
  `cd ${PASTA_DE_ENVIO}`,
  `tar -xzf ${PACOTE_DO_AGENTE} --no-same-owner`,
  'chmod -R u=rwX,go=rX src',
  `mkdir -p ${PASTA_DO_AGENTE}`,
  `rm -rf ${PASTA_DO_AGENTE}/src`,
  `mv src ${PASTA_DO_AGENTE}/src`,
  `install -m 600 -o root -g root ${NOME_DO_AMBIENTE} ${AMBIENTE}`,
  instalarSeVeio(NOME_DA_DEMONSTRACAO), // a captura de tela entra com os usuários dele
  instalarSeVeio(NOME_DO_CONHECIMENTO),
  `cmp -s package-lock.json ${PASTA_DO_AGENTE}/package-lock.json || echo ${DEPENDENCIAS_DIFERENTES}`,
].join('\n');

export const INICIO_DO_AGENTE =
  `systemd-run --unit ${UNIDADE_DO_AGENTE} --uid ${USUARIO_DA_SALA.nome} --working-directory ${PASTA_DO_AGENTE} ` +
  `--property EnvironmentFile=${AMBIENTE} --property Restart=on-failure --property RestartSec=2 ` +
  `--property TimeoutStopSec=15 ${PASTA_DO_NODE}/bin/node src/principal.ts`;

/** Grava em `destino` o código do serviço e as dependências declaradas, sem `node_modules`. */
export async function empacotarAgente(executor: Executor, destino: string): Promise<void> {
  const argumentos = ['-czf', destino, '-C', PASTA_LOCAL, 'package.json', 'package-lock.json', 'src'];
  const { codigo, erro } = await executor('tar', argumentos);
  if (codigo !== 0) throw new Error(`Falha ao empacotar o serviço do agente: ${erro.trim() || `código ${codigo}`}`);
}

export interface DadosDoAmbiente {
  token: string;
  projeto: Pick<Projeto, 'modelo'>;
  receita: Receita;
  segredos?: Record<string, string>; // os de teste, por nome
  modo?: 'prova';                    // sem ele, o serviço é o de uma sala
}

/** O conteúdo do EnvironmentFile. As variáveis estão descritas em agente/src/principal.ts. */
export function montarAmbienteDoAgente({ token, projeto, receita, segredos = {}, modo }: DadosDoAmbiente): string {
  const { caminho, status, limiteSegundos } = receita.prontidao;
  return paraEnvironmentFile({
    ...Object.fromEntries(Object.entries(receita.variaveis).filter(([nome]) => nome.startsWith('DOTNET_'))),
    ...ambienteComum(token, projeto, segredos),
    ...(modo && { API_AGENTE_MODO: modo }),
    API_AGENTE_RECEITA: JSON.stringify({
      ...receita.agente, porta: receita.porta, prontidao: { caminho, status, limiteSegundos },
      ...(receita.apoio && { apoio: receita.apoio.map(({ nome, porta, caminhos }) => ({ nome, porta, caminhos })) }),
    }),
  });
}

/** O da VM em que o agente descobre como rodar o projeto. Só ela tem este modo: uma sala não pode pedi-lo. `demonstracao`: já há usuários. */
export function montarAmbienteDoPreparo({ token, projeto, segredos, demonstracao = false }: {
  token: string; projeto: Pick<Projeto, 'modelo' | 'dadosFicticios'>; segredos: Record<string, string>; demonstracao?: boolean;
}): string {
  const tem = { dadosFicticios: Boolean(projeto.dadosFicticios), demonstracao };
  return paraEnvironmentFile({ ...ambienteComum(token, projeto, segredos), API_AGENTE_MODO: 'preparo', API_AGENTE_PREPARO: JSON.stringify(tem) });
}

function ambienteComum(token: string, { modelo }: Pick<Projeto, 'modelo'>, segredos: Record<string, string>): Record<string, string> {
  return {
    PATH: '/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin',
    HOME: `/home/${USUARIO_DA_SALA.nome}`,
    LANG: 'C.UTF-8',
    PLAYWRIGHT_BROWSERS_PATH: PASTA_DOS_NAVEGADORES,
    API_AGENTE_TOKEN: token,
    API_AGENTE_MODELO: modelo,
    API_AGENTE_DADOS: PASTA_DE_DADOS_DO_AGENTE,
    ...Object.fromEntries(Object.entries(segredos).map(([nome, valor]) => [`${PREFIXO_DOS_SEGREDOS}${nome}`, valor])),
  };
}

/** O que o systemd lê com `EnvironmentFile`, e o shell, com `.`: os dois entendem o mesmo. */
export function paraEnvironmentFile(variaveis: Record<string, string>): string {
  return Object.entries(variaveis).map(([nome, valor]) => `${nome}=${escaparParaEnvironmentFile(valor)}\n`).join('');
}

/** Entre aspas duplas, o systemd só interpreta a barra invertida, e só antes destes caracteres (systemd.exec). */
export function escaparParaEnvironmentFile(valor: string): string {
  if (valor.includes('\0')) throw new Error('Um valor do ambiente tem um caractere nulo.');
  return `"${valor.replace(/[\\"$`]/g, '\\$&')}"`;
}
