import {
  aoClicarNoBotao, botaoDoEnvio, conexaoMorreu, estadoInicial, mostrarExemplos, podeEnviar, reduzir, ROTULOS,
} from './chat-estado.js';
import { interpretar } from './chat-texto.js';
import { escrever } from './escrever.js';
import { formatarTempo } from './sala-tempo.js';

const API = `${location.origin}/_plataforma/api/sala/chat`;
const ESPERA_INICIAL_MS = 1000;
const ESPERA_MAXIMA_MS = 10_000;
const LIMITE_DA_ACAO_MS = 30_000;
const REPOSICAO_MS = 400; // os eventos antigos chegam logo depois de a conexão abrir
const TOLERANCIA_SEM_AGENTE_MS = 5000; // a primeira tela costuma receber `false` e logo depois `true`
const ESPERA_DO_EVENTO_MS = 4000; // a resposta do envio se perdeu, mas o pedido pode ter chegado
const ESPERA_DEPOIS_DO_ACEITE_MS = 20_000;
const AUSENCIA_LONGA_MS = 20_000; // com o celular bloqueado, a conexão pode morrer sem aviso
const DISTANCIA_DO_FIM_PX = 40;

const SEM_RESPOSTA = 'Não foi possível enviar. Confira a conexão e tente de novo.';
const SEM_CONFIRMACAO = 'O agente não confirmou o pedido. Tente de novo em instantes.';
const PARAR_SEM_RESPOSTA = 'Não foi possível parar. Confira a conexão e tente de novo.';
const AUTORES = { cliente: 'Você: ', agente: 'Agente: ', aviso: 'Aviso: ', erro: 'Aviso: ' };

/**
 * A conversa da sala. `agora` é a hora do servidor; `conferirSala` a consulta de novo, porque ela pode ter
 * mudado; `aoPublicar` avisa de cada mudança que chega ao vivo, `aoTerminar`, do fim de cada pedido, e `aoEntrar`, de
 * que o agente pediu o login na aplicação com um perfil.
 */
