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
