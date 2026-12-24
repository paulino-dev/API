/** Só o erro que o servidor respondeu tem `status`; os demais são falha de rede ou prazo esgotado. */
export function avisoDaConsulta(erro) {
  return erro.status ? erro.message : 'Sem conexão com a plataforma. Tentando de novo…';
}

/** `sala` é undefined enquanto nenhuma consulta deu certo, e null quando não há sala. */
export function nomeDaTela(sala, aviso) {
  if (sala === undefined) return aviso ? 'indisponivel' : 'consultando';
  return sala === null ? 'semSala' : sala.estado;
}
