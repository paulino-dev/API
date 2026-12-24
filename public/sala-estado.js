/** Só o erro que o servidor respondeu tem `status`; os demais são falha de rede ou prazo esgotado. */
export function avisoDaConsulta(erro) {
  return erro.status ? erro.message : 'Sem conexão com a plataforma. Tentando de novo…';
}

/** `sala` é undefined enquanto nenhuma consulta deu certo, e null quando não há sala. */
export function nomeDaTela(sala, aviso) {
  if (sala === undefined) return aviso ? 'indisponivel' : 'consultando';
  return sala === null ? 'semSala' : sala.estado;
}

/** Nem todo projeto passa por todas: a marca diz se a sala tem o que a etapa prepara. */
const OPCIONAIS = { dados: 'comDadosFicticios', agente: 'comAgente' };

export function etapaAparece(sala, etapa) {
  const marca = OPCIONAIS[etapa];
  return !marca || Boolean(sala[marca]) || sala.etapa === etapa || sala.temposMs[etapa] !== undefined;
}
