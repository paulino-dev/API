import type { RotaDoApoio } from '../../agente/src/rotas.ts';
import { eObjeto } from '../json.js';
import type { Receita } from '../receita.js';
import type { EstadoDaSala, EtapaDaCriacao, Prontidao, Sala } from './gerente.js';
import type { InstanciaIncus } from './incus.js';

// Traduz entre `Sala` e a instância do Incus: o nome e as chaves `user.api.*`.

const ESTADOS: readonly string[] = ['criando', 'pronta', 'pausada', 'desligada', 'falhou'] satisfies EstadoDaSala[];
const ETAPAS: readonly EtapaDaCriacao[] = ['vm', 'codigo', 'servicos', 'aplicacao', 'dados', 'agente'];
const FORMATO_DO_ID = /^[0-9a-f]{8}$/;
const FORMATO_DO_NOME = /^sala-[a-z0-9-]{1,20}-([0-9a-f]{8})$/;
const CHAVE_DA_APLICACAO = 'user.api.aplicacao';
const CHAVE_DO_PORTAO = 'user.api.portao';
const CHAVE_DA_PARTIDA = 'user.api.partida';

/** O agente desta sala fala com a Anthropic pela plataforma. Nas de antes, a chave ficava na VM. */
export const MARCA_DO_PORTAO: [chave: string, valor: string] = [CHAVE_DO_PORTAO, '1'];

// A VM em que uma receita é provada: não é uma sala, mas é montada como uma e ocupa a máquina do mesmo jeito.
const FORMATO_DO_NOME_DA_PROVA = /^prova-([a-z0-9-]{1,20})-([0-9a-f]{8})$/;
/** Já vai na cópia: sem ela, a VM não é tida como da plataforma, e nunca é apagada por ela. */
export const MARCA_DA_PROVA: [chave: string, valor: string] = ['user.api.prova', '1'];

export function nomeDaProva(projetoId: string, id: string): string {
  return `prova-${projetoId}-${id}`;
}

export function lerNomeDaProva(nome: string): { projetoId: string; id: string } | undefined {
  const [, projetoId, id] = FORMATO_DO_NOME_DA_PROVA.exec(nome) ?? [];
  return projetoId && id ? { projetoId, id } : undefined;
}

// A VM em que o agente descobre como rodar um projeto. Fica entre um pedido e outro, desligada.
const FORMATO_DO_NOME_DO_PREPARO = /^preparo-([a-z0-9-]{1,20})-([0-9a-f]{8})$/;
/** Já vai na criação, pelo mesmo motivo da de prova. */
export const MARCA_DO_PREPARO: [chave: string, valor: string] = ['user.api.preparo', '1'];

export function nomeDoPreparo(projetoId: string, id: string): string {
  return `preparo-${projetoId}-${id}`;
}

export function lerNomeDoPreparo(nome: string): { projetoId: string; id: string } | undefined {
  const [, projetoId, id] = FORMATO_DO_NOME_DO_PREPARO.exec(nome) ?? [];
  return projetoId && id ? { projetoId, id } : undefined;
}

const VAGA_DO_PREPARO = 'preparo:';
/** Entre os que ocupam a máquina, o preparo do projeto, com qualquer VM dele. Não se confunde com o id de uma sala. */
export const vagaDoPreparo = (projetoId: string) => `${VAGA_DO_PREPARO}${projetoId}`;
export const eVagaDePreparo = (ocupante: string) => ocupante.startsWith(VAGA_DO_PREPARO);

// O `status` do Incus.
export const LIGADA = 'Running';
export const CONGELADA = 'Frozen';
export const DESLIGADA = 'Stopped';

/** Em que partida da workstation a VM foi ligada. O Incus pode ligá-la de novo na seguinte, mas sem a aplicação. */
export function marcaDaPartida(partida: string): [chave: string, valor: string] {
  return [CHAVE_DA_PARTIDA, partida];
}

const LINHAS_DO_MOTIVO = 40;
// O motivo é gravado por um argumento de linha de comando, que tem limite de tamanho.
const BYTES_DO_MOTIVO = 8 * 1024;
const BYTES_DO_INICIO_DO_MOTIVO = 2 * 1024;
const CORTE = '\n[…]\n';

