import { agora, encerrarSala, motivoDaFalha, pedir } from './api.js';
import { montarCabecalho } from './cabecalho.js';
import { criarChat } from './chat.js';
import { enderecoAtual, lerEndereco, paginaDeAbertura } from './endereco.js';
import { entrarNaAplicacao } from './entrar.js';
import { escrever } from './escrever.js';
import { avisoDePendencias } from './pontos-estado.js';
import { criarPontos } from './pontos.js';
import { lerResposta } from './resposta.js';
import { avisoDaConsulta, enderecoDaSala, etapaAparece, idDaSala, INICIO, INICIO_SEM_COPIA, nomeDaTela } from './sala-estado.js';
import { formatarTempo, tempoDaEtapaCorrente } from './sala-tempo.js';
import { acompanharUso } from './uso.js';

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
  // Vale para a que nunca existiu, a encerrada e a de outra pessoa: dizer qual delas revelaria que ela existe.
  semSala: { estado: 'Esta sala não está disponível. Ela pode ter sido encerrada.', semPreview: 'Nenhuma aplicação para mostrar.', verSalas: true },
  outraSala: { estado: 'Você abriu outra sala neste navegador.', semPreview: '', abrir: 'Voltar para esta' },
  criando: { estado: 'Abrindo a sala', semPreview: 'A aplicação aparece aqui quando a sala ficar pronta.', encerrar: true },
  pronta: { estado: 'Pronta', semPreview: '', encerrar: true },
  pausada: {
    estado: 'Sala pausada por falta de uso.', semPreview: 'A aplicação volta quando você continuar.', abrir: 'Continuar', encerrar: true,
  },
  desligada: {
    estado: 'Esta sala não pode mais ser retomada. Encerre-a para abrir outra.', semPreview: 'Nenhuma aplicação para mostrar.', encerrar: true,
  },
  falhou: {
    estado: 'Não foi possível abrir a sala. Tente de novo ou fale com a equipe.', semPreview: 'Nenhuma aplicação para mostrar.', abrir: 'Tentar de novo',
  },
};

const COM_PONTOS = ['pronta', 'pausada', 'desligada'];

const elementos = Object.fromEntries([...document.querySelectorAll('[id]')].map((elemento) => [elemento.id, elemento]));
const linhasDasEtapas = ETAPAS.map(([etapa, nome]) => criarLinhaDaEtapa(etapa, nome));

const idDaTela = idDaSala(location.search); // a sala é sempre a do endereço
let entrou = false;
let sala = idDaTela === undefined ? null : undefined; // undefined: ainda não se sabe; null: não está disponível
let trocada = false; // a sessão entrou em outra: os pedidos à aplicação e à conversa já não são desta
let acaoEmAndamento = ''; // texto mostrado no lugar do estado
let erroDaAcao = '';
let aviso = ''; // por que a última consulta falhou
let consultaCorrente = 0;
let consultaPendente = false;
let proximaConsulta;
let chat;
let pontos;
let demonstracaoDaSala; // como entrar e com quem
let salaDaDemonstracao; // o id da sala cujos usuários estão na tela, ou sendo buscados
let mudou = false; // houve publicação ao vivo que o preview pode não ter
let mudouNaCarga = false; // desde que ele começou a carregar
let acompanharUsoEm; // também na janela do preview
let enderecoMexido = false; // a pessoa digitou no campo e ainda não foi
let camposMexidos = new Set(); // pela pessoa, na página que está no preview

