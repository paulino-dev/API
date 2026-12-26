import { nomeDaSala } from './admin-estado.js';
import { motivoDaFalha } from './api.js';
import { escrever } from './escrever.js';
import { dataEHora } from './inicio-estado.js';
import { criar, criarBotao, escreverOuEsconder, sincronizar } from './partes.js';
import { dizerFrase } from './pontos-estado.js';
import { criarImagens } from './pontos-imagens.js';

const SITUACOES = {
  rascunho: 'Ainda não enviado', 'na-fila': 'Na fila', criando: 'Criando a issue', enviado: 'Enviado', impossivel: 'Não foi possível enviar',
};
const DESFEITO = { tudo: 'Todas as mudanças foram desfeitas na sala.', parte: 'Parte das mudanças foi desfeita na sala.' };
const EFEITO = 'O ponto volta para a lista de quem abriu a sala, sem ser enviado.';
const NA_ENCERRADA = 'Como a sala foi encerrada, ninguém poderá enviá-lo de novo.';

/** O diálogo com os pontos de uma sala. O administrador lê, e só pode devolver o que ainda não tem issue. */
export function criarPontosDaSala({ elementos, pedir, confirmar, consultar }) {
  const dialogo = elementos['pontos-da-sala'];
  const itens = new Map();
  let aberta; // { sala, lista, devolvendo }

  elementos['pontos-fechar'].addEventListener('click', () => dialogo.close());
  elementos['fechar-ampliada'].addEventListener('click', () => elementos.ampliada.close());
  dialogo.addEventListener('close', () => {
    if (!dialogo.open) aberta = undefined; // pode já ter sido aberto de novo
  });

  async function abrir(sala) {
    const esta = aberta = { sala, lista: { encerrada: false, pontos: [], foraDaLista: [] }, devolvendo: false };
    escrever(elementos['pontos-titulo'], `Pontos: ${nomeDaSala(sala)}`);
    escrever(elementos['pontos-erro'], '');
    escrever(elementos['pontos-recado'], 'Buscando os pontos…');
    desenhar();
    dialogo.showModal();
    const falha = await buscar(esta);
    if (esta !== aberta) return;
    escrever(elementos['pontos-recado'], '');
    escrever(elementos['pontos-erro'], falha);
  }

  /** Devolve o motivo se falhar, e a lista fica como estava. */
  async function buscar(esta) {
    try {
      esta.lista = await pedir('GET', `admin/salas/${esta.sala.id}/pontos`);
    } catch (erro) {
      return motivoDaFalha(erro);
    }
    if (esta === aberta) desenhar();
    return '';
  }

  function confirmarDevolucao({ numero, titulo }) {
    const esta = aberta;
    confirmar({ titulo: `Devolver “${titulo}” ao cliente?`, texto: efeito(esta.lista), botao: 'Devolver' }, () => devolver(esta, numero, titulo));
  }

  async function devolver(esta, numero, titulo) {
    if (esta !== aberta || esta.devolvendo) return;
    esta.devolvendo = true;
    escrever(elementos['pontos-erro'], '');
    escrever(elementos['pontos-recado'], 'Devolvendo…');
    desenhar();
    let falha = '';
    try {
      await pedir('POST', `admin/salas/${esta.sala.id}/pontos/${numero}/retirada`, {});
    } catch (erro) {
      falha = `Não foi possível devolver “${titulo}”: ${motivoDaFalha(erro)}`;
    }
    const semLista = await buscar(esta); // também depois da recusa: a situação pode ser outra
    esta.devolvendo = false;
    consultar(); // a contagem na lista de salas
    if (esta !== aberta) return falha && escrever(elementos.erro, falha);
    desenhar();
    escrever(elementos['pontos-recado'], falha ? '' : `Devolvido: ${titulo}.`);
    escrever(elementos['pontos-erro'], falha || (semLista && `Não foi possível atualizar a lista: ${semLista}`));
    // O botão usado se desligou, e pode ter sumido.
    if ([document.body, dialogo, null].includes(document.activeElement)) (itens.get(numero)?.titulo ?? elementos['pontos-conteudo']).focus();
  }

  function desenhar() {
    const { pontos, foraDaLista } = aberta.lista;
    elementos['pontos-conteudo'].hidden = pontos.length + foraDaLista.length === 0;
    elementos['pontos-lista'].hidden = pontos.length === 0;
    sincronizar(elementos['pontos-lista'], itens, pontos, ({ numero }) => numero, criarItem, desenharItem);
    elementos['pontos-fora'].hidden = foraDaLista.length === 0;
    elementos['pontos-lista-de-fora'].replaceChildren(...foraDaLista.map(({ resumo }) => Object.assign(criar('li'), { textContent: resumo })));
  }

  function criarItem(numero) {
    const item = {
      linha: criar('li'), titulo: criar('h3'), situacao: criar('p', 'situacao'), envio: criar('p', 'linha'), issue: criar('p'), atraso: criar('p', 'aviso-do-item'),
      semImagens: criar('p', 'aviso-do-item'), desfeito: criar('p', 'aviso-do-item'), tela: criar('p', 'linha'), imagens: criarImagens(), frase: criar('p', 'frase'),
      descricao: criar('p', 'descricao'), simulado: criar('p', 'linha'), commits: criar('p', 'linha commits'), devolucao: criar('div', 'devolucao'), efeito: criar('p', 'linha'),
    };
    item.titulo.tabIndex = -1;
    item.devolver = criarBotao('Devolver ao cliente', () => confirmarDevolucao(item.dado));
    item.efeito.id = `efeito-da-devolucao-${numero}`;
    item.devolver.setAttribute('aria-describedby', item.efeito.id);
    item.devolucao.append(item.devolver, item.efeito);
    item.linha.append(
      item.titulo, item.situacao, item.envio, item.issue, item.atraso, item.devolucao, item.semImagens, item.desfeito, item.tela, item.imagens.elemento,
      item.frase, item.descricao, item.simulado, item.commits,
    );
    return item;
  }

  function desenharItem(item) {
    const { sala, lista, devolvendo } = aberta;
    const { numero, titulo, descricao, situacao, enviadoPor, enviadoEm, issue, atraso, motivoDasImagens, desfeito, tela, fraseDe, simulado, commits, podeDevolver } = item.dado;
    item.linha.dataset.situacao = situacao;
    escrever(item.titulo, `${numero}. ${titulo}`);
    escrever(item.situacao, SITUACOES[situacao]);
    escreverOuEsconder(item.envio, enviadoPor && enviadoEm && `${enviadoPor} enviou em ${dataEHora(enviadoEm)}`);
    item.issue.replaceChildren(...(issue ? [criarLink(`Issue #${issue.numero}`, issue.endereco)] : []));
    item.issue.hidden = !issue;
    escreverOuEsconder(item.atraso, atraso && `${situacao === 'impossivel' ? 'Motivo' : 'Atraso'}: ${atraso}`);
    escreverOuEsconder(item.semImagens, motivoDasImagens && `As imagens não estão na issue: ${motivoDasImagens}`);
    escreverOuEsconder(item.desfeito, DESFEITO[desfeito]);
    escreverOuEsconder(item.tela, tela && `Tela: ${tela}`);
    item.imagens.desenhar(item.dado, sala.id);
    escreverOuEsconder(item.frase, dizerFrase({ ...item.dado, fraseDe: fraseDe ?? sala.donoNome }, false));
    escrever(item.descricao, descricao);
    escreverOuEsconder(item.simulado, simulado && `Simulado na sala, sem efeito real: ${simulado}`);
    item.commits.replaceChildren(...(commits.length > 0 ? [legenda(commits), ...commits.map(criarCommit)] : []));
    item.commits.hidden = commits.length === 0;
    item.devolucao.hidden = !podeDevolver;
    item.devolver.disabled = devolvendo;
    escrever(item.devolver.querySelector('span'), `: ${titulo}`);
    escrever(item.efeito, efeito(lista));
  }

  return { abrir };
}

const efeito = ({ encerrada }) => (encerrada ? `${EFEITO} ${NA_ENCERRADA}` : EFEITO);
const legenda = ({ length }) => Object.assign(criar('span'), { textContent: length === 1 ? 'Commit:' : 'Commits:' });

function criarCommit({ commit, endereco, desfeito, foraDoGithub }) {
  const curto = commit.slice(0, 7);
  return criarLink(`${curto}${desfeito ? ' (desfeito)' : foraDoGithub ? ' (fora do GitHub)' : ''}`, endereco);
}

/** Sem um endereço do GitHub, só o texto. */
function criarLink(texto, endereco) {
  if (!endereco?.startsWith('https://github.com/')) return Object.assign(criar('span'), { textContent: texto });
  return Object.assign(criar('a'), { textContent: texto, href: endereco, target: '_blank', rel: 'noopener noreferrer' });
}
