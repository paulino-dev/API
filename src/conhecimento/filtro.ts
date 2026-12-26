import { eObjeto } from '../json.js';
import type { Projeto } from '../projetos/projetos.js';
import type { Anotacao } from './conhecimento.js';

export const TIPOS = ['como-rodar', 'problema', 'dica'] as const;

const LIMITE_DO_ASSUNTO = 120;
const LIMITE_DO_TEXTO = 4000;
const LIMITE_DE_TECNOLOGIAS = 10;
const LIMITE_DO_NOME = 60;
const LIMITE_DA_VERSAO = 30;
const MAIOR_N = 2 ** 31 - 1; // cabe no `integer` do banco

// De controle, invisíveis (que esconderiam uma chave) e metades de um caractere, que o banco recusa.
const INVISIVEL = /[\p{Cc}\p{Cf}\p{Cs}\u2028\u2029]/u;
const FORMATOS_DE_CHAVE = [/sk-ant-\w/i, /(?<![a-z0-9])gh[pousr]_\w/i, /github_pat_\w/i, /(?<![A-Z0-9])A[KS]IA[A-Z0-9]{8}/, /BEGIN [A-Z0-9 ]*PRIVATE KEY/i];
const MINIMO_SEM_FRONTEIRA = 8; // um segredo ou um nome menor que isso aparece por acaso dentro de outras palavras

/** Por que a anotação não pode ser guardada. Ela vem de uma VM: pode ter qualquer forma. O motivo nunca repete o que ela traz. */
export function motivoDaRecusa(anotacao: Anotacao, contexto: { projeto: Projeto; segredos: string[] }): string | undefined {
  const dados: unknown = anotacao;
  if (!eObjeto(dados)) return 'A anotação não é um objeto.';
  if (!eNumero(dados.n)) return 'O número da anotação é inválido.';
  const { sobre } = dados;
  if (sobre !== 'produto' && sobre !== 'tecnico') return 'A anotação precisa ser sobre "produto" ou "tecnico".';
  const problema = problemaDoTexto('O assunto', dados.assunto, LIMITE_DO_ASSUNTO)
    ?? (sobre === 'produto' ? problemaDoTexto('O texto', dados.texto, LIMITE_DO_TEXTO, true) : problemaDaTecnica(dados));
  if (problema) return problema;

  const textos = textosDe(anotacao);
  if (textos.some((texto) => FORMATOS_DE_CHAVE.some((formato) => formato.test(texto)))) return 'A anotação traz algo com o formato de uma chave de acesso.';
  if (contexto.segredos.some((segredo) => textos.some((texto) => trazSegredo(texto, segredo)))) return 'A anotação traz o valor de um segredo do projeto.';
  const { nome, repositorio } = contexto.projeto;
  const nomes = [nome, repositorio.replace(/\/$/, '').replace(/\.git$/i, '').replace(/^.*\//, '')];
  if (sobre === 'tecnico' && nomes.some((qual) => textos.some((texto) => cita(texto, qual)))) {
    return 'Uma anotação técnica não pode citar o nome do projeto nem o do repositório.';
  }
  return undefined;
}

export function eNumero(n: unknown): n is number {
  return Number.isSafeInteger(n) && (n as number) >= 1 && (n as number) <= MAIOR_N;
}

function problemaDaTecnica({ tipo, tecnologias, funcionou, naoFuncionou }: Record<string, unknown>): string | undefined {
  if (!(TIPOS as readonly unknown[]).includes(tipo)) return `O tipo precisa ser um destes: ${TIPOS.join(', ')}.`;
  if (!Array.isArray(tecnologias) || tecnologias.length === 0 || tecnologias.length > LIMITE_DE_TECNOLOGIAS) {
    return `Informe de 1 a ${LIMITE_DE_TECNOLOGIAS} tecnologias.`;
  }
  for (const tecnologia of tecnologias as unknown[]) {
    if (!eObjeto(tecnologia)) return 'Cada tecnologia precisa ter um nome.';
    const problema = problemaDoTexto('O nome da tecnologia', tecnologia.nome, LIMITE_DO_NOME)
      ?? (ausente(tecnologia.versao) ? undefined : problemaDoTexto('A versão da tecnologia', tecnologia.versao, LIMITE_DA_VERSAO));
    if (problema) return problema;
  }
  return problemaDoTexto('O que funcionou', funcionou, LIMITE_DO_TEXTO, true)
    ?? (ausente(naoFuncionou) ? undefined : problemaDoTexto('O que não funcionou', naoFuncionou, LIMITE_DO_TEXTO, true));
}

const ausente = (opcional: unknown) => opcional === undefined || opcional === '';

function problemaDoTexto(qual: string, valor: unknown, limite: number, comLinhas = false): string | undefined {
  if (typeof valor !== 'string' || !valor.trim()) return `${qual} precisa ser um texto, e não pode ficar vazio.`;
  if (valor.length > limite) return `${qual} passa de ${limite} caracteres.`;
  if (INVISIVEL.test(comLinhas ? valor.replace(/[\r\n\t]/g, '') : valor)) return `${qual} tem caracteres de controle ou invisíveis.`;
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
    return semEspacos(texto).includes(semEspacos(limpo)) || texto.includes(encodeURIComponent(limpo));
  }
  const escapado = limpo.replace(/[\\^$.*+?()[\]{}|]/g, '\\$&');
  return new RegExp(`(?<![\\p{L}\\p{N}])${escapado}(?![\\p{L}\\p{N}])`, 'u').test(texto);
}

/** Sem diferenciar maiúsculas, acentos nem como as palavras se juntam: "Minha Loja" é também `minha-loja` e `MinhaLoja`. */
function cita(texto: string, nome: string): boolean {
  const [palavras, procuradas] = [palavrasDe(texto), palavrasDe(nome)];
  if (procuradas.length === 0) return false;
  if (` ${palavras.join(' ')} `.includes(` ${procuradas.join(' ')} `)) return true;
  const junto = procuradas.join('');
  return junto.length >= MINIMO_SEM_FRONTEIRA && palavras.join('').includes(junto);
}

function palavrasDe(texto: string): string[] {
  return texto.normalize('NFKD').replace(/\p{M}/gu, '').replace(/(\p{Ll}|\p{N})(\p{Lu})/gu, '$1 $2').toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
}
