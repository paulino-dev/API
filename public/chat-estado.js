// O estado da conversa, sem tocar na página. Recebe os eventos do servidor e os da própria tela.

export const ROTULOS = {
  pensando: 'Pensando…',
  alterando: 'Preparando a mudança…',
  publicando: 'Colocando na tela…',
  conferindo: 'Conferindo…',
  desfazendo: 'Desfazendo…',
};

/**
 * @typedef {object} Estado
 * @property {{ de: 'cliente' | 'agente' | 'aviso' | 'erro', texto: string }[]} mensagens só cresce
 * @property {string} campo o que está escrito no campo do pedido
 * @property {{ id: number, texto: string, aceito?: boolean, houveOutro?: boolean }} [enviando] ainda sem o evento `pedido`
 * @property {string} devolvido voltou ao campo sem que se saiba se o agente recebeu
 * @property {string} aviso aparece perto do campo
 * @property {boolean} ocupado
 * @property {boolean} parando
 * @property {number} [inicio] do pedido em andamento, em ms
 * @property {string} parcial
 * @property {string} [atividade]
 * @property {number} [publicadaEm] última mudança do pedido em andamento, em ms
 * @property {{ n: number, quando: number }} [mudanca] a do último pedido terminado; `quando` é a hora em que ela foi publicada
 * @property {number} gastoDaSalaUsd
 * @property {number} ultimo `n` do último evento guardado
 */

/** @returns {Estado} */
export function estadoInicial() {
  return {
    mensagens: [], campo: '', enviando: undefined, devolvido: '', aviso: '',
    ocupado: false, parando: false, inicio: undefined, parcial: '', atividade: undefined,
    publicadaEm: undefined, mudanca: undefined, gastoDaSalaUsd: 0, ultimo: 0,
  };
}

/** @param {Estado} estado */
export function podeEnviar({ ocupado, enviando, campo }) {
  return !ocupado && !enviando && campo.trim() !== '';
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

/** Cada uma devolve só o que muda. */
const MUDANCAS = {
  // Do servidor
  pedido: (estado, { texto, quando }) => ({
    ...confirmarEnvio(estado, texto),
    mensagens: [...estado.mensagens, { de: 'cliente', texto }],
    ocupado: true, parando: false, inicio: Date.parse(quando),
    parcial: '', atividade: undefined, publicadaEm: undefined,
  }),
  resposta: ({ mensagens }, { texto }) => ({ mensagens: [...mensagens, { de: 'agente', texto }], parcial: '' }),
  publicada: (_estado, { quando }) => ({ publicadaEm: Date.parse(quando) }),
  desfeita: (_estado, { quando }) => ({ publicadaEm: Date.parse(quando) }),
  fim: ({ mensagens, publicadaEm }, evento) => {
    const nota = notaDoFim(evento);
    return {
      mensagens: nota ? [...mensagens, nota] : mensagens,
      ocupado: false, parando: false, inicio: undefined, parcial: '', atividade: undefined, aviso: '',
      publicadaEm: undefined, mudanca: publicadaEm && { n: evento.n, quando: publicadaEm },
      gastoDaSalaUsd: evento.custoDaSalaUsd,
    };
  },
  parcial: ({ ocupado }, { texto }) => (ocupado ? { parcial: texto } : {}), // já vem acumulado
  atividade: ({ ocupado }, { atividade }) => (ocupado ? { atividade } : {}),

  // Da tela
  digitar: (_estado, { texto }) => ({ campo: texto }),
  enviar: ({ campo }, { id }) => ({ campo: '', enviando: { id, texto: campo.trim() }, devolvido: '', aviso: '' }),
  aceito: ({ enviando }, { id }) => {
    if (enviando?.id !== id) return {};
    return { enviando: enviando.houveOutro ? undefined : { ...enviando, aceito: true } };
  },
  recusado: ({ enviando, campo }, { id, erro, status }) => {
    if (enviando?.id !== id) return {}; // o evento `pedido` já tinha confirmado o envio
    const recusaCerta = status >= 400 && status < 500;
    return {
      enviando: undefined, campo: campo ? enviando.texto + SEPARACAO + campo : enviando.texto,
      devolvido: recusaCerta ? '' : enviando.texto, aviso: erro,
    };
  },
  parar: () => ({ parando: true, aviso: '' }),
  pararFalhou: ({ parando }, { erro }) => (parando ? { parando: false, aviso: erro } : {}),
};

const SEPARACAO = '\n\n';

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
  return { devolvido: '', campo, aviso: '' };
}

function notaDoFim({ situacao, aviso }) {
  if (situacao === 'interrompido') return { de: 'aviso', texto: 'Você interrompeu este pedido.' };
  return aviso && { de: situacao === 'concluido' ? 'aviso' : 'erro', texto: aviso };
}
