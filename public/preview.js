// Roda dentro das páginas da aplicação da sala: é um módulo, para não criar variáveis globais, e o
// aviso fica num Shadow DOM, para nem o CSS da aplicação o alterar nem o dele alterar a aplicação.
import { proximoPasso } from './preview-estado.js';

const INTERVALO_MS = 2000;
const LIMITE_DA_CONSULTA_MS = 5000;
// Absoluto porque o fetch recusa endereços com credenciais, que a página pode ter recebido na URL.
const SAUDE = `${location.origin}/_plataforma/api/sala/saude`;

// Folha construída, e não <style>: a CSP da aplicação pode proibir estilos embutidos.
// Com !important, as regras do :host vencem as da página.
const ESTILO = `
  :host {
    all: initial !important;
    position: fixed !important;
    inset: 0 0 auto 0 !important;
    z-index: 2147483647 !important;
    pointer-events: none !important;
  }
  p {
    margin: 0;
    padding: 10px 16px;
    font: 600 15px/1.4 system-ui, sans-serif;
    text-align: center;
    color: #fff;
    background: #1f3a5f;
    box-shadow: 0 1px 6px rgb(0 0 0 / 35%);
  }
`;

const paginaDeEspera = document.documentElement.hasAttribute('data-plataforma-espera');
let estavaPronta = !paginaDeEspera;
let bloqueada = false;
let aviso;

if (paginaDeEspera || ePaginaPrincipal()) {
  document.addEventListener('securitypolicyviolation', desistirSeBloqueada);
  agendar();
}

/** Os iframes da própria aplicação ficam de fora: quem avisa e recarrega é a página que os contém. */
function ePaginaPrincipal() {
  if (window.parent === window) return true;
  try {
    return window.parent.location.pathname.startsWith('/_plataforma/');
  } catch {
    return false; // o iframe tem outra origem
  }
}

/** Se a CSP da aplicação proíbe a consulta, não há como saber da saúde: melhor não dizer nada. */
function desistirSeBloqueada(evento) {
  const { disposition, effectiveDirective, blockedURI } = evento;
  if (disposition !== 'enforce' || effectiveDirective !== 'connect-src' || blockedURI !== SAUDE) return;
  bloqueada = true;
  esconderAviso();
}

/** Só depois de uma consulta terminar é que a próxima é marcada. */
function agendar() {
  setTimeout(acompanhar, INTERVALO_MS);
}

async function acompanhar() {
  const estaPronta = await consultarSaude();
  if (bloqueada) return;
  const passo = proximoPasso(estavaPronta, estaPronta);
  estavaPronta = estaPronta;
  if (passo === 'recarregar') {
    esconderAviso(); // a página continua aberta se a pessoa recusar a saída
    location.reload();
    return;
  }
  if (passo === 'mostrar') mostrarAviso();
  agendar();
}

async function consultarSaude() {
  try {
    const resposta = await fetch(SAUDE, { cache: 'no-store', signal: AbortSignal.timeout(LIMITE_DA_CONSULTA_MS) });
    return resposta.ok && (await resposta.json()).pronta === true;
  } catch {
    return false;
  }
}

function mostrarAviso() {
  aviso = document.createElement('plataforma-aviso');
  const raiz = aviso.attachShadow({ mode: 'closed' });
  const folha = new CSSStyleSheet();
  folha.replaceSync(ESTILO);
  raiz.adoptedStyleSheets = [folha];
  const texto = document.createElement('p');
  texto.setAttribute('role', 'status');
  raiz.append(texto);
  // Fora do <body>, que a aplicação pode trocar inteiro ao navegar.
  document.documentElement.append(aviso);
  // O leitor de tela só anuncia o que muda numa região que já existia.
  setTimeout(() => { texto.textContent = 'Aplicando alteração…'; }, 50);
}

function esconderAviso() {
  aviso?.remove();
  aviso = undefined;
}
