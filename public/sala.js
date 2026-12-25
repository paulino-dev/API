import { criarChat } from './chat.js';
import { entrarNaAplicacao } from './entrar.js';
import { escrever } from './escrever.js';
import { avisoDaConsulta, convidar, etapaAparece, nomeDaTela } from './sala-estado.js';
import { formatarTempo, tempoDaEtapaCorrente } from './sala-tempo.js';
import { acompanharUso } from './uso.js';
import { enderecoDaEntrada } from './volta.js';

// Absoluto porque o fetch recusa endereços com credenciais, que a página pode ter recebido na URL.
const API = `${location.origin}/_plataforma/api`;
const INTERVALO_CRIANDO_MS = 2000;
const INTERVALO_MS = 5000;
const LIMITE_DA_CONSULTA_MS = 10_000;
const COPIADO_VISIVEL_MS = 800; // antes de a lista se fechar
const LIMITE_DA_ACAO_MS = 120_000; // encerrar espera a VM ser removida

const ETAPAS = [
  ['vm', 'Preparando a máquina'],
  ['codigo', 'Copiando o projeto'],
  ['servicos', 'Iniciando os serviços'],
  ['aplicacao', 'Subindo a aplicação'],
  ['dados', 'Preenchendo com dados fictícios'],
  ['agente', 'Preparando o agente'],
];

const TELAS = {
  consultando: { estado: 'Consultando a sala…', semPreview: '' },
  indisponivel: { estado: 'Não foi possível consultar a sala.', semPreview: '' },
  semSala: { estado: 'Sem sala', semPreview: 'Nenhuma sala aberta.' },
  outraSala: { estado: 'Você abriu outra sala neste navegador.', semPreview: '', abrir: 'Voltar para esta' },
  criando: { estado: 'Abrindo a sala', semPreview: 'A aplicação aparece aqui quando a sala ficar pronta.', encerrar: true },
  pronta: { estado: 'Pronta', semPreview: '', encerrar: true },
  pausada: {
    estado: 'Sala pausada por falta de uso.', semPreview: 'A aplicação volta quando você continuar.', abrir: 'Continuar', encerrar: true,
  },
  desligada: {
    estado: 'Esta sala não pode mais ser retomada. Encerre-a para abrir outra.', semPreview: 'Nenhuma aplicação para mostrar.', encerrar: true,
  },
  falhou: { estado: 'Não foi possível abrir a sala.', semPreview: 'Nenhuma aplicação para mostrar.', abrir: 'Tentar de novo' },
};

const elementos = Object.fromEntries([...document.querySelectorAll('[id]')].map((elemento) => [elemento.id, elemento]));
const linhasDasEtapas = ETAPAS.map(([etapa, nome]) => criarLinhaDaEtapa(etapa, nome));

let sala; // a desta aba. undefined: ainda não se sabe; null: não há sala
let trocada = false; // a sessão entrou em outra: os pedidos à aplicação e à conversa já não são desta
let convite; // o que oferecer a quem não está em nenhuma sala
let explicacao = ''; // por que a sala deixou de ser a da pessoa
let acaoEmAndamento = ''; // texto mostrado no lugar do estado
let erroDaAcao = '';
let aviso = ''; // por que a última consulta falhou
let adiantamentoDoServidor = 0;
let consultaCorrente = 0;
let consultaPendente = false;
let proximaConsulta;
let chat;
let demonstracaoDaSala; // como entrar e com quem
let salaDaDemonstracao; // o id da sala cujos usuários estão na tela, ou sendo buscados
let mudou = false; // houve publicação ao vivo que o preview pode não ter
let mudouNaCarga = false; // desde que ele começou a carregar
let acompanharUsoEm; // também na janela do preview
let camposMexidos = new Set(); // pela pessoa, na página que está no preview

