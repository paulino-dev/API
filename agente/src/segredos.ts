/** Em caracteres, sem os espaços das pontas. Um valor menor, como "true" ou "postgres", aparece por acaso em muito texto. */
export const MINIMO_PROTEGIDO = 10;

const REMOVIDO = '[removido]';
const TAMANHO_DO_COMECO = 8; // do que ainda está chegando; de um segredo curto, a metade dele

/** Dos segredos de teste, os valores que se procuram e se escondem. */
export function protegidos(segredos: Record<string, string>): string[] {
  return Object.values(segredos).filter(eProtegido);
}

export function eProtegido(valor: string): boolean {
  return valor.trim().length >= MINIMO_PROTEGIDO;
}

/** Como um segredo aparece num texto, num endereço e num JSON, sem os espaços das pontas. */
export function formasDe(segredo: string): string[] {
  const limpo = segredo.trim();
  return limpo ? [...new Set([limpo, encodeURIComponent(limpo), JSON.stringify(limpo).slice(1, -1)])] : [];
}

/**
 * Devolve a função que tira os segredos de um texto. `chegando`: ele ainda não terminou, e o começo de um segredo no fim
 * dele também sai. Num texto terminado, isso apagaria uma palavra qualquer.
 */
export function criarFiltro(segredos: string[], { chegando = false } = {}): (texto: string) => string {
  const procurados = segredos.flatMap(formasDe).sort((a, b) => b.length - a.length); // um pode conter outro
  return (texto) => {
    let limpo = texto;
    for (const segredo of procurados) limpo = limpo.replaceAll(segredo, REMOVIDO);
    if (!chegando) return limpo;
    for (const segredo of procurados) {
      const menor = Math.min(TAMANHO_DO_COMECO, Math.ceil(segredo.length / 2));
      for (let tamanho = Math.min(segredo.length - 1, limpo.length); tamanho >= menor; tamanho--) {
        if (limpo.endsWith(segredo.slice(0, tamanho))) {
          limpo = limpo.slice(0, -tamanho) + REMOVIDO;
          break;
        }
      }
    }
    return limpo;
  };
}

const MINIMO_DA_SENHA = 6;
const MINIMO_SO_COM_LETRAS = 16;
const LETRA_OU_NUMERO = /[\p{L}\p{N}_]/u;

/**
 * Das senhas de demonstração, as que dá para procurar num texto. Uma curta, ou só com letras, como "admin" e "postgres", é
 * também uma palavra comum: procurá-la recusaria receitas boas e deixaria os registros ilegíveis.
 */
export function senhasProcuradas(senhas: string[]): string[] {
  return senhas.filter((senha) => {
    const limpa = senha.trim();
    return limpa.length >= (/^\p{L}+$/u.test(limpa) ? MINIMO_SO_COM_LETRAS : MINIMO_DA_SENHA);
  });
}

/** Acha a senha inteira, e não como pedaço de outra palavra. Antes dela pode vir o escape de um JSON ou de um endereço. */
export function procurarSenha(senha: string): RegExp {
  const formas = formasDe(senha).sort((a, b) => b.length - a.length).map((forma) => {
    const antes = LETRA_OU_NUMERO.test(forma[0]!) ? '(?<=^|[^\\p{L}\\p{N}_]|\\\\[nrt]|%[0-9A-F]{2})' : '';
    const depois = LETRA_OU_NUMERO.test(forma.at(-1)!) ? '(?![\\p{L}\\p{N}_])' : '';
    return `${antes}${forma.replace(/[\\^$.*+?()[\]{}|/]/g, '\\$&')}${depois}`;
  });
  return new RegExp(formas.join('|'), 'gu');
}
