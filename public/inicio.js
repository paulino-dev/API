import { agora, encerrarSala, motivoDaFalha, pedir } from './api.js';
import { montarCabecalho } from './cabecalho.js';
import { escrever } from './escrever.js';
import { montarInicio, nomeLido, novidades, ultimoUso } from './inicio-estado.js';
import { avisoDaConsulta, enderecoDaSala, INICIO, INICIO_SEM_COPIA } from './sala-estado.js';

const INTERVALO_CRIANDO_MS = 3000;
const INTERVALO_MS = 10_000;
const LIMITE_DA_CONSULTA_MS = 15_000;
const LIMITE_DA_ACAO_MS = 120_000;

const SEM_COPIA = 'A sala foi encerrada, mas não foi possível guardar uma cópia das alterações.';

const ACOES = {
  entrar: { rotulo: 'Entrar' }, // é um link
  continuar: { rotulo: 'Continuar', agir: (sala) => agir('Retomando a sala…', () => continuar(sala)) },
  tentar: { rotulo: 'Tentar de novo', agir: (sala) => agir('Abrindo a sala…', () => tentarDeNovo(sala)) },
  encerrar: { rotulo: 'Encerrar sala', agir: confirmarEncerramento },
};

const elementos = Object.fromEntries([...document.querySelectorAll('[id]')].map((elemento) => [elemento.id, elemento]));
const itens = new Map(); // o que está na tela, pelo id da sala

let inicio; // undefined até a primeira consulta que der certo
let ocupada = false; // há uma ação em andamento
let salaAEncerrar;
let consultaCorrente = 0;
let consultaPendente = false;
let proximaConsulta;

if (window.parent !== window) {
  // Sem sala ativa, o proxy traz para cá quem pede a aplicação. Dentro do preview isso só dura até a tela de fora
  // perceber: tenta de novo, sem desenhar.
  setTimeout(() => location.replace('/'), 1000);
} else {
  document.querySelector('main').hidden = false;
  montarCabecalho(elementos.cabecalho);
  elementos.abertura.addEventListener('submit', (evento) => {
    evento.preventDefault();
    if (!elementos.abrir.disabled) agir('Abrindo a sala…', () => abrir(projetoEscolhido()));
  });
  elementos.confirmacao.addEventListener('close', () => {
    if (elementos.confirmacao.returnValue === 'encerrar') agir('Encerrando a sala…', () => encerrar(salaAEncerrar.id));
  });
  if (INICIO + location.search === INICIO_SEM_COPIA) {
    escrever(elementos['sem-copia'], SEM_COPIA);
    history.replaceState(null, '', INICIO); // recarregar a página não repete o aviso
  }
  document.addEventListener('visibilitychange', acompanharVisibilidade);
  // Ao voltar pelo histórico, a página pode reaparecer como estava ao sair, com a ação que levou à sala.
  window.addEventListener('pageshow', ({ persisted }) => {
    if (!persisted) return;
    ocupada = false;
    escrever(elementos.andamento, '');
    consultar();
  });
  acompanharVisibilidade();
}

/** Com a aba oculta, não há consultas; ao voltar a ficar visível, consulta logo. */
function acompanharVisibilidade() {
  clearTimeout(proximaConsulta);
  if (!document.hidden && !consultaPendente && !ocupada) consultar();
}

async function consultar() {
  clearTimeout(proximaConsulta);
  const esta = ++consultaCorrente;
  consultaPendente = true;
  let novo;
  let aviso = '';
  try {
    novo = montarInicio(await pedir('GET', 'salas', LIMITE_DA_CONSULTA_MS));
  } catch (erro) {
    aviso = avisoDaConsulta(erro);
  }
  if (esta !== consultaCorrente) return; // uma ação começou depois: a resposta pode ser de antes dela
  consultaPendente = false;
  escrever(elementos.aviso, aviso);
  if (novo) { // na falha, fica na tela o último estado conhecido
    escrever(elementos.anuncio, novidades(inicio?.salas, novo.salas));
    inicio = novo;
  }
  desenhar();
  if (document.hidden) return;
  const abrindo = inicio?.salas.some(({ estado }) => estado === 'criando');
  proximaConsulta = setTimeout(consultar, abrindo ? INTERVALO_CRIANDO_MS : INTERVALO_MS);
}

