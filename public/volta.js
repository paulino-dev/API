const INICIO = '/_plataforma/';
const ENTRADA = '/_plataforma/entrar.html';
const API = '/_plataforma/api/'; // responde dados, e não páginas

/**
 * Para onde ir depois de entrar. Quem monta o link escolhe a `volta`: só vale um caminho daqui, que comece por uma
 * única barra. O endereço devolvido é completo, para um caminho que se resolva com duas barras não levar a outro site.
 */
export function destinoDaVolta(consulta, origem) {
  const volta = new URLSearchParams(consulta).get('volta') ?? '';
  const inicio = origem + INICIO;
  if (!/^\/(?![/\\])/.test(volta) || !URL.canParse(volta, origem)) return inicio;
  const destino = new URL(volta, origem); // tira tabulações e quebras de linha, que esconderiam a segunda barra
  return destino.origin === origem && destino.pathname !== ENTRADA && !destino.pathname.startsWith(API) ? destino.href : inicio;
}

export function enderecoDaEntrada({ pathname, search }) {
  return `${ENTRADA}?volta=${encodeURIComponent(pathname + search)}`;
}
