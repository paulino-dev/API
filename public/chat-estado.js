// O estado da conversa, sem tocar na página. Recebe os eventos do servidor e os da própria tela.

export const ROTULOS = {
  pensando: 'Pensando…',
  alterando: 'Preparando a mudança…',
  publicando: 'Colocando na tela…',
  conferindo: 'Conferindo…',
  desfazendo: 'Desfazendo…',
  voltando: 'Voltando à versão anterior…',
};

/**
 * @typedef {object} Estado
 * @property {{ de: 'cliente' | 'agente' | 'aviso' | 'erro', texto: string }[]} mensagens só cresce
 * @property {string} campo o que está escrito no campo do pedido
 * @property {{ id: number, texto: string, aceito?: boolean, houveOutro?: boolean }} [enviando] ainda sem o evento `pedido`
 * @property {string} devolvido voltou ao campo sem que se saiba se o agente recebeu
 * @property {string} aviso aparece perto do campo
 * @property {'conflito' | 'troca'} [origemDoAviso] um 409, que pode ser da sala, ou a troca de sala
 * @property {boolean} ocupado
 * @property {boolean} parando
 * @property {'publicada' | 'desfeita'} [mudou] o que o pedido em andamento já fez na tela; publicar vale mais
 * @property {number} [inicio] do pedido em andamento, em ms
 * @property {string} parcial
 * @property {string} [atividade]
 * @property {number} gastoDaSalaUsd
 * @property {number} ultimo `n` do último evento guardado
 */

/** @returns {Estado} */
export function estadoInicial() {
  return {
    mensagens: [], campo: '', enviando: undefined, devolvido: '', aviso: '', origemDoAviso: undefined,
    ocupado: false, parando: false, mudou: undefined, inicio: undefined, parcial: '', atividade: undefined,
    gastoDaSalaUsd: 0, ultimo: 0,
  };
}

/** @param {Estado} estado */
export function podeEnviar({ ocupado, enviando, campo }) {
  return !ocupado && !enviando && campo.trim() !== '';
}

/**
 * O pedido ainda a caminho também conta: a lista de pontos vai com ele.
 * @param {Estado} estado
 */
export function trabalhando({ ocupado, enviando }) {
  return ocupado || Boolean(enviando);
}

/** @param {Estado} estado */
export function mostrarExemplos({ campo }) {
  return !campo.trim();
}

/**
 * @param {Estado} estado
 * @param {boolean} carregada a conversa anterior já chegou
 */
export function botaoDoEnvio(estado, carregada) {
  const { ocupado, parando, enviando } = estado;
  if (ocupado) return { texto: parando ? 'Parando…' : 'Parar', desabilitado: parando, principal: false };
  return { texto: enviando ? 'Enviando…' : 'Enviar', desabilitado: !carregada || !podeEnviar(estado), principal: true };
}

const TROCA_DO_BOTAO_MS = 600;

/**
 * Logo depois de o botão mudar, o clique era para o que ele dizia antes: o segundo de um clique duplo em
 * "Enviar", ou um "Parar" que chegou junto com o fim.
 * @param {Estado} estado
 * @param {number} msDesdeATroca
 * @returns {'parar' | 'enviar' | 'nada'}
 */
export function aoClicarNoBotao({ ocupado, parando }, msDesdeATroca) {
  if (parando || msDesdeATroca < TROCA_DO_BOTAO_MS) return 'nada';
  return ocupado ? 'parar' : 'enviar';
}

const SILENCIO_MAXIMO_MS = 45_000; // o servidor manda um sinal a cada 20 s

/** Uma conexão pode morrer sem aviso, e o navegador continua achando que ela está aberta. */
export function conexaoMorreu(msEmSilencio) {
  return msEmSilencio > SILENCIO_MAXIMO_MS;
}

/**
 * @param {Estado} estado
 * @param {any} evento
 * @returns {Estado}
 */
export function reduzir(estado, evento) {
  if (evento.n !== undefined) {
    if (evento.n <= estado.ultimo) return estado;
    estado = { ...estado, ultimo: evento.n };
  }
  if (!Object.hasOwn(MUDANCAS, evento.tipo)) return estado;
  return { ...estado, ...MUDANCAS[evento.tipo](estado, evento) };
}

const ESPERE = 'Espere este pedido terminar ou toque em Parar.';

