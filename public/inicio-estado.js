import { avisoDePendencias } from './pontos-estado.js';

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
const NENHUM_PRONTO = 'Nenhum dos seus projetos está pronto para abrir sala ainda. Assim que um ficar, ele aparece aqui. Se demorar, fale com a equipe.';
const SEM_SALA = 'Você não tem nenhuma sala aberta.';
const SEM_VAGA = 'Todas as vagas estão ocupadas agora. Assim que uma ficar livre, você poderá abrir uma sala aqui.';

/** A partir da resposta de `api/salas`. O administrador recebe também as salas dos outros, que não são daqui. */
export function montarInicio({ salas, projetos, semVaga }) {
  const daPessoa = salas.filter(({ minha }) => minha);
  const minhas = daPessoa.map((sala) => ({
    id: sala.id, projetoId: sala.projetoId, projeto: sala.projetoNome, estado: sala.estado, usadaEm: sala.usadaEm,
    ...SITUACOES[sala.estado],
    abertura: aberturaParaDistinguir(sala, daPessoa),
    pendencias: avisoDePendencias({ pontos: sala.pontosPendentes, mudancas: sala.mudancasForaDaLista }), paraEquipe: paraEquipe(sala), motivo: sala.motivoDaFalha ?? '',
  }));
  const prontos = projetos.filter(({ semPreparo }) => !semPreparo);
  const semProjeto = projetos.length === 0 ? SEM_PROJETO : prontos.length === 0 ? NENHUM_PRONTO : '';
  return {
    salas: minhas,
    projetos: prontos,
    mensagem: minhas.length > 0 ? '' : semProjeto || SEM_SALA,
    vagas: semVaga && !semProjeto ? SEM_VAGA : '',
  };
}

/** Só com mais de uma do mesmo projeto: o nome dele não diz qual é qual. */
function aberturaParaDistinguir(sala, salas) {
  const { projetoId, criadaEm } = sala;
  const outras = salas.filter((outra) => outra !== sala && outra.projetoId === projetoId);
  if (outras.length === 0) return '';
  if (Number.isNaN(Date.parse(criadaEm))) return 'sem data de abertura';
  const texto = dataEHora(criadaEm);
  const repetida = outras.some((outra) => dataEHora(outra.criadaEm) === texto);
  return `aberta em ${repetida ? dataEHora(criadaEm, true) : texto}`;
}

export function dataEHora(iso, comSegundos = false) {
  const data = new Date(iso);
  const juntar = (separador, ...numeros) => numeros.map((numero) => String(numero).padStart(2, '0')).join(separador);
  const hora = juntar(':', data.getHours(), data.getMinutes(), ...(comSegundos ? [data.getSeconds()] : []));
  return `${juntar('/', data.getDate(), data.getMonth() + 1, data.getFullYear())} às ${hora}`;
}

/** Como o leitor de tela diz de que sala se trata. */
export function nomeLido({ projeto, abertura }) {
  return abertura ? `${projeto}, ${abertura}` : projeto;
}

export function emDolares(valor) {
  return `US$ ${valor.toFixed(2).replace('.', ',')}`;
}

/** Vazio para o cliente: a plataforma nem lhe manda estes dados. */
function paraEquipe({ gastoUsd, tetoUsd, branch, commit }) {
  if (gastoUsd === undefined) return '';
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
    .map((sala) => `${nomeLido(sala)}: ${sala.situacao}`)
    .join(' ');
}
