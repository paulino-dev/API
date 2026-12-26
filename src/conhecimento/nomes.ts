import type { Projeto } from '../projetos/projetos.js';

// De tão comuns, não dizem de que projeto se trata: um repositório chamado `api` não pode impedir toda anotação sobre API.
const GENERICAS = [
  'admin', 'api', 'app', 'aplicacao', 'aplicativo', 'back', 'backend', 'cliente', 'client', 'core', 'demo', 'dev', 'front', 'frontend', 'main', 'mobile',
  'monorepo', 'nova', 'novo', 'plataforma', 'portal', 'projeto', 'project', 'server', 'service', 'servico', 'servidor', 'sistema', 'site', 'system', 'test',
  'teste', 'web',
];
const SO_GENERICAS = new RegExp(`^(?:${GENERICAS.join('|')})+$`);
const LIGACOES = /^(?:a|as|da|das|de|do|dos|e|o|os|para)$/; // sobram ao tirar a genérica: "Sistema de Pomar"
const MINIMO_PARA_PROCURAR = 3;

export type Identidade = Pick<Projeto, 'id' | 'nome' | 'repositorio'>;
/** `deUmaPalavra`: não há como estar separado no texto, e juntar palavras vizinhas o acharia por acaso. */
interface Procurado { junto: string; deUmaPalavra: boolean }

/**
 * Se um texto diz de que projeto veio: pelo nome, pelo repositório ou pelo id, como palavras inteiras, juntas ou separadas,
 * também dentro de um identificador, como `MinhaLojaContext`, sem diferenciar maiúsculas nem acentos. Conta também o que
 * sobra deles sem as palavras genéricas das pontas. O que for só de genéricas, ou muito curto, conta apenas nas formas que
 * o identificam.
 */
export function criarCitador({ id, nome, repositorio }: Identidade): (texto: string) => boolean {
  const [dono = '', repo = ''] = repositorio.replace(/\/$/, '').replace(/\.git$/i, '').split('/').slice(-2);
  const procurados = [nome, repo, id].flatMap(procuradosDe);
  const identificam = formasQueIdentificam(id, dono, repo);
  const cita = (texto: string) => {
    const normal = normalizar(texto);
    if (identificam.test(normal)) return true;
    // Separar as palavras custa mais: só quando o nome aparece, inteiro ou não.
    const tudoJunto = normal.replace(/[^\p{L}\p{N}]+/gu, '');
    const presentes = procurados.filter(({ junto }) => tudoJunto.includes(junto));
    if (presentes.length === 0) return false;
    const palavras = palavrasDe(texto);
    return presentes.some(({ junto, deUmaPalavra }) => (
      deUmaPalavra ? palavras.some((partes) => temInteiro(partes, junto)) : temInteiro(palavras.flat(), junto)
    ));
  };
  return (texto) => {
    const semEscapes = tirarEscapes(texto);
    return cita(texto) || (semEscapes !== texto && cita(semEscapes));
  };
}

/** O nome inteiro e, se for outro, o que ele tem de próprio. */
function procuradosDe(nome: string): Procurado[] {
  const partes = palavrasDe(nome).flat();
  const proprias = semGenericas(partes);
  const inteiro = partes.join('');
  const proprio = proprias.join('');
  return [
    ...(inteiro.length >= MINIMO_PARA_PROCURAR && !SO_GENERICAS.test(inteiro) ? [{ junto: inteiro, deUmaPalavra: partes.length === 1 }] : []),
    ...(proprio !== inteiro && proprio.replace(/\P{L}/gu, '').length >= MINIMO_PARA_PROCURAR ? [{ junto: proprio, deUmaPalavra: proprias.length === 1 }] : []),
  ];
}

/** Tira as genéricas do começo e do fim, também a que foi escrita em partes, como "front-end". */
function semGenericas(partes: string[]): string[] {
  let inicio = 0;
  let fim = partes.length;
  for (let i = partes.length; i > 0 && inicio === 0; i--) if (SO_GENERICAS.test(partes.slice(0, i).join(''))) inicio = i;
  while (inicio > 0 && inicio < fim && LIGACOES.test(partes[inicio]!)) inicio++;
  for (let i = inicio; i < partes.length && fim === partes.length; i++) if (SO_GENERICAS.test(partes.slice(i).join(''))) fim = i;
  while (fim < partes.length && fim > inicio && LIGACOES.test(partes[fim - 1]!)) fim--;
  return partes.slice(inicio, fim);
}

/** Os nomes de instância e de imagem, `dono/repositório` e os endereços do dono. */
function formasQueIdentificam(...partes: [id: string, dono: string, repo: string]): RegExp {
  const [id, dono, repo] = partes.map((parte) => escapar(normalizar(parte)));
  return new RegExp([
    `(?<![\\p{L}\\p{N}])(?:(?:api(?:-(?:base|nova|velha))?|sala|preparo|prova)-${id}|${dono}\\s*/\\s*${repo})(?![\\p{L}\\p{N}])`,
    `(?:github\\.com(?::\\d+)?[/:]+(?:(?:orgs|users|repos)/+)?|(?:ghcr\\.io|raw\\.githubusercontent\\.com)/+)${dono}(?![\\p{L}\\p{N}-])`,
    `(?<![\\p{L}\\p{N}-])${dono}\\.github\\.io`,
  ].join('|'), 'u');
}

/** Se partes seguidas, juntas, dão exatamente a procurada. */
function temInteiro(partes: string[], procurada: string): boolean {
  return partes.some((_, inicio) => {
    let junto = '';
    for (let i = inicio; i < partes.length && junto.length < procurada.length; i++) {
      junto += partes[i];
      if (!procurada.startsWith(junto)) return false;
    }
    return junto === procurada;
  });
}

const semAcentos = (texto: string) => texto.normalize('NFKD').replace(/\p{M}/gu, '');
const normalizar = (texto: string) => semAcentos(texto).toLowerCase().replace(/\p{M}/gu, '').replace(/\p{Pd}/gu, '-');
const escapar = (texto: string) => texto.replace(/[\\^$.*+?()[\]{}|]/g, '\\$&');

/** De endereços (`%2F`) e de textos de programa (`\n`). */
function tirarEscapes(texto: string): string {
  return texto.replace(/%([2-7][0-9a-f])/gi, (_, codigo: string) => String.fromCharCode(parseInt(codigo, 16))).replace(/\\[nrt]/g, ' ');
}

// Onde um identificador se divide. Depois de uma sigla, a última maiúscula fica sozinha: ela pode ser o fim da sigla ou o
// começo da palavra seguinte, e quem procura junta as partes.
const LIMITES = new RegExp([
  '(?<=[\\p{Ll}\\p{N}])(?=\\p{Lu})', '(?<=\\p{Lu})(?=\\p{Lu}\\p{Ll})', '(?<=\\p{Lu}\\p{Lu})(?=\\p{Ll})', '(?<=\\p{L})(?=\\p{N})',
].join('|'), 'u');

/** Cada palavra do texto, dividida nas partes dela. */
function palavrasDe(texto: string): string[][] {
  return (semAcentos(texto).match(/[\p{L}\p{N}]+/gu) ?? []).map((palavra) => palavra.split(LIMITES).map(normalizar));
}