if (window.parent !== window) {
  // Sem sala ativa, o proxy traz para cá quem pede a aplicação. Dentro do preview isso só dura até o
  // servidor perceber a sala nova (ou a tela de fora perceber que ela acabou): tenta de novo, sem desenhar.
  setTimeout(() => location.replace('/'), 1000);
} else {
  document.querySelector('main').hidden = false;
  elementos.abrir.addEventListener('click', aoClicarEmAbrir);
  elementos.encerrar.addEventListener('click', () => {
    elementos.confirmacao.returnValue = '';
    elementos.confirmacao.showModal();
  });
  elementos.confirmacao.addEventListener('close', () => {
    if (elementos.confirmacao.returnValue === 'encerrar') {
      agir('Encerrando a sala…', encerrar);
    }
  });
  elementos.sair.addEventListener('click', sair);
  elementos['ver-conversa'].addEventListener('click', () => mostrarVista('conversa'));
  elementos['ver-aplicacao'].addEventListener('click', () => mostrarVista('aplicacao'));
  elementos.recarregar.addEventListener('click', () => {
    recarregarPreview();
    elementos.preview.querySelector('iframe').focus(); // o botão some, e o foco iria com ele
  });
  elementos['agora-nao'].addEventListener('click', () => {
    elementos.pergunta.hidden = true;
    elementos.preview.querySelector('iframe').focus();
  });
  elementos.demonstracao.addEventListener('keydown', (evento) => {
    if (evento.key === 'Escape') fecharDemonstracao();
  });
  // No celular, a lista cobre o login da aplicação. O toque dentro do iframe é visto em aoCarregarPreview.
  document.addEventListener('pointerdown', ({ target }) => {
    if (!elementos.demonstracao.contains(target)) elementos.demonstracao.open = false;
  });
  window.addEventListener('blur', () => {
    if (document.activeElement?.tagName === 'IFRAME') elementos.demonstracao.open = false;
  });
  chat = criarChat({ agora, conferirSala: acompanharVisibilidade, aoPublicar: anotarMudanca, aoTerminar: atualizarPreview, aoEntrar: entrarComo });
  setInterval(desenharEtapas, 1000);
  document.addEventListener('visibilitychange', acompanharVisibilidade);
  acompanharUsoEm = acompanharUso(window, () => (sala && !trocada ? sala.id : undefined));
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
    nova = await consultarSala();
    if (!nova.sala) nova.convite = convidar(await pedir('GET', 'salas', LIMITE_DA_CONSULTA_MS));
  } catch (erro) {
    falha = avisoDaConsulta(erro);
  }
  if (esta !== consultaCorrente) return; // uma ação começou depois: a resposta pode ser de antes dela
  consultaPendente = false;
  aviso = falha;
  if (!falha) { // na falha, fica na tela o último estado conhecido
    ({ convite, explicacao = '' } = nova);
    trocada = Boolean(sala && nova.sala && nova.sala.id !== sala.id);
    if (trocada) elementos.confirmacao.close('');
    else atualizarSala(nova.sala);
  }
  desenhar();
  if (document.hidden) return;
  proximaConsulta = setTimeout(consultar, sala?.estado === 'criando' ? INTERVALO_CRIANDO_MS : INTERVALO_MS);
}

/** A ativa da sessão, ou null, com a explicação se ela deixou de ser da pessoa. */
async function consultarSala() {
  try {
    return { sala: await pedir('GET', 'sala', LIMITE_DA_CONSULTA_MS) };
  } catch (erro) {
    if (erro.status !== 404) throw erro;
    return { sala: null, explicacao: erro.message };
  }
}

function aoClicarEmAbrir() {
  if (trocada) return agir('Voltando para a sala…', () => entrar(sala.id));
  if (sala?.estado === 'pausada') return agir('Retomando a sala…', () => pedir('POST', `salas/${sala.id}/retomar`, LIMITE_DA_ACAO_MS));
  if (sala) return agir('Abrindo a sala…', tentarDeNovo);
  if (convite.salaId) return agir('Entrando na sala…', () => entrar(convite.salaId));
  return agir('Abrindo a sala…', () => abrir(convite.projetoId));
}

async function abrir(projetoId) {
  atualizarSala(await pedir('POST', 'salas', LIMITE_DA_ACAO_MS, { projetoId }));
}

/** A consulta que vem depois de toda ação mostra a sala. */
async function entrar(id) {
  try {
    await pedir('POST', `salas/${id}/entrar`, LIMITE_DA_ACAO_MS);
  } catch (erro) {
    if (erro.status === 404) atualizarSala(null); // acabou: esta aba passa a mostrar a ativa
    throw erro;
  }
}