export function nomeDaInstancia(projetoId: string, id: string): string {
  return `sala-${projetoId}-${id}`;
}

export function eIdDeSala(id: string): boolean {
  return FORMATO_DO_ID.test(id);
}

// O estado vem por último: enquanto ele falta, a sala conta como em criação.
export function paraConfiguracao(campos: Partial<Sala>): [chave: string, valor: string][] {
  const valores: [string, string | undefined][] = [
    ['user.api.projeto', campos.projetoId],
    ['user.api.branch', campos.branch],
    ['user.api.commit', campos.commit],
    ['user.api.criada-em', campos.criadaEm],
    ['user.api.etapa', campos.etapa],
    ['user.api.tempos', campos.temposMs && JSON.stringify(campos.temposMs)],
    ['user.api.motivo', campos.motivoDaFalha],
    ['user.api.estado', campos.estado],
  ];
  return valores.filter((par): par is [string, string] => Boolean(par[1]));
}

/** Onde a aplicação responde, segundo a receita com que a sala foi montada: a do projeto pode mudar depois. */
export interface AplicacaoDaSala { porta: number; apoio?: RotaDoApoio[]; prontidao: Prontidao }

export function configuracaoDaAplicacao(receita: Pick<Receita, 'porta' | 'prontidao' | 'apoio'>): [chave: string, valor: string] {
  const { prontidao: { caminho, status } } = receita;
  return [CHAVE_DA_APLICACAO, JSON.stringify({ ...portasDaReceita(receita), caminho, status })];
}

/** O que o endereço da sala leva, além da máquina. Só entram os processos de apoio que atendem algum caminho. */
export function portasDaReceita({ porta, apoio = [] }: Pick<Receita, 'porta' | 'apoio'>): { porta: number; apoio?: RotaDoApoio[] } {
  const rotas = apoio.flatMap(({ porta, caminhos }) => (caminhos?.length ? [{ porta, caminhos }] : []));
  return { porta, ...(rotas.length > 0 && { apoio: rotas }) };
}

/** `sala` falta na instância que o Incus ainda cria ou remove: não há como mostrá-la, mas ela ocupa a máquina. */
export interface InstanciaDeSala {
  id: string;
  nome: string;
  status: string;
  ipv4?: string;
  sala?: Sala;                        // com o estado de fato, que pode não ser o gravado
  estadoGravado?: EstadoDaSala;
  aplicacao?: AplicacaoDaSala;
  comPortao?: boolean;
}

/** Devolve undefined quando a instância não é uma sala ou, com `prova`, uma VM de prova. `partida`: a atual da workstation. */
export function lerInstancia({ nome, status, config, ipv4 }: InstanciaIncus, partida?: string, prova = false): InstanciaDeSala | undefined {
  const id = prova ? lerNomeDaProva(nome)?.id : FORMATO_DO_NOME.exec(nome)?.[1];
  if (!id) return undefined;
  if (!config) return { id, nome, status };
  if (prova && !config[MARCA_DA_PROVA[0]]) return undefined;
  // O nome não diz de que projeto é: `x-y` também poderia ser o projeto `x`. Vazio, a criação parou antes de gravá-lo.
  const projetoId = config['user.api.projeto'] ?? '';
  if (projetoId && nome !== (prova ? nomeDaProva : nomeDaInstancia)(projetoId, id)) return undefined;
  const aplicacao = lerAplicacao(config[CHAVE_DA_APLICACAO]);
  const comPortao = config[CHAVE_DO_PORTAO] === MARCA_DO_PORTAO[1];
  const sala = lerSala(id, projetoId, config);
  const estadoGravado = sala.estado;
  const daPartida = config[CHAVE_DA_PARTIDA];
  sala.estado = estadoDeFato(estadoGravado, status, Boolean(partida && daPartida && daPartida !== partida));
  return { id, nome, status, sala, estadoGravado, comPortao, ...(ipv4 && { ipv4 }), ...(aplicacao && { aplicacao }) };
}

