import { eProtegido, protegidos } from '../../agente/src/segredos.ts';
import { eObjeto } from '../json.js';
import type { Cifra } from '../seguranca/cifra.js';
import { ErroDeProjeto, ErroDeSegredoIlegivel } from './erro.js';

/** Por nome, o valor cifrado: como estão no banco. */
export type SegredosCifrados = Record<string, string>;

const FORMATO_DO_NOME = /^[A-Z_][A-Z0-9_]*$/;
const LIMITE_DO_NOME = 100;
/** Os LD_ que o carregador de programas do Linux lê (ld.so). Outros são da aplicação, como o LD_SDK_KEY do LaunchDarkly. */
const DO_CARREGADOR = [
  'ASSUME_KERNEL', 'AUDIT', 'BIND_NOT', 'BIND_NOW', 'DEBUG', 'DEBUG_OUTPUT', 'DYNAMIC_WEAK', 'HWCAP_MASK', 'LIBRARY_PATH', 'ORIGIN_PATH',
  'POINTER_GUARD', 'PREFER_MAP_32BIT_EXEC', 'PRELOAD', 'PROFILE', 'PROFILE_OUTPUT', 'SHOW_AUXV', 'TRACE_LOADED_OBJECTS', 'USE_LOAD_BIAS',
  'VERBOSE', 'WARN',
];
/** Nem a receita pode definir estes: os que o bash não deixa mudar, e os que a plataforma dá aos comandos. */
const SEMPRE_RESERVADOS = 'BASHOPTS|BASH_VERSINFO|SHELLOPTS|UID|EUID|PPID|COMMIT_ANTERIOR|DEMONSTRACAO_SENHA_\\d+';
export const NOME_RESERVADO = new RegExp(`^(?:${SEMPRE_RESERVADOS})$`);
/**
 * Os que não seriam só da aplicação:
 * - os que o bash não deixa mudar (BASHOPTS, SHELLOPTS, UID, EUID, PPID) fariam falhar a leitura do arquivo de ambiente;
 * - os que ele mesmo preenche (RANDOM, SECONDS, PWD…) chegariam com outro valor;
 * - os que mudam como o shell lê e executa (IFS, PS4, PROMPT_COMMAND, BASH_ENV, ENV…) ou o que todo programa carrega
 *   (PATH, HOME, LD_PRELOAD, NODE_OPTIONS…) quebrariam os comandos da receita;
 * - COMMIT_ANTERIOR e DEMONSTRACAO_SENHA_1, _2… são dados pela plataforma aos comandos da receita.
 */
const NOMES_DO_SISTEMA = new RegExp(`^(?:${[
  'BASH.*', SEMPRE_RESERVADOS,
  'COMP_(?:CWORD|KEY|LINE|POINT|TYPE|WORDBREAKS|WORDS)', 'DIRSTACK', 'EPOCH(?:REALTIME|SECONDS)', 'FUNCNAME', 'GROUPS', 'HISTCMD', 'LINENO', 'MAPFILE', 'OLDPWD', 'OPTARG', 'OPTIND', 'PIPESTATUS', 'PWD',
  'RANDOM', 'REPLY', 'SECONDS', 'SHLVL', 'SRANDOM', '_+',
  'CDPATH', 'ENV', 'GLOBIGNORE', 'IFS', 'POSIXLY_CORRECT', 'PROMPT_COMMAND', 'PS[0-4]', 'TMOUT',
  'HOME', `LD_(?:${DO_CARREGADOR.join('|')})`, 'LOGNAME', 'NODE_OPTIONS', 'PATH', 'SHELL', 'USER',
].join('|')})$`);
const MAXIMO = 20;
const MAXIMO_DE_ANTIGOS = 50;
const LIMITE_DO_VALOR_EM_BYTES = 4096;
export const CARACTERE_INVALIDO = /(?!\t)\p{Cc}|\p{Cs}/u; // o systemd ignoraria a variável
const JA_REMOVIDO = 'um valor já removido';

/** `antigos`: os valores trocados ou removidos, que as salas abertas ainda podem ter. Só servem para procurar no que sai delas. */
export interface SegredosGuardados { segredos: SegredosCifrados; antigos: string[] }

const recusa = (mensagem: string) => new ErroDeProjeto(mensagem, 'segredosDeTeste');

/**
 * Os guardados com as mudanças pedidas: valor novo; vazio, que mantém o que existe; ou `null`, que tira. As mensagens só
 * citam o nome. `avisos`: o que deixou de poder ser procurado, porque não pôde ser lido.
 */
