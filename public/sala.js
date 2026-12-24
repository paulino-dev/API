import { criarChat } from './chat.js';
import { avisoDaConsulta, etapaAparece, nomeDaTela } from './sala-estado.js';
import { formatarTempo, tempoDaEtapaCorrente } from './sala-tempo.js';

// Absoluto porque o fetch recusa endereços com credenciais, que a página pode ter recebido na URL.
const API = `${location.origin}/_plataforma/api/sala`;
const INTERVALO_CRIANDO_MS = 2000;
const INTERVALO_MS = 5000;
const LIMITE_DA_CONSULTA_MS = 10_000;
const LIMITE_DA_ACAO_MS = 120_000; // encerrar espera a VM ser removida

const ETAPAS = [
  ['vm', 'Preparando a máquina'],
  ['codigo', 'Copiando o projeto'],
  ['servicos', 'Iniciando os serviços'],
  ['aplicacao', 'Subindo a aplicação'],
  ['dados', 'Preenchendo com dados fictícios'],
];

const TELAS = {
  consultando: { estado: 'Consultando a sala…', semPreview: '' },
  indisponivel: { estado: 'Não foi possível consultar a sala.', semPreview: '' },
  semSala: { estado: 'Sem sala', semPreview: 'Nenhuma sala aberta.', abrir: 'Abrir sala' },
  criando: { estado: 'Abrindo a sala', semPreview: 'A aplicação aparece aqui quando a sala ficar pronta.', encerrar: true },
  pronta: { estado: 'Pronta', semPreview: '', encerrar: true },
  pausada: { estado: 'Pausada', semPreview: 'A sala está pausada.', encerrar: true },
  falhou: { estado: 'Não foi possível abrir a sala.', semPreview: 'Nenhuma aplicação para mostrar.', abrir: 'Tentar de novo' },
};

const elementos = Object.fromEntries([...document.querySelectorAll('[id]')].map((elemento) => [elemento.id, elemento]));
const linhasDasEtapas = ETAPAS.map(([etapa, nome]) => criarLinhaDaEtapa(etapa, nome));

let sala; // undefined: ainda não se sabe; null: não há sala
let acaoEmAndamento = ''; // texto mostrado no lugar do estado
let erroDaAcao = '';
let aviso = ''; // por que a última consulta falhou
let adiantamentoDoServidor = 0;
let consultaCorrente = 0;
let consultaPendente = false;
let proximaConsulta;
let chat;
let salaDaDemonstracao; // o id da sala cujos usuários estão na tela, ou sendo buscados
let carregadoEm = Infinity; // hora do servidor em que o preview carregou: o que mudou antes já está nele
let camposMexidos = new Set(); // pela pessoa, na página que está no preview

if (window.parent !== window) {
  // Sem sala ativa, o proxy traz para cá quem pede a aplicação. Dentro do preview isso só dura até o
  // servidor perceber a sala nova (ou a tela de fora perceber que ela acabou): tenta de novo, sem desenhar.
  setTimeout(() => location.replace('/'), 1000);
} else {
  document.querySelector('main').hidden = false;
  elementos.abrir.addEventListener('click', () => agir('POST', 'Abrindo a sala…'));
  elementos.encerrar.addEventListener('click', () => {
    elementos.confirmacao.returnValue = '';
    elementos.confirmacao.showModal();
  });
  elementos.confirmacao.addEventListener('close', () => {
    if (elementos.confirmacao.returnValue === 'encerrar') agir('DELETE', 'Encerrando a sala…');
  });
  elementos['ver-conversa'].addEventListener('click', () => mostrarVista('conversa'));
  elementos['ver-aplicacao'].addEventListener('click', () => mostrarVista('aplicacao'));
  elementos.recarregar.addEventListener('click', recarregarPreview);
  elementos.demonstracao.addEventListener('keydown', (evento) => {
    if (evento.key !== 'Escape') return;
    elementos.demonstracao.open = false;
    elementos.demonstracao.querySelector('summary').focus();
  });
  chat = criarChat({ agora, conferirSala: acompanharVisibilidade, aoPublicar: sinalizarMudanca, aoTerminarMudanca: atualizarPreview });
  setInterval(desenharEtapas, 1000);
  document.addEventListener('visibilitychange', acompanharVisibilidade);
  desenhar();
  acompanharVisibilidade();
}