export function criarChat({ agora, conferirSala, aoPublicar, aoTerminar, aoEntrar }) {
  const porId = (id) => document.getElementById(id);
  const rolagem = porId('rolagem');
  const mensagens = porId('mensagens');
  const campo = porId('campo');
  const botao = porId('enviar');

  let estado = estadoInicial();
  let sala; // o id
  let fonte;
  let conectada = false;
  let carregada = false; // a reposição inicial já chegou
  let semAgente = false;
  let caiu = false;
  let espera = ESPERA_INICIAL_MS;
  let envios = 0;
  let ocultaDesde = 0;
  let ultimoSinalEm = 0;
  let botaoMudouEm = -Infinity;
  let noFim = true;
  let desenhoMarcado = false;
  const prazos = {}; // tentativa, reposicao, agente

  porId('formulario').addEventListener('submit', (evento) => {
    evento.preventDefault();
    const acao = aoClicarNoBotao(estado, performance.now() - botaoMudouEm);
    if (acao === 'parar') parar();
    if (acao === 'enviar') enviar();
  });
  campo.addEventListener('input', () => aplicar({ tipo: 'digitar', texto: campo.value }));
  campo.addEventListener('keydown', (evento) => {
    // `isComposing`: o Enter que confirma um acento ou uma sugestão não envia.
    if (evento.key !== 'Enter' || evento.shiftKey || evento.isComposing || noCelular()) return;
    evento.preventDefault();
    if (estado.ocupado) aplicar({ tipo: 'esperar' });
    else enviar();
  });
  for (const exemplo of document.querySelectorAll('.exemplo')) {
    exemplo.addEventListener('click', () => {
      aplicar({ tipo: 'exemplo', texto: exemplo.textContent });
      campo.focus();
    });
  }
  rolagem.addEventListener('scroll', () => {
    // Com a conversa escondida, as medidas são zero e não dizem nada.
    if (rolagem.clientHeight) noFim = rolagem.scrollHeight - rolagem.scrollTop - rolagem.clientHeight < DISTANCIA_DO_FIM_PX;
  });
  new ResizeObserver(acompanharFim).observe(rolagem);
  document.addEventListener('visibilitychange', aoMudarVisibilidade);
  // A rede voltou, talvez outra: a conexão antiga pode ter morrido sem o navegador perceber.
  window.addEventListener('online', () => sala && conectar());
  setInterval(() => {
    desenharTempo();
    vigiarConexao();
  }, 1000);
  acompanharTeclado();

  /** `undefined` quando não há sala pronta. Trocar de sala limpa a conversa e mantém o que a pessoa escreveu. */
  function acompanhar(novaSala) {
    if (novaSala === sala) return;
    desconectar();
    sala = novaSala;
    estado = reduzir(estado, { tipo: 'trocarDeSala' });
    carregada = caiu = false;
    noFim = true;
    espera = ESPERA_INICIAL_MS;
    mensagens.replaceChildren();
    mensagens.setAttribute('aria-live', 'off'); // a conversa antiga não é novidade para o leitor de tela
    if (sala) conectar();
    desenhar();
  }

  function desconectar() {
    for (const prazo of Object.values(prazos)) clearTimeout(prazo);
    fonte?.close();
    fonte = undefined;
    conectada = semAgente = false;
  }

  function conectar() {
    desconectar();
    const esta = new EventSource(`${API}/eventos?sala=${encodeURIComponent(sala)}&desde=${estado.ultimo}`);
    fonte = esta;
    ultimoSinalEm = Date.now();
    esta.onopen = () => {
      ultimoSinalEm = Date.now();
      conectada = true;
      caiu = false;
      espera = ESPERA_INICIAL_MS;
      prazos.reposicao = setTimeout(() => {
        carregada = true;
        mensagens.setAttribute('aria-live', 'polite');
        desenhar();
      }, REPOSICAO_MS);
      marcarDesenho();
    };
    esta.onmessage = ({ data }) => {
      ultimoSinalEm = Date.now();
      const evento = JSON.parse(data);
      if (evento.tipo === 'entrar') aoEntrar(evento.perfil);
      else aplicar(evento);
    };
    esta.addEventListener('vivo', () => (ultimoSinalEm = Date.now()));
    esta.addEventListener('conexao', ({ data }) => {
      ultimoSinalEm = Date.now();
      clearTimeout(prazos.agente);
      if (JSON.parse(data).agente) semAgente = false;
      else prazos.agente = setTimeout(() => { semAgente = true; desenhar(); }, TOLERANCIA_SEM_AGENTE_MS);
      marcarDesenho();
    });
    esta.onerror = async () => {
      clearTimeout(prazos.reposicao);
      clearTimeout(prazos.agente);
      conectada = semAgente = false;
      caiu = true;
      marcarDesenho();
      // A sala pode ter acabado, ou a sessão pode ter entrado em outra: o navegador não diz por que caiu.
      const conferencia = conferirSala();
      if (esta.readyState !== EventSource.CLOSED) return; // o navegador tenta de novo sozinho
      await conferencia;
      if (fonte !== esta) return;
      prazos.tentativa = setTimeout(() => { if (!document.hidden) conectar(); }, espera);
      espera = Math.min(espera * 2, ESPERA_MAXIMA_MS);
    };
  }

  /** Pela hora, e não por `performance.now()`, que pode parar com o aparelho suspenso. */
  function vigiarConexao() {
    if (!sala || document.hidden || !conexaoMorreu(Date.now() - ultimoSinalEm)) return;
    conectar();
    caiu = true;
    desenhar();
  }

  function aoMudarVisibilidade() {
    if (document.hidden) {
      ocultaDesde = Date.now();
    } else if (sala && (!conectada || Date.now() - ocultaDesde > AUSENCIA_LONGA_MS)) {
      conectar();
    }
  }

  function aplicar(evento) {
    const antes = estado;
    estado = reduzir(estado, evento);
    if (estado === antes) return;
    if (estado.ocupado !== antes.ocupado) botaoMudouEm = performance.now();
    // As da reposição inicial já estão no preview, que carrega ao mesmo tempo.
    if (carregada && ['publicada', 'desfeita'].includes(evento.tipo)) aoPublicar();
    if (evento.tipo === 'fim') aoTerminar();
    // O campo não espera: uma tecla antes do desenho traria de volta o texto que acabou de sair.
    if (estado.campo !== campo.value) desenhar();
    else marcarDesenho();
  }

  async function enviar() {
    if (!carregada || !podeEnviar(estado)) return;
    const id = ++envios;
    noFim = true;
    aplicar({ tipo: 'enviar', id });
    if (!noCelular()) campo.focus();
    try {
      await postar('', { texto: estado.enviando.texto });
      aplicar({ tipo: 'aceito', id });
      desistirDoEnvio(id, SEM_CONFIRMACAO, ESPERA_DEPOIS_DO_ACEITE_MS);
    } catch (erro) {
      if (erro.status) aplicar({ tipo: 'recusado', id, erro: erro.message, status: erro.status });
      else desistirDoEnvio(id, SEM_RESPOSTA, ESPERA_DO_EVENTO_MS);
      if ([401, 404, 409].includes(erro.status)) conferirSala();
    }
  }

  /** Devolve o texto se o evento `pedido` não chegar. Aceito, só com a conexão aberta dá para saber que não veio. */
  function desistirDoEnvio(id, erro, prazoMs) {
    setTimeout(() => {
      if (estado.enviando?.id !== id) return;
      if (estado.enviando.aceito && !conectada) desistirDoEnvio(id, erro, prazoMs);
      else aplicar({ tipo: 'recusado', id, erro });
    }, prazoMs);
  }

  async function parar() {
    aplicar({ tipo: 'parar' });
    if (!noCelular()) campo.focus(); // o botão fica desabilitado e perderia o foco
    try {
      await postar('/interromper');
    } catch (erro) {
      aplicar({ tipo: 'pararFalhou', erro: erro.status ? erro.message : PARAR_SEM_RESPOSTA });
      if ([401, 404, 409].includes(erro.status)) conferirSala();
    }
  }

  /** Só o erro que o servidor respondeu tem `status`. */
  async function postar(caminho, dados) {
    const resposta = await fetch(`${API}${caminho}?sala=${encodeURIComponent(sala)}`, {
      method: 'POST',
      headers: dados && { 'Content-Type': 'application/json' },
      body: dados && JSON.stringify(dados),
      signal: AbortSignal.timeout(LIMITE_DA_ACAO_MS),
    });
    if (resposta.ok) return;
    const { erro } = (await resposta.json().catch(() => undefined)) ?? {};
    throw Object.assign(new Error(erro ?? 'A plataforma respondeu com erro. Tente de novo.'), { status: resposta.status });
  }

  /** Junta num desenho só os eventos que chegam de uma vez. */
  function marcarDesenho() {
    if (desenhoMarcado) return;
    desenhoMarcado = true;
    requestAnimationFrame(desenhar);
  }

  function desenhar() {
    desenhoMarcado = false;
    const { enviando, parcial, ocupado } = estado;
    mensagens.append(...estado.mensagens.slice(mensagens.childElementCount).map(criarMensagem));
    porId('vazio').hidden = !carregada || Boolean(estado.mensagens.length || enviando);
    porId('exemplos').hidden = !mostrarExemplos(estado);

    porId('enviando').hidden = !enviando;
    escrever(porId('texto-enviando'), enviando?.texto);

    const areaDoParcial = porId('parcial');
    areaDoParcial.hidden = !parcial;
    if (areaDoParcial.dataset.texto !== parcial) {
      areaDoParcial.dataset.texto = parcial;
      areaDoParcial.replaceChildren(...formatar(parcial));
    }

    porId('andamento').hidden = !ocupado;
    escrever(porId('atividade'), ocupado ? ROTULOS[estado.atividade] ?? ROTULOS.pensando : '');
    desenharTempo();

    escrever(porId('conexao-do-chat'), avisoDaConexao());
    escrever(porId('erro-do-chat'), estado.aviso);
    if (campo.value !== estado.campo) campo.value = estado.campo;
    ajustarAltura();

    const { texto, desabilitado, principal } = botaoDoEnvio(estado, carregada);
    escrever(botao, texto);
    botao.disabled = desabilitado;
    botao.classList.toggle('principal', principal);
    acompanharFim();
  }

  function avisoDaConexao() {
    if (caiu) return 'Reconectando…';
    return semAgente ? 'O agente está indisponível. Tentando de novo…' : '';
  }

  function desenharTempo() {
    if (estado.inicio) escrever(porId('tempo'), `há ${formatarTempo(Math.max(0, agora() - estado.inicio))}`);
  }

  function acompanharFim() {
    if (noFim) rolagem.scrollTop = rolagem.scrollHeight;
  }

  function ajustarAltura() {
    campo.style.height = 'auto';
    // Escondido, ele mede zero; ao aparecer, a altura mínima do CSS vale até a próxima mudança.
    if (campo.scrollHeight) campo.style.height = `${campo.scrollHeight + campo.offsetHeight - campo.clientHeight}px`;
  }

  /** No iOS, o teclado cobre a página sem mudar o `dvh`: só o visualViewport diz o que sobrou. */
  function acompanharTeclado() {
    const visivel = window.visualViewport;
    const ajustar = () => {
      const coberto = document.activeElement === campo && visivel.scale === 1 && window.innerHeight - visivel.height > 100;
      if (coberto) document.body.style.setProperty('--altura', `${visivel.height}px`);
      else document.body.style.removeProperty('--altura');
      if (coberto) window.scrollTo(0, 0);
    };
    visivel?.addEventListener('resize', ajustar);
    campo.addEventListener('blur', ajustar);
  }

  return { acompanhar, desenhar, aviso: () => estado.aviso };
}