async function agir(descricao, operacao) {
  const origem = document.activeElement;
  clearTimeout(proximaConsulta);
  consultaCorrente++;
  ocupada = true;
  escrever(elementos.erro, '');
  escrever(elementos['sem-copia'], '');
  escrever(elementos.andamento, descricao);
  desenhar();
  let falha = '';
  try {
    await operacao();
  } catch (erro) {
    falha = motivoDaFalha(erro);
  }
  await consultar();
  ocupada = false;
  escrever(elementos.andamento, '');
  escrever(elementos.erro, falha);
  desenhar();
  // O botão usado perde o foco ao ser desabilitado, e pode ter sumido.
  if (document.activeElement !== document.body) return;
  const destino = origem?.isConnected ? origem : botaoPrincipal(origem?.dataset.sala);
  if (destino && !destino.disabled) destino.focus();
  if (document.activeElement === document.body) elementos.titulo.focus();
}

/** O que a sala oferece agora, se ela ainda estiver na lista. */
function botaoPrincipal(id) {
  return itens.get(id)?.botoes.values().next().value;
}

/** A ação fica em andamento até a página sair. */
function irParaSala(id) {
  location.assign(enderecoDaSala(id));
  return new Promise(() => {});
}

async function abrir(projetoId) {
  const { id } = await pedir('POST', 'salas', LIMITE_DA_ACAO_MS, { projetoId });
  return irParaSala(id);
}

async function continuar({ id }) {
  await pedir('POST', `salas/${id}/retomar`, LIMITE_DA_ACAO_MS);
  return irParaSala(id);
}

async function encerrar(id) {
  if (await encerrarSala(id)) escrever(elementos['sem-copia'], SEM_COPIA);
}

/** A que falhou ainda ocupa uma vaga. */
async function tentarDeNovo({ id, projetoId }) {
  await encerrarSala(id);
  return abrir(projetoId);
}

function confirmarEncerramento(sala) {
  if (sala.estado === 'falhou') return agir('Encerrando a sala…', () => encerrarSala(sala.id)); // nada foi feito nela
  salaAEncerrar = sala;
  escrever(elementos.pendencias, sala.pendencias);
  elementos.pendencias.hidden = !sala.pendencias;
  elementos.confirmacao.returnValue = '';
  elementos.confirmacao.showModal();
}

function projetoEscolhido() {
  return inicio.projetos.length === 1 ? inicio.projetos[0].id : elementos.projeto.value;
}

function desenhar() {
  if (!inicio) return escrever(elementos.mensagem, elementos.aviso.textContent ? '' : 'Consultando as suas salas…');
  escrever(elementos.mensagem, inicio.mensagem);
  desenharSalas();
  desenharAbertura();
}

/** Cada sala mantém o elemento dela: recriá-lo tiraria o foco de quem usa o teclado. */
function desenharSalas() {
  const { salas } = inicio;
  const presentes = new Set(salas.map(({ id }) => id));
  const comFoco = document.activeElement;
  for (const [id, item] of itens) {
    if (presentes.has(id)) continue;
    item.linha.remove();
    itens.delete(id);
  }
  for (const sala of salas) {
    if (!itens.has(sala.id)) itens.set(sala.id, criarItem());
    desenharItem(itens.get(sala.id), sala);
  }
  const naOrdem = salas.map(({ id }) => itens.get(id).linha);
  if (naOrdem.some((linha, i) => elementos.salas.children[i] !== linha)) {
    elementos.salas.append(...naOrdem);
    if (comFoco?.isConnected && comFoco !== document.activeElement) comFoco.focus(); // mudar de lugar tira o foco
  }
  elementos.salas.hidden = salas.length === 0;
  if (comFoco && !comFoco.isConnected && !ocupada) (botaoPrincipal(comFoco.dataset.sala) ?? elementos.titulo).focus();
}