async function encerrar() {
  try {
    await pedir('DELETE', `salas/${sala.id}`, LIMITE_DA_ACAO_MS);
  } catch (erro) {
    if (erro.status !== 404) throw erro; // já tinha acabado
  }
  atualizarSala(null);
}

/** A que falhou ainda ocupa uma vaga. */
async function tentarDeNovo() {
  const { projetoId } = sala;
  await encerrar();
  await abrir(projetoId);
}

async function agir(descricao, operacao) {
  clearTimeout(proximaConsulta);
  consultaCorrente++;
  acaoEmAndamento = descricao;
  erroDaAcao = '';
  desenhar();
  try {
    await operacao();
  } catch (erro) {
    erroDaAcao = erro.status ? erro.message : 'A plataforma não respondeu. Tente de novo.';
  }
  await consultar();
  acaoEmAndamento = '';
  desenhar();
  // O botão usado pode ter sumido, e o foco do teclado com ele.
  if (document.activeElement === document.body) elementos.estado.focus();
}

/** A sala continua aberta. */
async function sair() {
  elementos.sair.disabled = true;
  erroDaAcao = '';
  try {
    const resposta = await fetch(`${API}/sessao`, { method: 'DELETE', signal: AbortSignal.timeout(LIMITE_DA_CONSULTA_MS) });
    // 401: a sessão já tinha acabado.
    if (resposta.ok || resposta.status === 401) return location.replace('/_plataforma/entrar.html');
    erroDaAcao = (await resposta.json().catch(() => undefined))?.erro;
  } catch {
    // Sem resposta: vale a mensagem abaixo.
  }
  erroDaAcao ||= 'Não foi possível sair. Confira a conexão e tente de novo.';
  elementos.sair.disabled = false;
  desenhar();
}

function atualizarSala(nova) {
  if (nova?.id !== sala?.id && elementos.confirmacao.open) elementos.confirmacao.close(''); // a pergunta era sobre outra sala
  if (nova?.id !== sala?.id || nova?.estado !== sala?.estado) erroDaAcao = '';
  sala = nova;
}

async function pedir(metodo, caminho, limiteMs, dadosDoPedido) {
  const resposta = await fetch(`${API}/${caminho}`, {
    method: metodo,
    headers: dadosDoPedido && { 'Content-Type': 'application/json' },
    body: dadosDoPedido && JSON.stringify(dadosDoPedido),
    cache: 'no-store',
    signal: AbortSignal.timeout(limiteMs),
  });
  const data = Date.parse(resposta.headers.get('Date'));
  if (data) adiantamentoDoServidor = data - Date.now();
  if (resposta.status === 204) return null;
  if (resposta.status === 401) location.replace(enderecoDaEntrada(location)); // a sessão acabou
  const dados = await resposta.json().catch((erro) => {
    if (!(erro instanceof SyntaxError)) throw erro; // a conexão caiu, ou o prazo acabou, no meio do corpo
  });
  if (resposta.ok && dados !== undefined) return dados;
  const falha = new Error(dados?.erro ?? 'A plataforma respondeu com erro. Tente de novo.');
  throw Object.assign(falha, { status: resposta.status });
}

