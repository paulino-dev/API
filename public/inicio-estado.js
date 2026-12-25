// O que a página de início mostra, sem tocar na página.

/** `acoes`: a primeira é a principal. */
const SITUACOES = {
  criando: { situacao: 'Abrindo a sala…', acoes: ['entrar'] },
  pronta: { situacao: 'Pronta para usar.', acoes: ['entrar'] },
  pausada: { situacao: 'Pausada por falta de uso.', acoes: ['continuar'] },
  desligada: { situacao: 'Não pode mais ser retomada. Encerre-a para abrir outra.', acoes: ['encerrar'] },
  // Ela ocupa uma vaga: quem não quer tentar de novo precisa poder encerrá-la.
  falhou: { situacao: 'Não foi possível abrir a sala. Tente de novo ou fale com a equipe.', acoes: ['tentar', 'encerrar'] },
};

const SEM_PROJETO = 'Você ainda não tem acesso a nenhum projeto. Fale com a equipe.';
const SEM_SALA = 'Você não tem nenhuma sala aberta.';
const SEM_VAGA = 'Todas as vagas estão ocupadas agora. Assim que uma ficar livre, você poderá abrir uma sala aqui.';

/** A partir da resposta de `api/salas`. O administrador recebe também as salas dos outros, que não são daqui. */
export function montarInicio({ salas, projetos, semVaga }) {
  const minhas = salas.filter(({ minha }) => minha).map((sala) => ({
    id: sala.id, projetoId: sala.projetoId, projeto: sala.projetoNome, estado: sala.estado, usadaEm: sala.usadaEm,
    ...SITUACOES[sala.estado],
    paraEquipe: paraEquipe(sala), motivo: sala.motivoDaFalha ?? '',
  }));
  const semProjeto = projetos.length === 0;
  return {
    salas: minhas,
    projetos,
    mensagem: minhas.length > 0 ? '' : semProjeto ? SEM_PROJETO : SEM_SALA,
    vagas: semVaga && !semProjeto ? SEM_VAGA : '',
  };
}

/** Vazio para o cliente: a plataforma nem lhe manda estes dados. */
function paraEquipe({ gastoUsd, tetoUsd, branch, commit }) {
  if (gastoUsd === undefined) return '';
  const emDolares = (valor) => `US$ ${valor.toFixed(2).replace('.', ',')}`;
  return [`${emDolares(gastoUsd)} de ${emDolares(tetoUsd)}`, branch && `branch ${branch}`, commit?.slice(0, 7)].filter(Boolean).join(' · ');
}

const UNIDADES = [[86_400_000, 'dia'], [3_600_000, 'hora'], [60_000, 'minuto']];

/** A sala parada é encerrada em alguns dias: não é preciso mais do que isso. */
export function ultimoUso(usadaEm, agora) {
  const ms = agora - Date.parse(usadaEm);
  if (Number.isNaN(ms)) return '';
  for (const [tamanho, nome] of UNIDADES) {
    const quantos = Math.floor(ms / tamanho);
    if (quantos >= 1) return `há ${quantos} ${nome}${quantos > 1 ? 's' : ''}`;
  }
  return 'agora há pouco';
}

/** O que dizer a quem usa leitor de tela quando a lista muda sozinha. */
export function novidades(antes, depois) {
  const estados = new Map(antes?.map(({ id, estado }) => [id, estado]));
  return depois
    .filter(({ id, estado }) => estados.has(id) && estados.get(id) !== estado)
    .map(({ projeto, situacao }) => `${projeto}: ${situacao}`)
    .join(' ');
}
