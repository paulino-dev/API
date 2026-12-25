/** Só o erro que o servidor respondeu tem `status`; os demais são falha de rede ou prazo esgotado. */
export function avisoDaConsulta(erro) {
  return erro.status ? erro.message : 'Sem conexão com a plataforma. Tentando de novo…';
}

/**
 * `sala` é undefined enquanto nenhuma consulta deu certo, e null quando não há sala. `trocada`: a sessão entrou em
 * outra, e a desta aba deixou de ser a ativa.
 */
export function nomeDaTela(sala, aviso, trocada = false) {
  if (sala && trocada) return 'outraSala';
  if (sala === undefined) return aviso ? 'indisponivel' : 'consultando';
  return sala === null ? 'semSala' : sala.estado;
}

/** O que oferecer a quem não está em nenhuma sala. As salas vêm da usada por último à mais antiga. */
export function convidar({ salas, projetos }) {
  const minhas = salas.filter(({ minha, estado }) => minha && estado !== 'falhou');
  // A desligada só serve para ser encerrada, mas ocupa uma vaga: sem outra, é a ela que a pessoa volta.
  const aberta = minhas.find(({ estado }) => estado !== 'desligada') ?? minhas[0];
  if (aberta) return { botao: 'Entrar na sala', salaId: aberta.id };
  if (projetos.length > 0) return { botao: 'Abrir sala', projetoId: projetos[0].id };
  return { estado: 'Você ainda não tem projeto. Fale com a equipe.' };
}

/** Nem todo projeto passa por todas: a marca diz se a sala tem o que a etapa prepara. */
const OPCIONAIS = { dados: 'comDadosFicticios', agente: 'comAgente' };

export function etapaAparece(sala, etapa) {
  const marca = OPCIONAIS[etapa];
  return !marca || Boolean(sala[marca]) || sala.etapa === etapa || sala.temposMs[etapa] !== undefined;
}