function criarItem() {
  const criar = (nome, classe) => Object.assign(document.createElement(nome), { className: classe });
  const [linha, dados, projeto, abertura, situacao, uso, equipe, motivo, acoes] = [
    criar('li', ''), criar('div', ''), criar('h2', ''), criar('p', 'abertura-da-sala'), criar('p', 'situacao'), criar('p', 'uso'), criar('p', 'para-equipe'),
    criar('pre', 'motivo'), criar('div', 'acoes'),
  ];
  motivo.tabIndex = 0;
  motivo.setAttribute('role', 'region');
  motivo.setAttribute('aria-label', 'Motivo da falha');
  dados.append(projeto, abertura, situacao, uso, equipe, motivo);
  linha.append(dados, acoes);
  return { linha, projeto, abertura, situacao, uso, equipe, motivo, acoes, botoes: new Map() };
}

function desenharItem(item, sala) {
  item.linha.dataset.estado = sala.estado;
  escrever(item.projeto, sala.projeto);
  escrever(item.abertura, sala.abertura.replace(/^./, (letra) => letra.toUpperCase()));
  escrever(item.situacao, sala.situacao);
  const uso = ultimoUso(sala.usadaEm, agora());
  escrever(item.uso, uso && `Último uso: ${uso}`);
  escrever(item.equipe, sala.paraEquipe);
  escrever(item.motivo, sala.motivo);
  item.motivo.hidden = !sala.motivo;
  for (const [acao, botao] of item.botoes) {
    if (sala.acoes.includes(acao)) continue;
    botao.remove();
    item.botoes.delete(acao);
  }
  for (const acao of sala.acoes) {
    if (!item.botoes.has(acao)) {
      const botao = criarBotao(acao, sala);
      item.botoes.set(acao, botao);
      item.acoes.append(botao);
    }
    const botao = item.botoes.get(acao);
    escrever(botao.querySelector('span'), `: ${nomeLido(sala)}`);
    if (ACOES[acao].agir) botao.disabled = ocupada;
    else habilitarLink(botao, !ocupada && enderecoDaSala(sala.id));
    botao.className = acao === sala.acoes[0] ? 'botao principal' : 'botao';
  }
}

/** O link não tem `disabled`: sem endereço, nada o abre, e o `tabindex` mantém nele o foco do teclado. */
function habilitarLink(link, endereco) {
  if (endereco) {
    link.href = endereco;
    for (const atributo of ['aria-disabled', 'role', 'tabindex']) link.removeAttribute(atributo);
  } else {
    link.setAttribute('tabindex', '0');
    link.setAttribute('role', 'link');
    link.setAttribute('aria-disabled', 'true');
    link.removeAttribute('href');
  }
}

function criarBotao(acao, sala) {
  const { rotulo, agir: aoClicar } = ACOES[acao];
  const botao = document.createElement(aoClicar ? 'button' : 'a');
  const deQual = document.createElement('span');
  deQual.className = 'so-leitor';
  botao.dataset.sala = sala.id;
  botao.append(rotulo, deQual);
  if (aoClicar) {
    botao.type = 'button';
    // A sala de agora: o estado dela pode ter mudado desde que o botão foi criado.
    botao.addEventListener('click', () => aoClicar(inicio.salas.find(({ id }) => id === sala.id) ?? sala));
  }
  return botao;
}

function desenharAbertura() {
  const { projetos, vagas } = inicio;
  elementos.abertura.hidden = projetos.length === 0;
  elementos.unico.hidden = projetos.length !== 1;
  escrever(elementos.unico, projetos[0]?.nome);
  elementos.escolha.hidden = projetos.length < 2;
  desenharProjetos(projetos);
  escrever(elementos.vagas, vagas);
  elementos.vagas.hidden = !vagas;
  elementos.abrir.disabled = ocupada || Boolean(vagas);
}

/** Só mexe na lista se ela mudou, e mantém a escolha da pessoa. */
function desenharProjetos(projetos) {
  const lista = JSON.stringify(projetos);
  if (elementos.projeto.dataset.lista === lista) return;
  const escolhido = elementos.projeto.value;
  elementos.projeto.dataset.lista = lista;
  elementos.projeto.replaceChildren(...projetos.map(({ id, nome }) => {
    const opcao = document.createElement('option');
    opcao.value = id;
    opcao.textContent = nome;
    return opcao;
  }));
  if (projetos.some(({ id }) => id === escolhido)) elementos.projeto.value = escolhido;
}