export function mudarSegredos(guardados: SegredosGuardados, mudancas: unknown, cifra: Cifra): SegredosGuardados & { avisos: string[] } {
  if (!eObjeto(mudancas)) throw recusa('Os segredos de teste são inválidos.');
  const novos = new Map(Object.entries(guardados.segredos));
  const saem = new Map<string, string>();
  for (const [nome, valor] of Object.entries(mudancas)) {
    if (!FORMATO_DO_NOME.test(nome) || nome.length > LIMITE_DO_NOME) {
      throw recusa(`Nos nomes, use letras maiúsculas sem acento, números e "_", sem começar por número, até ${LIMITE_DO_NOME} caracteres.`);
    }
    if (NOMES_DO_SISTEMA.test(nome)) throw recusa(`${nome}: este nome é do sistema da sala. Use outro.`);
    const antigo = novos.get(nome);
    if (valor === '') {
      if (antigo === undefined) throw recusa(`${nome}: informe o valor.`);
      continue;
    }
    if (valor === null) novos.delete(nome);
    else novos.set(nome, cifra.cifrar(exigirValor(nome, valor)));
    if (antigo !== undefined) saem.set(nome, antigo);
  }
  if (novos.size > MAXIMO) throw recusa(`Um projeto pode ter até ${MAXIMO} segredos de teste.`);

  const perdidos = new Set<string>();
  const antigos = new Map<string, string>(); // por valor, para não repetir
  for (const [qual, cifrado] of [...guardados.antigos.map((cifrado) => [JA_REMOVIDO, cifrado] as const), ...saem]) {
    const valor = tentarDecifrar(cifra, cifrado);
    if (valor === undefined) perdidos.add(qual);
    else if (eProtegido(valor)) {
      antigos.delete(valor); // volta como o mais novo
      antigos.set(valor, cifrado);
    }
  }
  for (const cifrado of novos.values()) antigos.delete(tentarDecifrar(cifra, cifrado) ?? '');
  return { segredos: Object.fromEntries(novos), antigos: [...antigos.values()].slice(-MAXIMO_DE_ANTIGOS), avisos: [...perdidos].map(avisoDoPerdido) };
}

const avisoDoPerdido = (qual: string) => (
  `${qual === JA_REMOVIDO ? 'Um valor já removido' : `O valor antigo de ${qual}`} não pôde ser lido, e a plataforma não o procura mais no que sai ` +
  'das salas. Confira as que estavam abertas: os envios que pararam por isso seguem, sem essa conferência, na próxima mudança ou no ' +
  'encerramento da sala, ou quando a chave do GitHub for trocada. Os de uma sala já encerrada esperam a plataforma reiniciar.'
);

/**
 * Um segredo de teste vai para a sala, onde a chave do projeto não pode entrar. Os antigos contam: as salas abertas ainda
 * podem tê-los. `mudancas`: diz de quem é o erro.
 */
export function recusarChaves(
  { segredos, antigos }: SegredosGuardados, mudancas: Record<string, unknown>, chaves: { github?: string; anthropic?: string }, cifra: Cifra,
): void {
  const chaveIgual = (cifrado: string) => {
    const valor = tentarDecifrar(cifra, cifrado)?.trim();
    return (['github', 'anthropic'] as const).find((qual) => valor !== undefined && valor === chaves[qual]);
  };
  for (const [nome, cifrado] of Object.entries(segredos)) {
    const campo = chaveIgual(cifrado);
    if (!campo) continue;
    if (mudancas[nome]) throw recusa(`${nome}: este valor é uma chave do projeto, que não pode entrar na sala.`);
    throw new ErroDeProjeto(`Esta chave é igual ao segredo de teste ${nome}, que entra nas salas. Use outra.`, campo);
  }
  const campo = antigos.map(chaveIgual).find(Boolean);
  if (campo) throw new ErroDeProjeto('Esta chave já foi um segredo de teste do projeto, e as salas abertas ainda podem tê-la. Use outra.', campo);
}

export function tentarDecifrar(cifra: Cifra, cifrado: string): string | undefined {
  try {
    return cifra.decifrar(cifrado);
  } catch {
    return undefined;
  }
}

function exigirValor(nome: string, valor: unknown): string {
  if (typeof valor !== 'string') throw recusa(`${nome}: o valor precisa ser um texto.`);
  if (Buffer.byteLength(valor) > LIMITE_DO_VALOR_EM_BYTES) throw recusa(`${nome}: o valor passa de 4 KB.`);
  if (CARACTERE_INVALIDO.test(valor)) throw recusa(`${nome}: o valor não pode ter quebra de linha nem outros caracteres de controle.`);
  return valor;
}

export function nomesDosSegredos(cifrados: SegredosCifrados): string[] {
  return Object.keys(cifrados).sort();
}

/** Por nome, os valores. Lança se algum não puder ser lido. */
export function abrirSegredos(projetoId: string, cifrados: SegredosCifrados, cifra: Cifra): Record<string, string> {
  const pares = nomesDosSegredos(cifrados).map((nome) => [nome, tentarDecifrar(cifra, cifrados[nome]!)] as const);
  const ilegiveis = pares.filter(([, valor]) => valor === undefined).map(([nome]) => nome);
  if (ilegiveis.length > 0) {
    throw ilegivel(projetoId, ilegiveis.join(', '), `Cadastre de novo, em Administração, o valor de: ${ilegiveis.join(', ')}.`);
  }
  return Object.fromEntries(pares as [string, string][]);
}

/** O que procurar no que sai das salas, com os valores antigos. Lança se algum não puder ser lido: nada sairia conferido. */
export function abrirProtegidos(projetoId: string, { segredos, antigos }: SegredosGuardados, cifra: Cifra): string[] {
  const atuais = protegidos(abrirSegredos(projetoId, segredos, cifra));
  const abertos = antigos.map((cifrado) => tentarDecifrar(cifra, cifrado));
  if (abertos.includes(undefined)) {
    throw ilegivel(projetoId, JA_REMOVIDO, `Era ${JA_REMOVIDO}: para seguir sem ele, cadastre, troque ou remova um segredo em Administração.`);
  }
  return [...atuais, ...abertos as string[]];
}

function ilegivel(projetoId: string, quais: string, oQueFazer: string): ErroDeSegredoIlegivel {
  console.warn(`Aviso: no projeto "${projetoId}", não foi possível decifrar o segredo de teste: ${quais}.`);
  return new ErroDeSegredoIlegivel(`Um segredo de teste do projeto não pôde ser lido. ${oQueFazer}`);
}