/** Com a aba oculta, não há consultas; ao voltar a ficar visível, consulta logo. */
function acompanharVisibilidade() {
  clearTimeout(proximaConsulta);
  // Uma consulta em andamento já marca a próxima, e uma ação termina com uma consulta.
  if (!document.hidden && !consultaPendente && !acaoEmAndamento) return consultar();
}

function agora() {
  return Date.now() + adiantamentoDoServidor;
}

async function consultar() {
  clearTimeout(proximaConsulta);
  const esta = ++consultaCorrente;
  consultaPendente = true;
  let nova;
  let falha = '';
  try {
    nova = await pedir('GET', LIMITE_DA_CONSULTA_MS);
  } catch (erro) {
    falha = avisoDaConsulta(erro);
  }
  if (esta !== consultaCorrente) return; // uma ação começou depois: a resposta pode ser de antes dela
  consultaPendente = false;
  aviso = falha;
  if (!falha) atualizarSala(nova); // na falha, fica na tela o último estado conhecido
  desenhar();
  if (document.hidden) return;
  proximaConsulta = setTimeout(consultar, sala?.estado === 'criando' ? INTERVALO_CRIANDO_MS : INTERVALO_MS);
}

async function agir(metodo, descricao) {
  clearTimeout(proximaConsulta);
  consultaCorrente++;
  acaoEmAndamento = descricao;
  erroDaAcao = '';
  desenhar();
  try {
    atualizarSala(await pedir(metodo, LIMITE_DA_ACAO_MS));
  } catch (erro) {
    // 409: a sala foi aberta em outra aba, e a consulta abaixo a mostra.
    if (erro.status !== 409) erroDaAcao = erro.status ? erro.message : 'A plataforma não respondeu. Tente de novo.';
  }
  await consultar();
  acaoEmAndamento = '';
  desenhar();
  // O botão usado pode ter sumido, e o foco do teclado com ele.
  if (document.activeElement === document.body) elementos.estado.focus();
}

function atualizarSala(nova) {
  if (nova?.id !== sala?.id && elementos.confirmacao.open) elementos.confirmacao.close(''); // a pergunta era sobre outra sala
  if (nova?.id !== sala?.id || nova?.estado !== sala?.estado) erroDaAcao = '';
  sala = nova;
}

/** Devolve a sala, ou null se não houver. */
async function pedir(metodo, limiteMs) {
  const resposta = await fetch(API, { method: metodo, cache: 'no-store', signal: AbortSignal.timeout(limiteMs) });
  const data = Date.parse(resposta.headers.get('Date'));
  if (data) adiantamentoDoServidor = data - Date.now();
  if (resposta.status === 204) return null;
  const dados = await resposta.json().catch((erro) => {
    if (!(erro instanceof SyntaxError)) throw erro; // a conexão caiu, ou o prazo acabou, no meio do corpo
  });
  if (resposta.ok && dados !== undefined) return dados;
  const falha = new Error(dados?.erro ?? 'A plataforma respondeu com erro. Tente de novo.');
  throw Object.assign(falha, { status: resposta.status });
}

function desenhar() {
  const nome = nomeDaTela(sala, aviso);
  const tela = TELAS[nome];
  document.body.dataset.estado = nome;
  document.title = sala ? `Sala · ${sala.projetoNome}` : 'Sala';

  elementos.identificacao.hidden = !sala;
  escrever(elementos.projeto, sala?.projetoNome);
  escrever(elementos.branch, sala?.branch);
  escrever(elementos.commit, sala?.commit.slice(0, 7));
  elementos['versao-do-codigo'].hidden = !sala?.commit;

  escrever(elementos.estado, acaoEmAndamento || tela.estado);
  escrever(elementos.motivo, sala?.estado === 'falhou' ? sala.motivoDaFalha : '');
  elementos.motivo.hidden = !elementos.motivo.textContent;
  escrever(elementos.erro, erroDaAcao);
  elementos.erro.hidden = !erroDaAcao;
  escrever(elementos.conexao, aviso === erroDaAcao ? '' : aviso);

  desenharBotao(elementos.abrir, Boolean(tela.abrir));
  escrever(elementos.abrir, tela.abrir);
  desenharBotao(elementos.encerrar, Boolean(tela.encerrar));

  desenharEtapas();
  desenharPreview(tela);
  desenharDemonstracao();
  const pronta = sala?.estado === 'pronta';
  elementos.vistas.hidden = elementos.chat.hidden = !pronta;
  chat.acompanhar(pronta ? sala.id : undefined);
  escrever(elementos.anuncio, textoDoAnuncio(tela));
}

