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
];

const TELAS = {
  desconhecido: { estado: 'Consultando a sala…', semPreview: '' },
  semSala: { estado: 'Sem sala', semPreview: 'Nenhuma sala aberta.', abrir: 'Abrir sala' },
  criando: { estado: 'Abrindo a sala', semPreview: 'A aplicação aparece aqui quando a sala ficar pronta.', encerrar: true },
  pronta: { estado: 'Pronta', semPreview: '', encerrar: true },
  pausada: { estado: 'Pausada', semPreview: 'A sala está pausada.', encerrar: true },
  falhou: { estado: 'Não foi possível abrir a sala.', semPreview: 'Nenhuma aplicação para mostrar.', abrir: 'Tentar de novo' },
};

const e = Object.fromEntries([...document.querySelectorAll('[id]')].map((elemento) => [elemento.id, elemento]));
const linhasDasEtapas = ETAPAS.map(([etapa, nome]) => criarLinhaDaEtapa(etapa, nome));

let sala; // undefined: ainda não se sabe; null: não há sala
let acaoEmAndamento = ''; // texto mostrado no lugar do estado
let erroDaAcao = '';
let semConexao = false;
let adiantamentoDoServidor = 0;
let consultaCorrente = 0;
let proximaConsulta;

if (window.parent !== window) {
  // Sem sala ativa, o proxy traz para cá quem pede a aplicação. Dentro do preview isso só dura até o
  // servidor perceber a sala nova (ou a tela de fora perceber que ela acabou): tenta de novo, sem desenhar.
  setTimeout(() => location.replace('/'), 1000);
} else {
  document.querySelector('main').hidden = false;
  e.abrir.addEventListener('click', () => agir('POST', 'Abrindo a sala…'));
  e.encerrar.addEventListener('click', () => {
    e.confirmacao.returnValue = '';
    e.confirmacao.showModal();
  });
  e.confirmacao.addEventListener('close', () => {
    if (e.confirmacao.returnValue === 'encerrar') agir('DELETE', 'Encerrando a sala…');
  });
  setInterval(desenharEtapas, 1000);
  desenhar();
  consultar();
}

async function consultar() {
  clearTimeout(proximaConsulta);
  const esta = ++consultaCorrente;
  let resposta;
  try {
    resposta = await pedir('GET', LIMITE_DA_CONSULTA_MS);
  } catch {
    // Fica na tela o último estado conhecido.
  }
  if (esta !== consultaCorrente) return; // uma ação começou depois: a resposta pode ser de antes dela
  semConexao = resposta === undefined;
  if (!semConexao) atualizarSala(resposta);
  desenhar();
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
  if (document.activeElement === document.body) e.estado.focus();
}

function atualizarSala(nova) {
  if (nova?.id !== sala?.id && e.confirmacao.open) e.confirmacao.close(''); // a pergunta era sobre outra sala
  if (nova?.id !== sala?.id || nova?.estado !== sala?.estado) erroDaAcao = '';
  sala = nova;
}

/** Devolve a sala, ou null se não houver. */
async function pedir(metodo, limiteMs) {
  const resposta = await fetch(API, { method: metodo, cache: 'no-store', signal: AbortSignal.timeout(limiteMs) });
  const data = Date.parse(resposta.headers.get('Date'));
  if (data) adiantamentoDoServidor = data - Date.now();
  if (resposta.status === 204) return null;
  const dados = await resposta.json().catch(() => undefined);
  if (resposta.ok && dados !== undefined) return dados;
  const falha = new Error(dados?.erro ?? 'A plataforma respondeu com erro. Tente de novo.');
  throw Object.assign(falha, { status: resposta.status });
}

function nomeDaTela() {
  if (sala === undefined) return 'desconhecido';
  return sala === null ? 'semSala' : sala.estado;
}

function desenhar() {
  const nome = nomeDaTela();
  const tela = TELAS[nome];
  document.body.dataset.estado = nome;
  document.title = sala ? `Sala · ${sala.projetoNome}` : 'Sala';

  e.identificacao.hidden = !sala;
  escrever(e.projeto, sala?.projetoNome);
  escrever(e.branch, sala?.branch);
  escrever(e.commit, sala?.commit.slice(0, 7));
  e['versao-do-codigo'].hidden = !sala?.commit;

  escrever(e.estado, acaoEmAndamento || tela.estado);
  escrever(e.motivo, sala?.estado === 'falhou' ? sala.motivoDaFalha : '');
  e.motivo.hidden = !e.motivo.textContent;
  escrever(e.erro, erroDaAcao);
  e.erro.hidden = !erroDaAcao;
  escrever(e.conexao, semConexao ? 'Sem conexão com a plataforma. Tentando de novo…' : '');

  desenharBotao(e.abrir, Boolean(tela.abrir));
  escrever(e.abrir, tela.abrir);
  desenharBotao(e.encerrar, Boolean(tela.encerrar));

  desenharEtapas();
  desenharPreview(tela);
  escrever(e.anuncio, textoDoAnuncio(tela));
}

function desenharBotao(botao, visivel) {
  botao.hidden = !visivel;
  botao.disabled = Boolean(acaoEmAndamento);
}

/** Também roda a cada segundo, para o tempo da etapa corrente andar entre as consultas. */
function desenharEtapas() {
  e.etapas.hidden = !['criando', 'falhou'].includes(sala?.estado);
  if (e.etapas.hidden) return;
  for (const { etapa, linha, situacao } of linhasDasEtapas) {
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
  return { classe: 'corrente', texto: formatarTempo(tempoDaEtapaCorrente(sala, Date.now() + adiantamentoDoServidor)) };
}

/** O iframe só é criado quando a sala fica pronta: recriá-lo perderia a página em que a pessoa está. */
function desenharPreview(tela) {
  let quadro = e.preview.querySelector('iframe');
  const salaDoPreview = sala?.estado === 'pronta' ? sala.id : undefined;
  if (quadro?.dataset.sala !== salaDoPreview) {
    quadro?.remove();
    if (salaDoPreview) {
      quadro = document.createElement('iframe');
      quadro.title = 'Aplicação da sala';
      quadro.dataset.sala = salaDoPreview;
      quadro.src = '/';
      e.preview.append(quadro);
    }
  }
  e['sem-preview'].hidden = Boolean(salaDoPreview);
  escrever(e['sem-preview'], tela.semPreview);
}

function textoDoAnuncio(tela) {
  if (acaoEmAndamento) return acaoEmAndamento;
  const posicao = ETAPAS.findIndex(([etapa]) => etapa === sala?.etapa);
  if (posicao === -1 || !['criando', 'falhou'].includes(sala.estado)) return tela.estado;
  const etapa = ETAPAS[posicao][1];
  if (sala.estado === 'falhou') return `${tela.estado} Parou na etapa: ${etapa}.`;
  return `${tela.estado}, etapa ${posicao + 1} de ${ETAPAS.length}: ${etapa}`;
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
  e.etapas.append(linha);
  return { etapa, linha, situacao };
}
