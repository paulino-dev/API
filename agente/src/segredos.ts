const REMOVIDO = '[removido]';
const TAMANHO_DO_COMECO = 8;

/** Devolve a função que tira os segredos de um texto, inclusive o que ainda está chegando no fim dele. */
export function criarFiltro(segredos: string[]): (texto: string) => string {
  const procurados = segredos.filter(Boolean);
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