function desenhar() {
  const nome = nomeDaTela(sala, aviso, trocada);
  const tela = { ...TELAS[nome] };
  if (nome === 'semSala' && convite) {
    tela.abrir = convite.botao;
    if (convite.estado) Object.assign(tela, { estado: convite.estado, semPreview: '' });
  }
  document.body.dataset.estado = nome;
  document.title = sala ? `Sala · ${sala.projetoNome}` : 'Sala';

  const pronta = estaPronta();
  elementos.vistas.hidden = elementos.chat.hidden = !pronta;
  chat.acompanhar(pronta ? sala.id : undefined);

  elementos.identificacao.hidden = !sala;
  escrever(elementos.projeto, sala?.projetoNome);
  // Só o administrador recebe a branch, o commit e o motivo da falha.
  elementos.versao.hidden = !sala?.branch;
  escrever(elementos.branch, sala?.branch);
  escrever(elementos.commit, sala?.commit?.slice(0, 7));
  elementos['versao-do-codigo'].hidden = !sala?.commit;

  escrever(elementos.estado, acaoEmAndamento || tela.estado);
  escrever(elementos.motivo, nome === 'falhou' ? sala.motivoDaFalha : '');
  elementos.motivo.hidden = !elementos.motivo.textContent;
  // Sem sala pronta, o chat está escondido, e com ele o motivo de um pedido não ter ido.
  const erro = erroDaAcao || (pronta ? '' : chat.aviso());
  escrever(elementos.erro, erro);
  elementos.erro.hidden = !erro;
  escrever(elementos.conexao, aviso === erroDaAcao ? explicacao : aviso || explicacao);

  desenharBotao(elementos.abrir, Boolean(tela.abrir));
  escrever(elementos.abrir, tela.abrir);
  desenharBotao(elementos.encerrar, Boolean(tela.encerrar));

  desenharEtapas();
  desenharPreview(tela);
  desenharDemonstracao();
  escrever(elementos.anuncio, textoDoAnuncio(tela));
}

function estaPronta() {
  return sala?.estado === 'pronta' && !trocada;
}

function desenharBotao(botao, visivel) {
  botao.hidden = !visivel;
  botao.disabled = Boolean(acaoEmAndamento);
}

