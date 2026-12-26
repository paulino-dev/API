// O que a revisão dos pontos mostra, sem tocar na página.

/** Igual em toda tela: é da plataforma, e não uma fala do agente. */
export const AVISO = 'A equipe analisa cada solicitação antes de implementar, para validar a melhor solução. '
  + 'Se tiver uma alternativa, ela entra em contato com você.';

export const LIMITES = { titulo: 120, descricao: 4000 }; // os mesmos da plataforma

const SITUACOES = {
  enviado: 'enviado', 'na-fila': 'na fila para a equipe', impossivel: 'não foi possível enviar; fale com a equipe',
};
const DESFEITO = { tudo: 'a mudança foi desfeita', parte: 'parte da mudança foi desfeita: confira o texto' };

const eRascunho = ({ situacao }) => situacao === 'rascunho';
export const contarPontos = (quantos) => `${quantos} ponto${quantos === 1 ? '' : 's'}`;

/** O que ainda não foi enviado. */
export function pendentes(lista) {
  return { pontos: lista?.pontos.filter(eRascunho).length ?? 0, mudancas: lista?.foraDaLista.length ?? 0 };
}

export const haPendentes = (lista) => Object.values(pendentes(lista)).some(Boolean);

/** Vazio sem nada pendente. */
export function avisoDePendencias({ pontos = 0, mudancas = 0 }) {
  const partes = [
    pontos > 0 && `${contarPontos(pontos)} não enviado${pontos === 1 ? '' : 's'}`,
    mudancas > 0 && `${mudancas} mudança${mudancas === 1 ? '' : 's'} fora da lista`,
  ].filter(Boolean);
  return partes.length > 0 ? `Há ${partes.join(' e ')}.` : '';
}

/** Acima do campo de escrever; `undefined` se não há o que mostrar. */
export function linhaDosPontos(lista) {
  if (!lista || lista.pontos.length + lista.foraDaLista.length === 0) return undefined;
  const { pontos, foraDaLista, podeMexer = true } = lista;
  const texto = pontos.length > 0 ? `Pontos definidos (${pontos.filter(eRascunho).length || pontos.length})` : `Mudanças fora da lista (${foraDaLista.length})`;
  return { texto, botao: podeMexer && haPendentes(lista) ? 'Revisar e enviar' : 'Ver pontos' };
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
  const falhou = ({ situacao }) => situacao === 'impossivel';
  const embaixo = pontos.filter((ponto) => !ficaEmCima(ponto));
  return {
    rascunhos: [...pontos.filter(ficaEmCima), ...sumidos].sort((a, b) => a.numero - b.numero),
    encaminhados: embaixo.filter((ponto) => !falhou(ponto)),
    falhos: embaixo.filter(falhou),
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

/**
 * O que mudou no que pode ser enviado, para a pessoa conferir: os pontos novos e os alterados, pelo número. `undefined` se nada mudou.
 * `minha`: a ação dela que deu certo nesse meio-tempo, que não conta. Como a plataforma só a aceita sobre a lista que a pessoa viu,
 * o ponto que ela incluiu é o primeiro dos novos.
 * @param {{ acao?: string, dados?: { numero?: number, numeros?: number[], mudanca?: number } }} [minha]
 * @returns {Map<number, 'novo' | 'mudou'> | undefined}
 */
export function aConferir(antes, depois, { acao, dados = {} } = {}) {
  const rascunhos = ({ pontos }) => new Map(pontos.filter(eRascunho).map((ponto) => [ponto.numero, ponto]));
  const fora = ({ foraDaLista }) => foraDaLista.map(({ mudanca }) => mudanca).filter((mudanca) => mudanca !== dados.mudanca).join();
  const [anteriores, atuais] = [rascunhos(antes), rascunhos(depois)];
  const meus = new Set([dados.numero, ...(dados.numeros ?? [])]);
  if (acao === 'incluir') meus.add(Math.min(...[...atuais.keys()].filter((numero) => antes.pontos.every((ponto) => ponto.numero !== numero))));
  const marcas = new Map();
  for (const [numero, ponto] of atuais) {
    if (meus.has(numero)) continue;
    const anterior = anteriores.get(numero);
    if (!anterior) marcas.set(numero, 'novo');
    else if (JSON.stringify(anterior) !== JSON.stringify(ponto)) marcas.set(numero, 'mudou');
  }
  const saiu = [...anteriores.keys()].some((numero) => !atuais.has(numero) && !meus.has(numero));
  return marcas.size > 0 || saiu || fora(antes) !== fora(depois) ? marcas : undefined;
}

/** O que dizer no aviso de conferir, se as marcas nos pontos não mostram tudo: algum saiu, ou mudou o que está fora da lista. */
export function semMarca(antes, depois, marcas, { dados = {} } = {}) {
  const atuais = new Set(depois.pontos.filter(eRascunho).map(({ numero }) => numero));
  const saiu = antes.pontos.some((ponto) => eRascunho(ponto) && !atuais.has(ponto.numero));
  if (marcas.size === 0) return novidades(antes, depois);
  const daLista = saiu ? novidades({ ...antes, foraDaLista: [] }, { ...depois, foraDaLista: [] }) : '';
  return [daLista, ...entraram(antes, depois), ...sairam(antes, depois, dados.mudanca)].filter(Boolean).join(' ');
}

const quemFalta = (de, em) => de.foraDaLista.filter(({ mudanca }) => em.foraDaLista.every((outra) => outra.mudanca !== mudanca));
const entraram = (antes, depois) => quemFalta(depois, antes).map(({ resumo }) => `Fora da lista: ${resumo}.`);
const sairam = (antes, depois, minha) => quemFalta(antes, depois).filter(({ mudanca }) => mudanca !== minha)
  .map(({ resumo }) => `Saiu das mudanças fora da lista: ${resumo}.`);

/** O que mudou na lista, em palavras. */
export function novidades(antes, depois) {
  if (!antes) return '';
  const anteriores = new Map(antes.pontos.map((ponto) => [ponto.numero, ponto]));
  const atuais = new Set(depois.pontos.map(({ numero }) => numero));
  const frases = [
    ...depois.pontos.map((ponto) => novidadeDoPonto(anteriores.get(ponto.numero), ponto)),
    ...antes.pontos.filter(({ numero }) => !atuais.has(numero)).map(({ titulo }) => `Saiu da lista: ${titulo}.`),
    ...entraram(antes, depois),
  ].filter(Boolean);
  return (frases.length > 0 ? frases : sairam(antes, depois)).join(' '); // a que saiu, só sem mais nada: em geral, ela entrou num ponto novo
}

function novidadeDoPonto(antes, ponto) {
  const { titulo, situacao, desfeito } = ponto;
  if (!antes) return `Novo na lista: ${titulo}.`;
  if (antes.situacao !== situacao) return eRascunho(ponto) ? `Voltou à lista: ${titulo}.` : `${titulo}: ${SITUACOES[situacao]}.`;
  if (antes.desfeito !== desfeito && desfeito) return `${titulo}: ${DESFEITO[desfeito]}.`;
  return antes.titulo !== titulo || antes.descricao !== ponto.descricao ? `Mudou: ${titulo}.` : '';
}
