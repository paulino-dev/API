export const INICIO = '/_plataforma/';
export const INICIO_SEM_COPIA = `${INICIO}?sem-copia`; // o de quem acabou de encerrar uma sala cujas alterações não puderam ser guardadas

/** A sala que a tela mostra é a do endereço. `undefined` se ele não trouxer o id de nenhuma. */
export function idDaSala(consulta) {
  const id = new URLSearchParams(consulta).get('sala') ?? '';
  return /^[0-9a-f]{8}$/.test(id) ? id : undefined;
}

export function enderecoDaSala(id) {
  return `${INICIO}sala.html?sala=${id}`;
}

/** Só o erro que a plataforma respondeu tem `status`; os demais são falha de rede ou prazo esgotado. */
export function avisoDaConsulta(erro) {
  return erro.status ? erro.message : 'Sem conexão com a plataforma. Tentando de novo…';
}

/**
 * `sala` é undefined enquanto nenhuma consulta deu certo, e null quando ela não está disponível. `trocada`: a sessão entrou em
 * outra, e a desta aba deixou de ser a ativa.
 */
export function nomeDaTela(sala, aviso, trocada = false) {
  if (sala && trocada) return 'outraSala';
  if (sala === undefined) return aviso ? 'indisponivel' : 'consultando';
  return sala === null ? 'semSala' : sala.estado;
}

/** Nem todo projeto passa por todas: a marca diz se a sala tem o que a etapa prepara. */
const OPCIONAIS = { dados: 'comDadosFicticios', agente: 'comAgente' };

export function etapaAparece(sala, etapa) {
  const marca = OPCIONAIS[etapa];
  return !marca || Boolean(sala[marca]) || sala.etapa === etapa || sala.temposMs[etapa] !== undefined;
}
