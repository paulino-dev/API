/** Em caracteres, sem os espaços das pontas. Um valor menor, como "true" ou "postgres", aparece por acaso em muito texto. */
export const MINIMO_PROTEGIDO = 10;

const REMOVIDO = '[removido]';
const TAMANHO_DO_COMECO = 8;

/** Dos segredos de teste, os valores que se procuram e se escondem. */
export function protegidos(segredos: Record<string, string>): string[] {
  return Object.values(segredos).filter((valor) => valor.trim().length >= MINIMO_PROTEGIDO);
}

/** Devolve a função que tira os segredos de um texto, inclusive o que ainda está chegando no fim dele. */
export function criarFiltro(segredos: string[]): (texto: string) => string {
  const procurados = segredos.filter(Boolean).sort((a, b) => b.length - a.length); // um pode conter outro
  return (texto) => {
    let limpo = texto;
    for (const segredo of procurados) limpo = limpo.replaceAll(segredo, REMOVIDO);
    for (const segredo of procurados) {
      for (let tamanho = Math.min(segredo.length - 1, limpo.length); tamanho >= TAMANHO_DO_COMECO; tamanho--) {
        if (limpo.endsWith(segredo.slice(0, tamanho))) {
          limpo = limpo.slice(0, -tamanho) + REMOVIDO;
          break;
        }
      }
    }
    return limpo;
  };
}