/** Também roda a cada segundo, para o tempo da etapa corrente andar entre as consultas. */
function desenharEtapas() {
  elementos.etapas.hidden = trocada || !['criando', 'falhou'].includes(sala?.estado);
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
  const salaDoPreview = estaPronta() ? sala.id : undefined;
  if (quadro?.dataset.sala !== salaDoPreview) {
    quadro?.remove();
    mudou = mudouNaCarga = false;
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
  const id = estaPronta() && sala.comDemonstracao ? sala.id : undefined;
  if (id === salaDaDemonstracao) return;
  salaDaDemonstracao = id;
  demonstracaoDaSala = undefined;
  elementos.demonstracao.hidden = true;
  elementos.demonstracao.open = false;
  elementos.usuarios.replaceChildren();
  if (id) buscarUsuarios(id);
}

async function buscarUsuarios(id) {
  try {
    const resposta = await fetch(`${API}/sala/demonstracao?sala=${id}`, {
      cache: 'no-store', signal: AbortSignal.timeout(LIMITE_DA_CONSULTA_MS),
    });
    if (resposta.status === 404) return; // o arquivo do projeto não pôde ser lido, e insistir não o traz
    if (!resposta.ok) throw new Error();
    const demonstracao = await resposta.json();
    if (id !== salaDaDemonstracao) return;
    demonstracaoDaSala = demonstracao;
    elementos.usuarios.replaceChildren(...demonstracao.usuarios.map(criarUsuario));
    elementos.demonstracao.hidden = false;
  } catch {
    if (id === salaDaDemonstracao) salaDaDemonstracao = undefined;
  }
}

/** A pedido do agente. Se não der certo, a lista aberta mostra como entrar à mão. */
async function entrarComo(perfil) {
  const quadro = elementos.preview.querySelector('iframe');
  const credenciais = demonstracaoDaSala?.usuarios.find((usuario) => usuario.perfil === perfil);
  if (!quadro || !credenciais) return;
  const entrou = await entrarNaAplicacao(quadro, demonstracaoDaSala.entrar, credenciais).catch(() => false);
  if (!quadro.isConnected) return; // a sala acabou enquanto isso
  if (!entrou) elementos.demonstracao.open = true;
  acenderSinal();
}

function criarUsuario({ perfil, usuario, senha }) {
  const item = document.createElement('li');
  const titulo = document.createElement('p');
  titulo.textContent = perfil;
  item.append(titulo, criarCredencial('Usuário', usuario, perfil), criarCredencial('Senha', senha, perfil, fecharDemonstracao));
  return item;
}

function criarCredencial(nome, valor, perfil, aoCopiar) {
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
  botao.addEventListener('click', () => copiar(texto, botao, aoCopiar));
  linha.append(rotulo, texto, botao);
  return linha;
}

/** O foco volta ao "Entrar como" se estava na lista, que some com ele. */
function fecharDemonstracao() {
  const { demonstracao } = elementos;
  if (!demonstracao.open) return;
  const comFoco = demonstracao.contains(document.activeElement);
  demonstracao.open = false;
  if (comFoco) demonstracao.querySelector('summary').focus();
}

/** A área de transferência só existe em contexto seguro (HTTPS ou a própria máquina): sem ela, seleciona. */
async function copiar(texto, botao, aoCopiar) {
  escrever(elementos.copiado, '');
  escrever(elementos.selecionado, '');
  try {
    await navigator.clipboard.writeText(texto.textContent);
    botao.textContent = 'Copiado';
    setTimeout(() => (botao.textContent = 'Copiar'), 2000);
    escrever(elementos.copiado, 'Copiado');
    if (aoCopiar) setTimeout(aoCopiar, COPIADO_VISIVEL_MS);
  } catch {
    getSelection().selectAllChildren(texto);
    escrever(elementos.selecionado, 'Texto selecionado: use o copiar do aparelho.');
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
  mudou = mudouNaCarga;
  elementos.pergunta.hidden = true;
  camposMexidos = new Set();
  const mexidos = camposMexidos;
  const anotar = (evento) => mexidos.add(evento.composedPath()[0]);
  // Sem acesso, a pessoa saiu da aplicação por um link: não há o que acompanhar.
  target.contentDocument?.addEventListener('input', anotar, true);
  target.contentDocument?.addEventListener('change', anotar, true);
  target.contentDocument?.addEventListener('pointerdown', () => (elementos.demonstracao.open = false), true);
  // O aviso sai desta tela: a página pode não ter o preview.js, ou a CSP dela proibi-lo de avisar.
  if (target.contentDocument) acompanharUsoEm(target.contentWindow);
  // A próxima carga começa aqui. Onde este evento não existe (iOS), sobra uma recarga a mais.
  if (target.contentDocument) target.contentWindow.addEventListener('beforeunload', () => (mudouNaCarga = false));
}

function anotarMudanca() {
  mudou = mudouNaCarga = true;
  acenderSinal();
}

function acenderSinal() {
  if (document.body.dataset.vista === 'conversa') elementos.sinal.hidden = false;
}

/** A mudança pode já ter chegado pelo hot reload, mas nem toda chega: recarrega uma vez por pedido. */
function atualizarPreview() {
  if (!mudou) return;
  if (!haFormularioPreenchido()) return recarregarPreview();
  mudou = mudouNaCarga = false; // "Agora não" vale até a próxima publicação
  elementos.pergunta.hidden = false;
  acenderSinal();
}

function haFormularioPreenchido() {
  return [...camposMexidos].some((campo) => campo.isConnected && (
    ['checkbox', 'radio'].includes(campo.type) || Boolean((campo.value ?? campo.textContent).trim())
  ));
}

/** Na página em que a pessoa está. */
function recarregarPreview() {
  mudou = mudouNaCarga = false;
  elementos.pergunta.hidden = true;
  try {
    elementos.preview.querySelector('iframe')?.contentWindow.location.reload();
  } catch {
    // Outra origem: a pessoa saiu da aplicação, e a volta já a traz atualizada.
  }
}

function textoDoAnuncio(tela) {
  if (acaoEmAndamento) return acaoEmAndamento;
  if (trocada || !['criando', 'falhou'].includes(sala?.estado)) return tela.estado;
  const etapas = ETAPAS.filter(([etapa]) => etapaAparece(sala, etapa));
  const posicao = etapas.findIndex(([etapa]) => etapa === sala.etapa);
  if (posicao === -1) return tela.estado;
  const etapa = etapas[posicao][1];
  if (sala.estado === 'falhou') return `${tela.estado} Parou na etapa: ${etapa}.`;
  return `${tela.estado}, etapa ${posicao + 1} de ${etapas.length}: ${etapa}`;
}

function criarLinhaDaEtapa(etapa, nome) {
  const linha = document.createElement('li');
  const situacao = document.createElement('span');
  situacao.className = 'situacao';
  linha.append(nome, situacao);
  elementos.etapas.append(linha);
  return { etapa, linha, situacao };
}
