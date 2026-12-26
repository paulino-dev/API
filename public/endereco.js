const LIMITE_DA_SONDAGEM_MS = 8000;
const PLATAFORMA = /^\/_plataforma(?:\/|$)/i;
const DA_PROPRIA_MAQUINA = /^(?:https?:\/\/)?(?:localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1\])(?::\d+)?(?=[/?#]|$)/i;

/**
 * O que abrir primeiro. Há projetos cuja página inicial não é uma página, como uma API que responde só um texto: neles, vale o
 * `caminho` em que a plataforma confere se a aplicação está no ar, se ele for uma.
 */
export async function paginaDeAbertura(caminho, origem, buscar = fetch) {
  if (!caminho || caminho === '/') return '/';
  // Sem resposta não se conclui nada: a página inicial pode, por exemplo, levar a um login em outro endereço.
  const inicial = await ePagina(`${origem}/`, buscar);
  if (inicial !== false) return '/';
  return (await ePagina(origem + caminho, buscar)) ? caminho : '/';
}

async function ePagina(endereco, buscar) {
  try {
    const resposta = await buscar(endereco, { headers: { accept: 'text/html' }, signal: AbortSignal.timeout(LIMITE_DA_SONDAGEM_MS) });
    resposta.body?.cancel().catch(() => {});
    return resposta.ok && /^(?:text\/html|application\/xhtml\+xml)\b/i.test(resposta.headers.get('content-type') ?? '');
  } catch {
    return undefined;
  }
}

/** O que a pessoa digitou, ou colou, como um endereço desta aplicação. `undefined` se levar para fora dela. */
export function lerEndereco(texto, { origin, host }) {
  // O endereço que o projeto usa na máquina de quem o desenvolve é, aqui, o desta aplicação.
  let endereco = texto.trim().replace(DA_PROPRIA_MAQUINA, '');
  if (endereco === host || endereco.startsWith(`${host}/`)) endereco = endereco.slice(host.length);
  try {
    // O que não começa como um endereço completo é uma página daqui, com ou sem a barra.
    const completo = /^(?:[a-z][a-z\d+.-]*:|[\\/]{2})/i.test(endereco);
    const url = new URL(completo ? endereco : `/${endereco.replace(/^\//, '')}`, origin);
    if (url.origin !== origin || PLATAFORMA.test(url.pathname)) return undefined;
    return url.pathname + url.search + url.hash;
  } catch {
    return undefined;
  }
}

/** O endereço da página que está no preview; vazio se ela ainda não abriu ou se a pessoa saiu da aplicação. */
export function enderecoAtual(janela, origem) {
  try {
    const { origin, pathname, search, hash } = janela.location;
    return origin === origem ? pathname + search + hash : '';
  } catch {
    return '';
  }
}