/** Cada uma devolve só o que muda. */
const MUDANCAS = {
  // Do servidor
  pedido: (estado, { texto, quando }) => ({
    ...confirmarEnvio(estado, texto),
    mensagens: [...estado.mensagens, { de: 'cliente', texto }],
    ocupado: true, parando: false, mudou: undefined, inicio: Date.parse(quando),
    parcial: '', atividade: undefined,
  }),
  resposta: ({ mensagens }, { texto }) => ({ mensagens: [...mensagens, { de: 'agente', texto }], parcial: '' }),
  publicada: () => ({ mudou: 'publicada' }),
  desfeita: ({ mudou }) => ({ mudou: mudou ?? 'desfeita' }),
  fim: ({ mensagens, mudou, gastoDaSalaUsd }, evento) => {
    const nota = notaDoFim(evento, mudou);
    return {
      mensagens: nota ? [...mensagens, nota] : mensagens,
      ocupado: false, parando: false, mudou: undefined, inicio: undefined, parcial: '', atividade: undefined,
      aviso: '', origemDoAviso: undefined,
      gastoDaSalaUsd: evento.custoDaSalaUsd ?? gastoDaSalaUsd, // só o administrador o recebe
    };
  },
  parcial: ({ ocupado }, { texto }) => (ocupado ? { parcial: texto } : {}), // já vem acumulado
  atividade: ({ ocupado }, { atividade }) => (ocupado ? { atividade } : {}),

  // Da tela
  digitar: ({ origemDoAviso }, { texto }) => ({
    campo: texto, ...(origemDoAviso === 'troca' && { aviso: '', origemDoAviso: undefined }),
  }),
  exemplo: (estado, { texto }) => (mostrarExemplos(estado) ? { campo: texto } : {}),
  enviar: ({ campo }, { id }) => ({
    campo: '', enviando: { id, texto: campo.trim() }, devolvido: '', aviso: '', origemDoAviso: undefined,
  }),
  aceito: ({ enviando }, { id }) => {
    if (enviando?.id !== id) return {};
    return { enviando: enviando.houveOutro ? undefined : { ...enviando, aceito: true } };
  },
  recusado: ({ enviando, campo }, { id, erro, status }) => {
    if (enviando?.id !== id) return {}; // o evento `pedido` já tinha confirmado o envio
    const recusaCerta = status >= 400 && status < 500;
    return {
      enviando: undefined, campo: devolver(enviando, campo),
      devolvido: recusaCerta ? '' : enviando.texto, aviso: erro, origemDoAviso: status === 409 ? 'conflito' : undefined,
    };
  },
  esperar: ({ ocupado, campo }) => (ocupado && campo.trim() ? { aviso: ESPERE, origemDoAviso: undefined } : {}),
  parar: () => ({ parando: true, aviso: '', origemDoAviso: undefined }),
  pararFalhou: ({ parando }, { erro }) => (parando ? { parando: false, aviso: erro } : {}),
  trocarDeSala: (estado) => ({ ...estadoInicial(), ...oQueFicaNaTroca(estado) }),
};

const SEPARACAO = '\n\n';
const GUARDADO = 'O que você escreveu está guardado.';

const devolver = (enviando, campo) => (campo ? enviando.texto + SEPARACAO + campo : enviando.texto);

/** O que a pessoa escreveu é dela, e não da sala; o aviso só fica se explicar por que o pedido não foi. */
function oQueFicaNaTroca({ campo, enviando, devolvido, aviso, origemDoAviso, ocupado }) {
  if (enviando) {
    return {
      campo: devolver(enviando, campo), devolvido: enviando.texto,
      aviso: `A sala mudou antes de confirmar o pedido. ${GUARDADO}`, origemDoAviso: 'troca',
    };
  }
  if (origemDoAviso === 'troca') return { campo, devolvido, aviso, origemDoAviso };
  // Com o agente ocupado, o 409 era por isso.
  if (origemDoAviso === 'conflito' && !ocupado) return { campo, aviso: `${aviso} ${GUARDADO}`, origemDoAviso: 'troca' };
  return { campo };
}

/** O texto do evento pode diferir do enviado, porque o serviço oculta segredos: aí vale o aceite. */
function confirmarEnvio({ enviando, devolvido, campo }, texto) {
  if (enviando) {
    const eEste = enviando.aceito || enviando.texto === texto.trim();
    return { enviando: eEste ? undefined : { ...enviando, houveOutro: true } };
  }
  if (!devolvido || devolvido !== texto.trim()) return {};
  // O agente tinha recebido: o que foi devolvido sai do campo, se a pessoa não mexeu nele.
  if (campo.trim() === devolvido) campo = '';
  else if (campo.startsWith(devolvido + SEPARACAO)) campo = campo.slice((devolvido + SEPARACAO).length);
  return { devolvido: '', campo, aviso: '', origemDoAviso: undefined };
}

/** Um pedido que não terminou pode já ter mudado a aplicação, e a pessoa precisa saber. */
function notaDoFim({ situacao, aviso }, mudou) {
  const mudanca = mudou === 'publicada' ? 'mudança já foi para a tela' : 'mudança já foi desfeita';
  if (situacao === 'interrompido') {
    const volta = aviso ? ` ${aviso}` : ''; // como ficou a mudança que ainda não estava pronta
    if (!mudou) return { de: 'aviso', texto: `Você interrompeu este pedido.${volta}` };
    const saida = mudou === 'publicada' ? ' Se não a quiser, peça para desfazer.' : '';
    return { de: 'aviso', texto: `Você interrompeu este pedido, mas uma ${mudanca}.${saida}${volta}` };
  }
  if (mudou && situacao === 'falhou') {
    const texto = `Uma ${mudanca}, mas não consegui terminar o pedido. Confira a aplicação antes de pedir de novo.`;
    return { de: 'erro', texto };
  }
  if (mudou && situacao === 'teto') return { de: 'erro', texto: [`Uma ${mudanca}.`, aviso].filter(Boolean).join(' ') };
  return aviso && { de: situacao === 'concluido' ? 'aviso' : 'erro', texto: aviso };
}
