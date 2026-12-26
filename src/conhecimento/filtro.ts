import { LIMITES, TIPOS } from '../../agente/src/anotacoes.ts';
import { eObjeto } from '../json.js';
import type { Projeto } from '../projetos/projetos.js';
import type { Anotacao } from './conhecimento.js';
import { criarCitador } from './nomes.js';

const MAIOR_N = 2 ** 31 - 1; // cabe no `integer` do banco

// De controle, invisíveis (que esconderiam uma chave) e metades de um caractere, que o banco recusa. O braille vazio também não se vê.
const INVISIVEL = /[\p{Cc}\p{Cf}\p{Cs}\p{Default_Ignorable_Code_Point}\u2028\u2029\u2800]/u;
// Dos invisíveis, só o que faz parte de um emoji: o que o deixa colorido e o que junta dois num só.
const DE_EMOJI = /\ufe0f|(?<=\p{Extended_Pictographic}[\p{Emoji_Modifier}\ufe0f]?)\u200d(?=\p{Extended_Pictographic})/gu;
const FORMATOS_DE_CHAVE = [/sk-ant-\w/i, /(?<![a-z0-9])gh[pousr]_\w/i, /github_pat_\w/i, /(?<![A-Z0-9])A[KS]IA[A-Z0-9]{8}/, /BEGIN [A-Z0-9 ]*PRIVATE KEY/i];
const MINIMO_SEM_FRONTEIRA = 8; // um segredo menor que isso aparece por acaso dentro de outras palavras

/** Por que a anotação não pode ser guardada. Ela vem de uma VM: pode ter qualquer forma. O motivo nunca repete o que ela traz. */
export function motivoDaRecusa(anotacao: Anotacao, contexto: { projeto: Projeto; segredos: string[] }): string | undefined {
  const dados: unknown = anotacao;
  if (!eObjeto(dados)) return 'A anotação não é um objeto.';
  if (!eNumero(dados.n)) return 'O número da anotação é inválido.';
  const { sobre } = dados;
  if (sobre !== 'produto' && sobre !== 'tecnico') return 'A anotação precisa ser sobre "produto" ou "tecnico".';
  const problema = problemaDoTexto('O assunto', dados.assunto, LIMITES.assunto)
    ?? (sobre === 'produto' ? problemaDoTexto('O texto', dados.texto, LIMITES.texto, true) : problemaDaTecnica(dados));
  if (problema) return problema;

  const originais = textosDe(anotacao).map(emNfc);
  const textos = originais.flatMap((texto) => [texto, compativel(texto)]);
  if (textos.some(temFormatoDeChave)) return 'A anotação traz algo com o formato de uma chave de acesso.';
  if (contexto.segredos.some((segredo) => textos.some((texto) => trazSegredo(texto, segredo)))) return 'A anotação traz o valor de um segredo do projeto.';
  if (sobre === 'tecnico' && originais.some(criarCitador(contexto.projeto))) {
    return 'Uma anotação técnica não pode citar o nome do projeto, o do repositório nem o identificador.';
  }
  return undefined;
}

const temFormatoDeChave = (texto: string) => FORMATOS_DE_CHAVE.some((formato) => formato.test(texto));

/** De um texto qualquer: ele tem o formato de uma chave ou traz o valor de um dos segredos. */
export function trazChaveOuSegredo(texto: string, segredos: string[]): boolean {
  const formas = [emNfc(texto), compativel(texto)];
  return formas.some((forma) => temFormatoDeChave(forma) || segredos.some((segredo) => trazSegredo(forma, segredo)));
}

/** Como o texto é guardado: conferir outra forma deixaria passar o que só aparece depois. */
export const emNfc = (texto: string) => texto.normalize('NFC');

/** Letras largas e outras variantes viram as comuns, que é como alguém as leria. */
const compativel = (texto: string) => texto.normalize('NFKC').replace(DE_EMOJI, '');

export function eNumero(n: unknown): n is number {
  return Number.isSafeInteger(n) && (n as number) >= 1 && (n as number) <= MAIOR_N;
}

function problemaDaTecnica({ tipo, tecnologias, funcionou, naoFuncionou }: Record<string, unknown>): string | undefined {
  if (!(TIPOS as readonly unknown[]).includes(tipo)) return `O tipo precisa ser um destes: ${TIPOS.join(', ')}.`;
  if (!Array.isArray(tecnologias) || tecnologias.length === 0 || tecnologias.length > LIMITES.tecnologias) {
    return `Informe de 1 a ${LIMITES.tecnologias} tecnologias.`;
  }
  for (const tecnologia of tecnologias as unknown[]) {
    if (!eObjeto(tecnologia)) return 'Cada tecnologia precisa ter um nome.';
    const problema = problemaDoTexto('O nome da tecnologia', tecnologia.nome, LIMITES.nomeDaTecnologia)
      ?? (ausente(tecnologia.versao) ? undefined : problemaDoTexto('A versão da tecnologia', tecnologia.versao, LIMITES.versaoDaTecnologia));
    if (problema) return problema;
  }
  return problemaDoTexto('O que funcionou', funcionou, LIMITES.texto, true)
    ?? (ausente(naoFuncionou) ? undefined : problemaDoTexto('O que não funcionou', naoFuncionou, LIMITES.texto, true));
}

const ausente = (opcional: unknown) => opcional === undefined || opcional === '';

function problemaDoTexto(qual: string, valor: unknown, limite: number, comLinhas = false): string | undefined {
  if (typeof valor !== 'string' || !valor.trim()) return `${qual} precisa ser um texto, e não pode ficar vazio.`;
  const guardado = emNfc(valor);
  if (guardado.length > limite) return `${qual} passa de ${limite} caracteres.`;
  // Um só caractere pode virar dezoito, e conferir o texto inteiro travaria a plataforma. Um texto só de letras acentuadas dobra.
  if (['NFKC', 'NFKD'].some((forma) => valor.normalize(forma).length > 2 * limite)) return `${qual} tem caracteres especiais demais.`;
  const semEmoji = guardado.replace(DE_EMOJI, '');
  if (INVISIVEL.test(comLinhas ? semEmoji.replace(/[\r\n\t]/g, '') : semEmoji)) return `${qual} tem caracteres de controle ou invisíveis.`;
  return undefined;
}

function textosDe(anotacao: Anotacao): string[] {
  if (anotacao.sobre === 'produto') return [anotacao.assunto, anotacao.texto];
  const { assunto, funcionou, naoFuncionou = '', tecnologias } = anotacao;
  return [assunto, funcionou, naoFuncionou, ...tecnologias.flatMap(({ nome, versao = '' }) => [nome, versao, `${nome} ${versao}`])];
}

function trazSegredo(texto: string, segredo: string): boolean {
  const limpo = segredo.trim();
  if (!limpo) return false;
  const semEspacos = (valor: string) => valor.replace(/\s/g, '');
  if (limpo.length >= MINIMO_SEM_FRONTEIRA) {
    const formas = [limpo, compativel(limpo)].map(semEspacos);
    return formas.some((forma) => semEspacos(texto).includes(forma)) || texto.includes(encodeURIComponent(limpo));
  }
  const escapado = limpo.replace(/[\\^$.*+?()[\]{}|]/g, '\\$&');
  return new RegExp(`(?<![\\p{L}\\p{N}])${escapado}(?![\\p{L}\\p{N}])`, 'u').test(texto);
}