/** Só `Stopped` diz que a VM está desligada: o Incus tem outros estados para quando não consegue saber. */
function estadoDeFato(gravado: EstadoDaSala, status: string, deOutraPartida: boolean): EstadoDaSala {
  if (gravado !== 'pronta' && gravado !== 'pausada') return gravado;
  if (status === DESLIGADA || deOutraPartida) return 'desligada';
  return status === CONGELADA ? 'pausada' : gravado;
}

function lerSala(id: string, projetoId: string, config: Record<string, string>): Sala {
  const estado = lerEstado(config['user.api.estado']);
  const etapa = ETAPAS.find((e) => e === config['user.api.etapa']);
  const motivoDaFalha = config['user.api.motivo'];
  return {
    id,
    projetoId,
    branch: config['user.api.branch'] ?? '',
    commit: config['user.api.commit'] ?? '',
    estado,
    ...(etapa && (estado === 'criando' || estado === 'falhou') && { etapa }),
    ...(motivoDaFalha && estado === 'falhou' && { motivoDaFalha }),
    criadaEm: config['user.api.criada-em'] ?? '',
    temposMs: lerTempos(config['user.api.tempos']),
  };
}

function lerAplicacao(valor: string | undefined): AplicacaoDaSala | undefined {
  const { porta, caminho, status, apoio } = lerObjeto(valor);
  if (typeof porta !== 'number' || typeof caminho !== 'string' || typeof status !== 'number') return undefined;
  if (apoio !== undefined && !(Array.isArray(apoio) && apoio.every(eRota))) return undefined;
  return { porta, ...(apoio && { apoio }), prontidao: { caminho, status } };
}

function eRota(valor: unknown): valor is RotaDoApoio {
  return eObjeto(valor) && typeof valor.porta === 'number' && Array.isArray(valor.caminhos) &&
    valor.caminhos.every((caminho) => typeof caminho === 'string');
}

function lerEstado(valor: string | undefined): EstadoDaSala {
  return valor !== undefined && ESTADOS.includes(valor) ? (valor as EstadoDaSala) : 'criando';
}

function lerTempos(valor: string | undefined): Sala['temposMs'] {
  const dados = lerObjeto(valor);
  const tempos: Sala['temposMs'] = {};
  for (const etapa of ETAPAS) {
    const tempo = dados[etapa];
    if (typeof tempo === 'number') tempos[etapa] = tempo;
  }
  return tempos;
}

function lerObjeto(valor: string | undefined): Record<string, unknown> {
  try {
    const dados: unknown = JSON.parse(valor ?? '{}');
    return eObjeto(dados) ? dados : {};
  } catch {
    return {};
  }
}

/** Só a que ficou pronta pode ter o que guardar: antes disso, ninguém mexeu no código dela. */
export function temAlteracoes({ estado }: Sala): boolean {
  return estado === 'pronta' || estado === 'pausada' || estado === 'desligada';
}

// Mantém a primeira linha, que diz o que falhou, e o fim, onde costuma estar a causa.
export function resumirFalha(erro: unknown): string {
  const texto = (erro instanceof Error ? erro.message : String(erro))
    .replace(/\u001b\[[0-9;?]*[A-Za-z]/g, '')
    .replace(/\r\n?/g, '\n')
    .replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, '')
    .trim();
  const [primeira = '', ...demais] = texto.split('\n');
  const resumo =
    demais.length > LINHAS_DO_MOTIVO
      ? `${primeira}${CORTE}${demais.slice(-LINHAS_DO_MOTIVO).join('\n')}`
      : texto;

  const bytes = Buffer.from(resumo);
  if (bytes.length <= BYTES_DO_MOTIVO) return resumo;
  const bytesDoFim = BYTES_DO_MOTIVO - BYTES_DO_INICIO_DO_MOTIVO - Buffer.byteLength(CORTE);
  // O corte pode cair no meio de um caractere, que vira U+FFFD.
  const inicio = bytes.subarray(0, BYTES_DO_INICIO_DO_MOTIVO).toString().replace(/\uFFFD+$/, '');
  const fim = bytes.subarray(-bytesDoFim).toString().replace(/^\uFFFD+/, '');
  return `${inicio}${CORTE}${fim}`;
}