function desenharBotao(botao, visivel) {
  botao.hidden = !visivel;
  botao.disabled = Boolean(acaoEmAndamento);
}

/** Também roda a cada segundo, para o tempo da etapa corrente andar entre as consultas. */
function desenharEtapas() {
  elementos.etapas.hidden = !['criando', 'falhou'].includes(sala?.estado);
  if (elementos.etapas.hidden) return;
  for (const { etapa, linha, situacao } of linhasDasEtapas) {
    linha.hidden = !etapaAparece(sala, etapa);
    const { classe, texto } = situacaoDaEtapa(etapa);
    linha.className = classe;
    if (classe === 'corrente') linha.setAttribute('aria-current', 'step');
    else linha.removeAttribute('aria-current');
    escrever(situacao, texto);
  }
}

function situacaoDaEtapa(etapa) {
  if (sala.estado === 'falhou' && sala.etapa === etapa) return { classe: 'interrompida', texto: 'Parou aqui' };
  const tempo = sala.temposMs[etapa];
  if (tempo !== undefined) return { classe: 'concluida', texto: formatarTempo(tempo) };
  if (sala.etapa !== etapa) return { classe: '', texto: '' };
  return { classe: 'corrente', texto: formatarTempo(tempoDaEtapaCorrente(sala, agora())) };
}

/** O iframe só é criado quando a sala fica pronta: recriá-lo perderia a página em que a pessoa está. */
function desenharPreview(tela) {
  let quadro = elementos.preview.querySelector('iframe');
  const salaDoPreview = sala?.estado === 'pronta' ? sala.id : undefined;
  if (quadro?.dataset.sala !== salaDoPreview) {
    quadro?.remove();
    carregadoEm = Infinity;
    elementos.pergunta.hidden = true;
    mostrarVista('conversa');
    elementos.sinal.hidden = true;
    if (salaDoPreview) {
      quadro = document.createElement('iframe');
      quadro.title = 'Aplicação da sala';
      quadro.dataset.sala = salaDoPreview;
      quadro.src = '/';
      quadro.addEventListener('load', aoCarregarPreview);
      elementos.preview.append(quadro);
    }
  }
  elementos['sem-preview'].hidden = Boolean(salaDoPreview);
  escrever(elementos['sem-preview'], tela.semPreview);
}

/** Os usuários são buscados uma vez por sala; se falhar, a próxima consulta tenta de novo. */
function desenharDemonstracao() {
  const id = sala?.estado === 'pronta' && sala.comDemonstracao ? sala.id : undefined;
  if (id === salaDaDemonstracao) return;
  salaDaDemonstracao = id;
  elementos.demonstracao.hidden = true;
  elementos.demonstracao.open = false;
  elementos.usuarios.replaceChildren();
  if (id) buscarUsuarios(id);
}

async function buscarUsuarios(id) {
  try {
    const resposta = await fetch(`${API}/demonstracao?sala=${id}`, {
      cache: 'no-store', signal: AbortSignal.timeout(LIMITE_DA_CONSULTA_MS),
    });
    if (!resposta.ok) throw new Error();
    const { usuarios } = await resposta.json();
    if (id !== salaDaDemonstracao) return;
    elementos.usuarios.replaceChildren(...usuarios.map(criarUsuario));
    elementos.demonstracao.hidden = false;
  } catch {
    if (id === salaDaDemonstracao) salaDaDemonstracao = undefined;
  }
}

function criarUsuario({ perfil, usuario, senha }) {
  const item = document.createElement('li');
  const titulo = document.createElement('p');
  titulo.textContent = perfil;
  item.append(titulo, criarCredencial('Usuário', usuario, perfil), criarCredencial('Senha', senha, perfil));
  return item;
}

