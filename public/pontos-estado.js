// O que a revisão dos pontos mostra, sem tocar na página.

/** Igual em toda tela: é da plataforma, e não uma fala do agente. */
export const AVISO = 'A equipe analisa cada solicitação antes de implementar, para validar a melhor solução. '
  + 'Se tiver uma alternativa, ela entra em contato com você.';

export const LIMITES = { titulo: 120, descricao: 4000 }; // os mesmos da plataforma

const SITUACOES = {
  enviado: 'enviado', 'na-fila': 'na fila para a equipe', impossivel: 'não foi possível enviar; fale com a equipe',
};
const DESFEITO = { tudo: 'a mudança foi desfeita', parte: 'parte da mudança foi desfeita' };

const eRascunho = ({ situacao }) => situacao === 'rascunho';
export const contarPontos = (quantos) => `${quantos} ponto${quantos === 1 ? '' : 's'}`;

/** O que ainda não foi enviado: os rascunhos e as mudanças fora da lista. */
export function pendentes(lista) {
  return lista ? lista.pontos.filter(eRascunho).length + lista.foraDaLista.length : 0;
}

/** Vazio sem nenhum. */
export function avisoDePendencias(quantos) {
  return quantos ? `Há ${contarPontos(quantos)} não enviado${quantos === 1 ? '' : 's'}.` : '';
}

/** Acima do campo de escrever; `undefined` se não há o que mostrar. */
export function linhaDosPontos(lista) {
  if (!lista || lista.pontos.length + lista.foraDaLista.length === 0) return undefined;
  const { pontos, foraDaLista, podeMexer = true } = lista;
  const texto = pontos.length > 0 ? `Pontos definidos (${pontos.filter(eRascunho).length || pontos.length})` : `Mudanças fora da lista (${foraDaLista.length})`;
  return { texto, botao: podeMexer && pendentes(lista) > 0 ? 'Revisar e enviar' : 'Ver pontos' };
}

const semNada = ({ desfeito }) => desfeito === 'tudo';

/** `escolhas`: o que a pessoa marcou ou desmarcou, pelo número. Vale enquanto as mudanças do ponto continuarem como ela viu. */
export function escolher(escolhas, ponto, marcado) {
  return new Map(escolhas).set(ponto.numero, { marcado, semNada: semNada(ponto) });
}

export function estaMarcado(ponto, escolhas) {
  const escolha = escolhas.get(ponto.numero);
  return escolha?.semNada === semNada(ponto) ? escolha.marcado : !semNada(ponto);
}

export function marcados(pontos, escolhas) {
  return pontos.filter((ponto) => eRascunho(ponto) && estaMarcado(ponto, escolhas)).map(({ numero }) => numero);
}

export function botaoDoEnvio(quantos) {
  return { texto: quantos === 0 ? 'Enviar' : `Enviar ${contarPontos(quantos)}`, desligado: quantos === 0 };
}

/** @param {{ situacao: string, desfeito?: string, enviadoEm?: string }} ponto */
export function situacaoDoPonto({ situacao, desfeito, enviadoEm }) {
  if (situacao === 'rascunho') return DESFEITO[desfeito] ?? '';
  return situacao === 'enviado' && enviadoEm ? `${SITUACOES.enviado} em ${diaEMes(enviadoEm)}` : SITUACOES[situacao];
}

function diaEMes(iso) {
  const data = new Date(iso);
  return [data.getDate(), data.getMonth() + 1].map((numero) => String(numero).padStart(2, '0')).join('/');
}

/**
 * `daPessoa`: quem lê é quem abriu a sala. Vazio se a frase não foi guardada.
 * @param {{ frase: string, fraseDe?: string }} ponto
 * @param {boolean} daPessoa
 */
export function dizerFrase({ frase, fraseDe }, daPessoa) {
  return frase && `${fraseDe ?? (daPessoa ? 'Você' : 'O cliente')} disse: “${frase}”`;
}

/** `editando`: os que estão abertos para edição, pelo número. Ficam onde estão, mesmo que saiam da lista: há texto da pessoa neles. */
export function separar(pontos, editando) {
  const presentes = new Set(pontos.map(({ numero }) => numero));
  const sumidos = [...editando.values()].filter(({ numero }) => !presentes.has(numero));
  const ficaEmCima = (ponto) => eRascunho(ponto) || editando.has(ponto.numero);
  return {
    rascunhos: [...pontos.filter(ficaEmCima), ...sumidos].sort((a, b) => a.numero - b.numero),
    enviados: pontos.filter((ponto) => !ficaEmCima(ponto)),
  };
}

/** Só perto do limite, e depois dele. */
export function contagem(texto, limite) {
  const restam = limite - texto.length;
  if (restam > Math.max(15, limite / 10)) return '';
  const caracteres = (quantos) => `${quantos} caractere${quantos === 1 ? '' : 's'}`;
  const maximo = String(limite).replace(/\B(?=(\d{3})+$)/g, '.');
  if (restam === 0) return `Chegou ao limite de ${maximo} caracteres.`;
  return restam > 0 ? `Ainda cabe${restam === 1 ? '' : 'm'} ${caracteres(restam)}.` : `Passou ${caracteres(-restam)} do limite de ${maximo}.`;
}

/** O que dizer a quem usa leitor de tela quando a lista muda. */
export function novidades(antes, depois) {
  if (!antes) return '';
  const anteriores = new Map(antes.pontos.map((ponto) => [ponto.numero, ponto]));
  const atuais = new Set(depois.pontos.map(({ numero }) => numero));
  const foraAntes = new Set(antes.foraDaLista.map(({ mudanca }) => mudanca));
  return [
    ...depois.pontos.map((ponto) => novidadeDoPonto(anteriores.get(ponto.numero), ponto)),
    ...antes.pontos.filter(({ numero }) => !atuais.has(numero)).map(({ titulo }) => `Saiu da lista: ${titulo}.`),
    ...depois.foraDaLista.filter(({ mudanca }) => !foraAntes.has(mudanca)).map(({ resumo }) => `Fora da lista: ${resumo}.`),
  ].filter(Boolean).join(' ');
}

function novidadeDoPonto(antes, ponto) {
  const { titulo, situacao, desfeito } = ponto;
  if (!antes) return `Novo na lista: ${titulo}.`;
  if (antes.situacao !== situacao) return eRascunho(ponto) ? `Voltou à lista: ${titulo}.` : `${titulo}: ${SITUACOES[situacao]}.`;
  if (antes.desfeito !== desfeito && desfeito) return `${titulo}: ${DESFEITO[desfeito]}.`;
  return antes.titulo !== titulo || antes.descricao !== ponto.descricao ? `Mudou: ${titulo}.` : '';
}
