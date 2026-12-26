import type { Projeto } from '../projetos/projetos.js';

// De tão comuns, não dizem de que projeto se trata: um repositório chamado `api` não pode impedir toda anotação sobre API.
const GENERICAS = [
  'api', 'app', 'aplicacao', 'aplicativo', 'back', 'backend', 'cliente', 'client', 'core', 'demo', 'front', 'frontend', 'main', 'mobile', 'monorepo',
  'plataforma', 'portal', 'projeto', 'project', 'server', 'service', 'servico', 'servidor', 'sistema', 'site', 'system', 'web',
];
const SO_GENERICAS = new RegExp(`^(?:${GENERICAS.join('|')})+$`);

export type Identidade = Pick<Projeto, 'id' | 'nome' | 'repositorio'>;

/**
 * Se um texto diz de que projeto veio: pelo nome, pelo repositório ou pelo id, como palavras inteiras, juntas ou separadas,
 * também dentro de um identificador, como `MinhaLojaContext`, sem diferenciar maiúsculas nem acentos. O que for só de palavras genéricas conta apenas nas formas que o identificam.
 */
export function criarCitador({ id, nome, repositorio }: Identidade): (texto: string) => boolean {
  const [dono = '', repo = ''] = repositorio.replace(/\/$/, '').replace(/\.git$/i, '').split('/').slice(-2);
  const procurados = [nome, repo, id].map((qual) => palavrasDe(qual).join('')).filter((junto) => junto && !SO_GENERICAS.test(junto));
  const [doId, doDono, doRepo] = [id, dono, repo].map((parte) => escapar(normalizar(parte)));
  const identificam = new RegExp([
    `(?<![\\p{L}\\p{N}])(?:(?:api(?:-(?:base|nova|velha))?|sala|preparo|prova)-${doId}|${doDono}\\s*/\\s*${doRepo})(?![\\p{L}\\p{N}])`, // instâncias, imagens e dono/repositório
    `github\\.com(?::\\d+)?[/:]+${doDono}(?![\\p{L}\\p{N}-])`,
  ].join('|'), 'u');
  return (texto) => {
    const normal = normalizar(texto);
    if (identificam.test(normal)) return true;
    // Separar as palavras custa mais: só quando o nome aparece, inteiro ou não.
    const junto = normal.replace(/[^\p{L}\p{N}]+/gu, '');
    const presentes = procurados.filter((procurado) => junto.includes(procurado));
    if (presentes.length === 0) return false;
    const palavras = palavrasDe(texto);
    return presentes.some((procurado) => temInteiro(palavras, procurado));
  };
}

/** Se palavras seguidas, juntas, dão exatamente a procurada. */
function temInteiro(palavras: string[], procurada: string): boolean {
  return palavras.some((_, inicio) => {
    let junto = '';
    for (let i = inicio; i < palavras.length && junto.length < procurada.length; i++) {
      junto += palavras[i];
      if (!procurada.startsWith(junto)) return false;
    }
    return junto === procurada;
  });
}

const semAcentos = (texto: string) => texto.normalize('NFKD').replace(/\p{M}/gu, '');
const normalizar = (texto: string) => semAcentos(texto).toLowerCase().replace(/\p{M}/gu, '').replace(/\p{Pd}/gu, '-');

/**
 * Um identificador se divide onde a maiúscula começa outra palavra. Depois de uma sigla, a última maiúscula fica sozinha:
 * ela pode ser o fim da sigla ou o começo da palavra seguinte, e quem procura junta as partes.
 */
function palavrasDe(texto: string): string[] {
  const separado = semAcentos(texto).replace(/(?<=[\p{Ll}\p{N}])(?=\p{Lu})|(?<=\p{Lu})(?=\p{Lu}\p{Ll})|(?<=\p{Lu}\p{Lu})(?=\p{Ll})/gu, ' ');
  return normalizar(separado).match(/[\p{L}\p{N}]+/gu) ?? [];
}

const escapar = (texto: string) => texto.replace(/[\\^$.*+?()[\]{}|]/g, '\\$&');
