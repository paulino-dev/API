const INICIO = '/_plataforma/';
const ENTRADA = '/_plataforma/entrar.html';
const API = '/_plataforma/api'; // responde dados, e não páginas

/**
 * Para onde ir depois de entrar. Quem monta o link escolhe a `volta`: só vale um caminho daqui, que comece por uma
 * única barra. O endereço devolvido é completo, para um caminho que se resolva com duas barras não levar a outro site.
 */
export function destinoDaVolta(consulta, origem) {
  const volta = new URLSearchParams(consulta).get('volta') ?? '';
  const inicio = origem + INICIO;
  const destino = /^\/(?![/\\])/.test(volta) && interpretar(volta, origem);
  if (!destino) return inicio;
  const caminho = semDisfarce(destino.pathname);
  return destino.origin === origem && caminho !== ENTRADA && !caminho.startsWith(API) ? destino.href : inicio;
}

/** Tira tabulações e quebras de linha, que esconderiam a segunda barra. `URL.canParse` falta nos navegadores de 2022. */
function interpretar(volta, origem) {
  try {
    return new URL(volta, origem);
  } catch {
    return undefined;
  }
}

/** O caminho sem codificação, até a repetida, e sem barras de sobra. A malformada fica como está, em vez de lançar. */
function semDisfarce(pathname) {
  let caminho = pathname;
  for (let antes; antes !== caminho;) {
    antes = caminho;
    caminho = caminho.replace(/%[0-7][0-9a-f]/gi, (codigo) => String.fromCharCode(parseInt(codigo.slice(1), 16)));
  }
  const partes = [];
  for (const parte of caminho.split(/[\\/]+/)) {
    if (parte === '..') partes.pop();
    else if (parte && parte !== '.') partes.push(parte);
  }
  return `/${partes.join('/')}`.toLowerCase();
}

export function enderecoDaEntrada({ pathname, search }) {
  return `${ENTRADA}?volta=${encodeURIComponent(pathname + search)}`;
}
