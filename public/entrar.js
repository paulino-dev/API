// Entra na aplicação por quem está vendo a tela, com um usuário de demonstração.

const LIMITE_DA_PAGINA_MS = 20_000;
const LIMITE_DA_ENTRADA_MS = 20_000;
const INTERVALO_MS = 200;

/**
 * Preenche e envia a tela de entrada dentro do iframe, como a pessoa faria.
 * @param {HTMLIFrameElement} quadro
 * @param {{ caminho: string, campoUsuario: string, campoSenha: string, botao: string }} entrar
 * @param {{ usuario: string, senha: string }} credenciais
 * @returns {Promise<boolean>} se a pessoa ficou dentro da aplicação, agora ou desde antes
 */
export async function entrarNaAplicacao(quadro, entrar, { usuario, senha }) {
  const carregou = proximaCarga(quadro);
  quadro.contentWindow.location.assign(entrar.caminho);
  if (!(await carregou)) return false;
  if (!naEntrada(quadro, entrar)) return estaNaAplicacao(quadro); // quem já entrou é levado para dentro
  const pagina = quadro.contentDocument;
  const [campoUsuario, campoSenha, botao] =
    [entrar.campoUsuario, entrar.campoSenha, entrar.botao].map((seletor) => pagina.querySelector(seletor));
  if (!campoUsuario || !campoSenha || !botao) return false;
  preencher(campoUsuario, usuario);
  preencher(campoSenha, senha);
  botao.click();
  // Sem esperar por uma carga: a aplicação pode trocar de tela sem recarregar.
  for (const inicio = Date.now(); Date.now() - inicio < LIMITE_DA_ENTRADA_MS;) {
    await new Promise((resolver) => setTimeout(resolver, INTERVALO_MS));
    if (estaNaAplicacao(quadro) && !naEntrada(quadro, entrar)) return true;
  }
  return false;
}

function proximaCarga(quadro) {
  return new Promise((resolver) => {
    const aoCarregar = () => { clearTimeout(prazo); resolver(true); };
    const prazo = setTimeout(() => {
      quadro.removeEventListener('load', aoCarregar);
      resolver(false);
    }, LIMITE_DA_PAGINA_MS);
    quadro.addEventListener('load', aoCarregar, { once: true });
  });
}

/** `contentDocument` é nulo quando a página é de outra origem ou o iframe já saiu da tela. */
function estaNaAplicacao(quadro) {
  const pagina = quadro.contentDocument;
  return Boolean(pagina) && pagina.location.href !== 'about:blank' &&
    !pagina.documentElement.hasAttribute('data-plataforma-espera');
}

function naEntrada(quadro, { caminho }) {
  return quadro.contentDocument?.location.pathname === caminho;
}

function preencher(campo, valor) {
  campo.value = valor;
  for (const tipo of ['input', 'change']) campo.dispatchEvent(new Event(tipo, { bubbles: true }));
}