function criarCredencial(nome, valor, perfil) {
  const linha = document.createElement('div');
  const rotulo = document.createElement('span');
  const texto = document.createElement('code');
  const botao = document.createElement('button');
  linha.className = 'credencial';
  rotulo.textContent = nome;
  texto.textContent = valor;
  botao.type = 'button';
  botao.textContent = 'Copiar';
  botao.setAttribute('aria-label', `Copiar ${nome.toLowerCase()} de ${perfil}`);
  botao.addEventListener('click', () => copiar(texto, botao));
  linha.append(rotulo, texto, botao);
  return linha;
}

/** A área de transferência só existe em contexto seguro (HTTPS ou a própria máquina): sem ela, seleciona. */
async function copiar(texto, botao) {
  escrever(elementos.copiado, '');
  try {
    await navigator.clipboard.writeText(texto.textContent);
    botao.textContent = 'Copiado';
    setTimeout(() => (botao.textContent = 'Copiar'), 2000);
    escrever(elementos.copiado, 'Copiado');
  } catch {
    getSelection().selectAllChildren(texto);
    escrever(elementos.copiado, 'Texto selecionado: use o copiar do aparelho.');
  }
}

/** No celular, só uma das duas aparece; no computador, as duas, e isto não muda nada. */
function mostrarVista(vista) {
  document.body.dataset.vista = vista;
  elementos['ver-conversa'].setAttribute('aria-pressed', String(vista === 'conversa'));
  elementos['ver-aplicacao'].setAttribute('aria-pressed', String(vista === 'aplicacao'));
  if (vista === 'aplicacao') elementos.sinal.hidden = true;
  else chat?.desenhar(); // escondido, ele não tinha medidas
}

/** Vale para qualquer carga: a primeira, a que a pessoa fez navegando e a que o preview.js faz sozinho. */
function aoCarregarPreview({ target }) {
  carregadoEm = agora();
  elementos.pergunta.hidden = true;
  camposMexidos = new Set();
  const mexidos = camposMexidos;
  const anotar = (evento) => mexidos.add(evento.composedPath()[0]);
  // Sem acesso, a pessoa saiu da aplicação por um link: não há o que acompanhar.
  target.contentDocument?.addEventListener('input', anotar, true);
  target.contentDocument?.addEventListener('change', anotar, true);
}

function sinalizarMudanca(quando) {
  if (quando > carregadoEm && document.body.dataset.vista === 'conversa') elementos.sinal.hidden = false;
}

/** A mudança pode já ter chegado pelo hot reload, mas nem toda chega: recarrega uma vez por pedido. */
function atualizarPreview(quando) {
  if (quando <= carregadoEm) return;
  if (haFormularioPreenchido()) elementos.pergunta.hidden = false;
  else recarregarPreview();
}

function haFormularioPreenchido() {
  return [...camposMexidos].some((campo) => campo.isConnected && (
    ['checkbox', 'radio'].includes(campo.type) || Boolean((campo.value ?? campo.textContent).trim())
  ));
}

/** Na página em que a pessoa está. */
function recarregarPreview() {
  elementos.pergunta.hidden = true;
  try {
    elementos.preview.querySelector('iframe')?.contentWindow.location.reload();
  } catch {
    // Outra origem: a pessoa saiu da aplicação, e a volta já a traz atualizada.
  }
}

function textoDoAnuncio(tela) {
  if (acaoEmAndamento) return acaoEmAndamento;
  if (!['criando', 'falhou'].includes(sala?.estado)) return tela.estado;
  const etapas = ETAPAS.filter(([etapa]) => etapaAparece(sala, etapa));
  const posicao = etapas.findIndex(([etapa]) => etapa === sala.etapa);
  if (posicao === -1) return tela.estado;
  const etapa = etapas[posicao][1];
  if (sala.estado === 'falhou') return `${tela.estado} Parou na etapa: ${etapa}.`;
  return `${tela.estado}, etapa ${posicao + 1} de ${etapas.length}: ${etapa}`;
}

/** Só mexe no texto que mudou: a troca seria anunciada de novo e desfaria a seleção da pessoa. */
function escrever(elemento, texto = '') {
  if (elemento.textContent !== texto) elemento.textContent = texto;
}

function criarLinhaDaEtapa(etapa, nome) {
  const linha = document.createElement('li');
  const situacao = document.createElement('span');
  situacao.className = 'situacao';
  linha.append(nome, situacao);
  elementos.etapas.append(linha);
  return { etapa, linha, situacao };
}