/** O toque é o que importa: um computador com a janela estreita continua com teclado. */
function noCelular() {
  return matchMedia('(pointer: coarse)').matches;
}

function criarMensagem({ de, texto }) {
  const mensagem = document.createElement('div');
  mensagem.className = `mensagem ${de}`;
  const autor = document.createElement('span');
  autor.className = 'so-leitor';
  autor.textContent = AUTORES[de];
  mensagem.append(autor, ...(de === 'agente' ? formatar(texto) : [texto]));
  return mensagem;
}

/** Cria os elementos um a um: o texto de fora nunca é interpretado como HTML. */
function formatar(texto) {
  return interpretar(texto).map((bloco) => {
    const elemento = document.createElement(bloco.tipo);
    if (bloco.tipo === 'p') {
      elemento.append(...bloco.trechos.map(criarTrecho));
    } else {
      if (bloco.tipo === 'ol') elemento.start = bloco.inicio;
      for (const trechos of bloco.itens) {
        const item = document.createElement('li');
        item.append(...trechos.map(criarTrecho));
        elemento.append(item);
      }
    }
    return elemento;
  });
}

function criarTrecho({ texto, negrito }) {
  if (!negrito) return texto;
  const forte = document.createElement('strong');
  forte.textContent = texto;
  return forte;
}
