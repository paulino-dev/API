// Roda dentro das páginas da aplicação da sala: é um módulo, para não criar variáveis globais, e o
// aviso fica num Shadow DOM, para nem o CSS da aplicação o alterar nem o dele alterar a aplicação.
import { avaliarConsulta, proximoPasso } from './preview-estado.js';
import { lerResposta } from './resposta.js';
import { acompanharUso } from './uso.js';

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
let saude = { pronta: !paginaDeEspera, falhas: 0 };
let consultando = false;
let bloqueada = false;
let proximaConsulta;
let aviso;

// Em todas as páginas, até nos iframes da aplicação: o toque neles não chega à página que os contém.
const salaDaPagina = new URL(import.meta.url).searchParams.get('sala') ?? undefined;
acompanharUso(window, () => (bloqueada ? undefined : salaDaPagina));

if (paginaDeEspera || ePaginaPrincipal()) {
  document.addEventListener('securitypolicyviolation', desistirSeBloqueada);
  document.addEventListener('visibilitychange', acompanhar);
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

/** Dizer que uma alteração está sendo aplicada seria falso. A próxima página que a pessoa abrir já pede o login. */
function desistirSemSessao() {
  bloqueada = true;
  esconderAviso();
  if (paginaDeEspera) location.reload(); // aqui não há mais nada a fazer: leva logo à entrada
}

/** A sala foi encerrada, ou a pessoa perdeu o acesso: a plataforma leva a página ao início. */
function sairDaSala() {
  bloqueada = true;
  esconderAviso();
  location.reload();
}

/** Numa aba própria, a plataforma põe no lugar a página que diz o que fazer. Dentro da sala, a tela dela já o mostra. */
function aoParar() {
  esconderAviso();
  if (window.parent === window) location.reload();
}

function agendar() {
  proximaConsulta = setTimeout(acompanhar, INTERVALO_MS);
}

/** Uma consulta por vez, e nenhuma com a aba oculta: ao voltar a ficar visível, consulta logo. */
async function acompanhar() {
  clearTimeout(proximaConsulta);
  if (document.hidden || consultando || bloqueada) return;
  consultando = true;
  const anterior = saude;
  const { pronta, pausada, desligada } = await consultarSaude();
  consultando = false;
  if (bloqueada) return;
  if (pausada || desligada) {
    aoParar();
    return agendar();
  }
  saude = avaliarConsulta(anterior, pronta);
  const passo = proximoPasso(anterior.pronta, saude.pronta);
  if (passo === 'mostrar') mostrarAviso();
  if (passo === 'recarregar') {
    esconderAviso();
    location.reload();
  }
  agendar(); // também ao recarregar: a página continua aberta se a pessoa recusar a saída
}

async function consultarSaude() {
  try {
    const resposta = await fetch(SAUDE, { cache: 'no-store', signal: AbortSignal.timeout(LIMITE_DA_CONSULTA_MS) });
    const { ok, status, dados } = await lerResposta(resposta);
    if (status === 401) desistirSemSessao();
    if (status === 404) sairDaSala();
    return ok ? dados : { pronta: false };
  } catch {
    return { pronta: false };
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