if (window.parent !== window) {
  // Um link da página que toma o lugar da aplicação parada pode trazer para cá: dentro do preview, só ela interessa.
  setTimeout(() => location.replace('/'), 1000);
} else {
  document.querySelector('main').hidden = false;
  montarCabecalho(elementos.cabecalho);
  elementos.abrir.addEventListener('click', aoClicarEmAbrir);
  elementos.encerrar.addEventListener('click', () => {
    elementos.confirmacao.returnValue = '';
    pontos.carregar();
    elementos.confirmacao.showModal();
  });
  elementos.confirmacao.addEventListener('close', () => {
    if (elementos.confirmacao.returnValue === 'encerrar') {
      agir('Encerrando a sala…', encerrar);
    }
    if (elementos.confirmacao.returnValue === 'revisar') pontos.abrir();
  });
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
  chat = criarChat({
    agora, conferirSala: acompanharVisibilidade, aoPublicar: anotarMudanca, aoTerminar: atualizarPreview, aoEntrar: entrarComo,
    aoMudarPontos: () => pontos.carregar(), aoMudarAndamento: () => pontos.desenhar(),
  });
  pontos = criarPontos({ trabalhando: () => chat.trabalhando(), aoMudar: desenharPendencias });
  setInterval(desenharEtapas, 1000);
  elementos.barra.addEventListener('submit', irParaPagina);
  elementos.endereco.addEventListener('focus', () => elementos.endereco.select());
  elementos.endereco.addEventListener('input', () => (enderecoMexido = true));
  setInterval(mostrarEndereco, 1000); // a aplicação pode trocar de página sem carregar outra
  document.addEventListener('visibilitychange', acompanharVisibilidade);
  // Ao voltar pelo histórico, a página pode reaparecer como estava: é como abri-la de novo.
  window.addEventListener('pageshow', ({ persisted }) => {
    if (!persisted) return;
    entrou = false;
    consultar();
  });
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

async function consultar() {
  clearTimeout(proximaConsulta);
  if (sala === null) return; // o fim é definitivo
  const esta = ++consultaCorrente;
  consultaPendente = true;
  let nova;
  let falha = '';
  try {
    if (!entrou) await entrar();
    nova = await pedir('GET', `sala?sala=${idDaTela}`, LIMITE_DA_CONSULTA_MS);
  } catch (erro) {
    if (erro.status === 404) nova = null;
    else falha = avisoDaConsulta(erro);
  }
  if (esta !== consultaCorrente) return; // uma ação começou depois: a resposta pode ser de antes dela
  consultaPendente = false;
  aviso = falha;
  if (nova !== undefined) { // na falha, fica na tela o último estado conhecido
    trocada = nova?.ativa === false;
    if (trocada) elementos.confirmacao.close('');
    atualizarSala(nova);
  }
  desenhar();
  if (document.hidden) return;
  proximaConsulta = setTimeout(consultar, sala?.estado === 'criando' ? INTERVALO_CRIANDO_MS : INTERVALO_MS);
}

/** Entrar a torna a ativa da sessão, que é a que a aplicação mostra. */
async function entrar() {
  await pedir('POST', `salas/${idDaTela}/entrar`, LIMITE_DA_ACAO_MS);
  entrou = true;
}

function aoClicarEmAbrir() {
  if (trocada) return agir('Voltando para a sala…', entrar);
  if (sala.estado === 'pausada') return agir('Retomando a sala…', () => pedir('POST', `salas/${idDaTela}/retomar`, LIMITE_DA_ACAO_MS));
  return agir('Abrindo a sala…', tentarDeNovo);
}

/** A ação fica em andamento até a página sair. No lugar desta, para "voltar" não trazer a sala que acabou. */
function irPara(endereco) {
  location.replace(endereco);
  return new Promise(() => {});
}

async function encerrar() {
  const semCopia = await encerrarSala(idDaTela);
  return irPara(semCopia ? INICIO_SEM_COPIA : INICIO);
}

/** A que falhou ainda ocupa uma vaga. */
async function tentarDeNovo() {
  const { projetoId } = sala;
  await encerrarSala(idDaTela);
  let nova;
  try {
    nova = await pedir('POST', 'salas', LIMITE_DA_ACAO_MS, { projetoId });
  } catch (erro) {
    atualizarSala(null);
    throw erro;
  }
  return irPara(enderecoDaSala(nova.id));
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
    erroDaAcao = motivoDaFalha(erro);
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

function desenhar() {
  const nome = nomeDaTela(sala, aviso, trocada);
  const tela = TELAS[nome];
  document.body.dataset.estado = nome;
  document.title = sala ? `Sala · ${sala.projetoNome}` : 'Sala';

  const pronta = estaPronta();
  elementos.vistas.hidden = elementos.chat.hidden = !pronta;
  chat.acompanhar(pronta ? sala.id : undefined);
  const comPontos = !trocada && COM_PONTOS.includes(sala?.estado);
  // Fora da sala pronta não há conversa na tela, e ainda se pode enviar ou cancelar um envio.
  const lugarDosPontos = elementos[pronta ? 'pontos-na-conversa' : 'pontos-no-painel'];
  if (!lugarDosPontos.contains(elementos['linha-dos-pontos'])) lugarDosPontos.append(elementos['linha-dos-pontos']);
  elementos['pontos-no-painel'].hidden = pronta || !comPontos;
  pontos.acompanhar(comPontos ? sala.id : undefined);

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
  escrever(elementos.conexao, aviso === erroDaAcao ? '' : aviso);

  desenharBotao(elementos.abrir, Boolean(tela.abrir));
  escrever(elementos.abrir, tela.abrir);
  desenharBotao(elementos.encerrar, Boolean(tela.encerrar));
  elementos['ver-salas'].hidden = !tela.verSalas;

  desenharEtapas();
  desenharPreview(tela);
  desenharDemonstracao();
  escrever(elementos.anuncio, textoDoAnuncio(tela));
}

/** Na confirmação de encerrar. */
function desenharPendencias() {
  const { podeEnviar, ...quantos } = pontos.pendencias();
  const frase = avisoDePendencias(quantos);
  escrever(elementos.pendencias, frase);
  elementos.pendencias.hidden = !frase;
  elementos['revisar-antes'].hidden = !podeEnviar;
  elementos['revisar-antes'].className = podeEnviar ? 'principal' : '';
  elementos['confirmar-encerramento'].className = podeEnviar ? '' : 'principal';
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
    limparEndereco();
    if (salaDoPreview) {
      quadro = document.createElement('iframe');
      quadro.title = 'Aplicação da sala';
      quadro.dataset.sala = salaDoPreview;
      quadro.addEventListener('load', aoCarregarPreview);
      elementos.preview.append(quadro);
      abrirAplicacao(quadro, sala.caminho);
    }
  }
  elementos.barra.hidden = !salaDoPreview;
  elementos['sem-preview'].hidden = Boolean(salaDoPreview);
  escrever(elementos['sem-preview'], tela.semPreview);
}

async function abrirAplicacao(quadro, caminho) {
  if (!caminho) return void (quadro.src = '/');
  const pagina = await paginaDeAbertura(caminho, location.origin);
  // Enquanto isso, a sala pode ter acabado, ou a pessoa ter escolhido uma página.
  if (quadro.isConnected && !quadro.src) quadro.src = pagina;
}

function irParaPagina(evento) {
  evento.preventDefault();
  const quadro = elementos.preview.querySelector('iframe');
  if (!quadro) return;
  const pagina = lerEndereco(elementos.endereco.value, location);
  escrever(elementos['erro-do-endereco'], pagina === undefined ? 'Aqui só abrem páginas desta aplicação, como /clientes.' : '');
  if (pagina === undefined) return;
  enderecoMexido = false;
  elementos.endereco.value = pagina;
  elementos.endereco.blur(); // no celular, recolhe o teclado
  // Pela janela, a página a que já se foi é recarregada, e as visitadas ficam no histórico. Fora da aplicação, não há acesso a ela.
  try {
    if (!quadro.src) throw new Error('ainda não abriu nenhuma');
    if (enderecoAtual(quadro.contentWindow, location.origin) === pagina) quadro.contentWindow.location.reload();
    else quadro.contentWindow.location.assign(pagina);
  } catch {
    quadro.src = pagina;
  }
}

/** O que a pessoa está digitando fica como está. */
function mostrarEndereco() {
  const { endereco } = elementos;
  if (enderecoMexido || document.activeElement === endereco) return;
  const atual = enderecoAtual(elementos.preview.querySelector('iframe')?.contentWindow, location.origin);
  if (endereco.value !== atual) endereco.value = atual;
}

function limparEndereco() {
  enderecoMexido = false;
  elementos.endereco.value = '';
  escrever(elementos['erro-do-endereco'], '');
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
    const { ok, status, dados: demonstracao } = await lerResposta(resposta);
    if (status === 404) return; // o arquivo do projeto não pôde ser lido, e insistir não o traz
    if (!ok) throw new Error();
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
  if (document.activeElement !== elementos.endereco) enderecoMexido = false;
  mostrarEndereco();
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
