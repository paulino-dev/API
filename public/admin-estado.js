import { montarPreparo, preparando } from './admin-preparo.js';
import { dataEHora, emDolares, ultimoUso } from './inicio-estado.js';
import { avisoDePendencias, contarPontos } from './pontos-estado.js';

// O que a administração mostra, sem tocar na página. Cada lista vira itens com a mesma forma:
// { id, estado, titulo, situacao, textos, linhas, avisos, comando, motivo, acoes }, em que `acoes` são nomes que a tela conhece. Os projetos têm também
// `preparo`, de `admin-preparo.js`.

export const ABAS = { projetos: 'Projetos', pessoas: 'Pessoas', salas: 'Salas', conhecimento: 'Conhecimento' };
const NOMES = Object.keys(ABAS);

export function abaDoEndereco(consulta) {
  const aba = new URLSearchParams(consulta).get('aba');
  return NOMES.includes(aba) ? aba : NOMES[0];
}

/** Na consulta, e não depois do `#`: assim a volta do login também leva à aba certa. */
export function enderecoDaAba(aba) {
  return `/_plataforma/admin.html?aba=${aba}`;
}

/** `undefined` se a tecla não muda de aba. */
export function abaPelaTecla(atual, tecla) {
  const passo = { ArrowRight: 1, ArrowLeft: -1 }[tecla];
  if (passo) return NOMES[(NOMES.indexOf(atual) + passo + NOMES.length) % NOMES.length];
  return { Home: NOMES[0], End: NOMES.at(-1) }[tecla];
}

export const ITEM = { textos: [], linhas: [], avisos: [], comando: '', motivo: '' };
export const juntos = (partes) => partes.filter(Boolean).join(' · ');

/** `cancelados`: os preparos cancelados por esta página. */
export function montarProjetos({ projetos, opcoes }, cancelados) {
  return projetos.map((projeto) => {
    const { id, nome, repositorio, branch, modelo, tetoPorSalaUsd, ativo, chaves, gastoUsd, permissaoDoGithub, permissaoDeIssues, repositorioPublico } = projeto;
    const semImagem = ativo && projeto.imagemBase === 'ausente';
    const podeConstruir = semImagem && !preparando(projeto) && Boolean(projeto.receita || projeto.receitaEmUso);
    const preparo = montarPreparo(projeto, opcoes?.preparo, cancelados);
    return {
      ...ITEM, id,
      estado: ativo && !semImagem ? 'ativo' : 'inativo',
      titulo: nome,
      situacao: semImagem ? 'Ainda não está pronto: ninguém abre sala nele' : ativo ? 'Ativo' : 'Desativado: ninguém abre sala nova',
      preparo,
      linhas: [
        `Gasto de todas as salas: ${emDolares(gastoUsd)} · teto de ${emDolares(tetoPorSalaUsd)} por sala nova`,
        gastoDosPreparos(projeto),
        juntos([repositorio, `branch ${branch}`, modelo, `id ${id}`]),
        [['do GitHub', chaves.github], ['da Anthropic', chaves.anthropic]]
          .flatMap(([qual, final]) => (final ? [`Chave ${qual} ${cadastrada(final).toLowerCase()}`] : [])).join(' '),
        receitaEmUso(projeto),
        projeto.receitaEmUso?.comAjuste && 'Para rodar na sala, foi preciso um ajuste no código. Ele entra em toda sala nova, antes das mudanças do cliente.',
        ENVIO_AO_GITHUB[permissaoDoGithub],
        CRIACAO_DE_ISSUES[permissaoDeIssues],
      ].filter(Boolean),
      avisos: ativo ? [
        chavesQueFaltam(chaves), AVISOS_DO_GITHUB[permissaoDeIssues === 'recusada' ? 'recusada' : permissaoDoGithub], SEM_ISSUES[permissaoDeIssues], repositorioPublico && REPOSITORIO_PUBLICO,
        podeConstruir && SEM_IMAGEM, projeto.imagemBase === 'desconhecida' && IMAGEM_DESCONHECIDA,
      ].filter(Boolean) : [],
      comando: podeConstruir ? `npm run imagem-base -- ${id}` : '',
      acoes: [...preparo.acoes, ...(projeto.receitaEmUso?.comAjuste ? ['verAjuste'] : []), 'editarProjeto', ativo ? 'desativarProjeto' : 'reativarProjeto'],
    };
  });
}

const ENVIO_AO_GITHUB = {
  grava: 'Envia as alterações para o GitHub. Se o repositório roda automações a cada branch nova, elas rodam também com o código feito nas salas.',
  'so-le': 'A chave só lê: as alterações ficam na plataforma. Para enviá-las, dê a ela a permissão Contents: Read and write.',
};
const CRIACAO_DE_ISSUES = { cria: 'A chave pode criar issues.', desconhecida: 'Permissão para criar issues: Não confirmada.' };
const SEM_ISSUES = {
  'nao-cria': 'A chave não pode criar issues: os pontos enviados esperam na fila. Dê a ela a permissão Issues: Read and write. Depois, salve o projeto de novo.',
  desligadas: 'As issues estão desligadas no repositório: os pontos enviados esperam na fila. Ligue-as nas configurações dele, no GitHub. Depois, salve o projeto de novo.',
};
const REPOSITORIO_PUBLICO = 'Este repositório é público: a frase e o nome do cliente ficam visíveis a qualquer pessoa.';
const AVISOS_DO_GITHUB = {
  recusada: 'O GitHub recusou a chave: ela venceu, foi apagada ou não alcança este repositório.',
  desconhecida: 'Não foi possível conferir a chave do GitHub na última vez. Ela é conferida de novo ao salvar o projeto.',
};
const SEM_IMAGEM = 'A imagem base não está pronta, e sem ela ninguém abre sala. Prepare o projeto ou, para usar a receita que ele já tem, sem gastar, rode na pasta da plataforma:';
const IMAGEM_DESCONHECIDA = 'Não foi possível conferir a imagem base agora.';

function gastoDosPreparos({ gastoUsd, gastoDoPreparoUsd }) {
  return gastoDoPreparoUsd > 0 && `Gasto dos preparos: ${emDolares(gastoDoPreparoUsd)} · total do projeto: ${emDolares(gastoUsd + gastoDoPreparoUsd)}`;
}

/** Vazio se não há nenhuma, ou se a plataforma, por ser de antes, não diz. */
function receitaEmUso({ receita, receitaEmUso: emUso }) {
  if (emUso?.origem === 'arquivo') return `Receita em uso: o arquivo ${receita}.`;
  return emUso && `Receita em uso: a que o agente escreveu no preparo.${receita ? ` O arquivo ${receita} não vale mais.` : ''}`;
}

function chavesQueFaltam({ github, anthropic }) {
  const faltam = [!github && 'a chave do GitHub', !anthropic && 'a chave da Anthropic'].filter(Boolean);
  return faltam.length > 0 && `Falta cadastrar ${faltam.join(' e ')}.`;
}

/** `final` vem como "…ab12"; o da chave curta, que ele revelaria, só como "…". */
function cadastrada(final) {
  return final.length > 1 ? `Cadastrada, termina em ${final.slice(1)}.` : 'Cadastrada.';
}

export function dicaDaChave(final) {
  return final ? `${cadastrada(final)} Deixe vazio para manter.` : 'Não cadastrada.';
}

export function montarPessoas({ usuarios, projetos }) {
  const nomes = new Map(projetos.map(({ id, nome, ativo }) => [id, ativo ? nome : `${nome} (desativado)`]));
  return usuarios.map(({ id, nome, email, papel, ativo, projetos: dela, voce }) => {
    const cliente = papel === 'cliente';
    return {
      ...ITEM, id,
      estado: ativo ? 'ativo' : 'inativo',
      titulo: voce ? `${nome} (você)` : nome,
      situacao: `${cliente ? 'Cliente' : 'Administrador'}${ativo ? '' : ', desativado: não consegue entrar'}`,
      linhas: [email, cliente && dela.length > 0 && `Projetos: ${dela.map((projeto) => nomes.get(projeto) ?? projeto).join(', ')}`].filter(Boolean),
      avisos: cliente && ativo && dela.length === 0 ? ['Ainda não tem projeto: não consegue abrir sala.'] : [],
      acoes: [
        ...(cliente ? ['projetosDaPessoa'] : []), 'editarPessoa',
        ...(voce ? ['trocarMinhaSenha'] : ['definirSenha', ativo ? 'desativarPessoa' : 'reativarPessoa']),
      ],
    };
  });
}

const SITUACOES = {
  criando: 'Abrindo', pronta: 'Pronta', pausada: 'Pausada por falta de uso', desligada: 'Desligada: não pode mais ser retomada', falhou: 'Não abriu',
};
const NAO_GUARDOU = 'Venceu por falta de uso, mas as alterações do código não puderam ser guardadas. Por isso, ela não foi encerrada.';
const NO_TETO = 'Chegou ao teto: o agente não atende novos pedidos.';

/** A ordem não depende do uso: a lista se atualiza sozinha, e uma linha não pode trocar de lugar debaixo do mouse. */
export function montarSalas(salas, agora) {
  const abertura = ({ criadaEm }) => Date.parse(criadaEm) || 0;
  return [...salas].sort((a, b) => abertura(b) - abertura(a) || (a.id < b.id ? -1 : 1)).map((sala) => {
    const { id, estado, semDono, criadaEm, usadaEm, naoGuardou, motivoDaFalha, gastoUsd, tetoUsd } = sala;
    const uso = ultimoUso(usadaEm, agora);
    return {
      ...ITEM, id, estado,
      titulo: nomeDaSala(sala),
      situacao: SITUACOES[estado] ?? 'Situação desconhecida',
      linhas: [
        !semDono && gastoETeto(sala),
        juntos([uso && !semDono && `Último uso: ${uso}`, abertura(sala) && `aberta em ${dataEHora(criadaEm)}`]),
        versao(sala),
        naoEnviados(sala),
      ].filter(Boolean),
      avisos: [naoGuardou && NAO_GUARDOU, !semDono && gastoUsd >= tetoUsd && NO_TETO, atraso(sala), semIssue(sala)].filter(Boolean),
      motivo: [motivoDaFalha, naoGuardou].filter(Boolean).join('\n'),
      acoes: semDono ? ['encerrar'] : ['entrar', 'aumentarTeto', 'conversa', ...dosPontos(sala), ...daBranch(sala), 'encerrar'],
    };
  });
}

export function montarEncerradas(salas) {
  return salas.map((sala) => ({
    ...ITEM, id: sala.id, estado: 'encerrada', titulo: nomeDaSala(sala), situacao: `Encerrada em ${dataEHora(sala.encerradaEm)}`,
    linhas: [gastoETeto(sala), versao(sala), naoEnviados(sala)].filter(Boolean), acoes: ['conversa', ...dosPontos(sala), ...daBranch(sala)],
    avisos: [sala.semCopia && 'Não foi possível guardar uma cópia das alterações do código.', atraso(sala), semIssue(sala)].filter(Boolean),
  }));
}

export function nomeDaSala({ projetoNome, donoNome, minha, semDono }) {
  return semDono ? `${projetoNome}, sem dono` : `${projetoNome}, de ${donoNome}${minha ? ' (você)' : ''}`;
}

const dosPontos = ({ pontos }) => (pontos ? ['pontos'] : []);
const naoEnviados = ({ pontos }) => avisoDePendencias({ pontos: pontos?.pendentes });
const semIssue = ({ pontos }) => pontos?.atrasados > 0
  && `${contarPontos(pontos.atrasados)} ${pontos.atrasados === 1 ? 'enviado ainda não virou' : 'enviados ainda não viraram'} issue. O motivo está em "Pontos".`;
const daBranch = ({ branchNoGithub }) => (branchNoGithub ? ['verBranch'] : []);
const atraso = ({ branchNoGithub, atrasoDaBranch }) => atrasoDaBranch
  && `${branchNoGithub ? 'A branch no GitHub está atrasada' : 'As alterações ainda não estão no GitHub'}: ${atrasoDaBranch}`;
const gastoETeto = ({ gastoUsd, tetoUsd }) => `${emDolares(gastoUsd)} de ${emDolares(tetoUsd)}`;
const versao = ({ id, branch, commit }) => juntos([branch && `branch ${branch}`, commit?.slice(0, 7), `sala ${id}`]);

export function perguntaDoEncerramento(sala) {
  const { projetoNome, donoNome, minha, semDono, naoGuardou, pontosPendentes: pontos, mudancasForaDaLista: mudancas } = sala;
  const alteracoes = naoGuardou
    ? 'As alterações do código não puderam ser guardadas da última vez, e podem se perder.'
    : 'A plataforma tenta guardar as alterações do código antes.';
  return {
    titulo: `Encerrar a ${semDono ? 'sala sem dono' : minha ? 'sua sala' : `sala de ${donoNome}`}?`,
    texto: `É a sala ${sala.id}, do projeto ${projetoNome}. Ela sai do ar para quem a usa, e não é possível desfazer. ${[alteracoes, avisoDePendencias({ pontos, mudancas })].filter(Boolean).join(' ')}`,
  };
}

/** Põe a primeira parte, recém-consultada, à frente das que a pessoa já abriu. */
export function juntarEncerradas(naTela, { encerradas, haMais }) {
  const novas = new Set(encerradas.map(({ id }) => id));
  if (!naTela.encerradas.some(({ id }) => novas.has(id))) return { encerradas, haMais };
  const outras = naTela.encerradas.filter(({ id }) => !novas.has(id));
  return { encerradas: [...encerradas, ...outras], haMais: outras.length > 0 ? naTela.haMais : haMais };
}

/** Número, ou o próprio texto se não for um valor claro ("1.000" é mil ou um?): quem o recusa, com o motivo, é o servidor. */
export function lerDolares(texto) {
  const valor = texto.trim().replace(/^US\$\s*/i, '');
  if (/^\d+([.,]\d{1,2})?$/.test(valor)) return Number(valor.replace(',', '.'));
  if (/^\d{1,3}(\.\d{3})+,\d{1,2}$/.test(valor)) return Number(valor.replaceAll('.', '').replace(',', '.'));
  return texto;
}

/** Assim, um campo que ninguém tocou não é conferido de novo nem desfaz o que outra pessoa mudou. */
export function mudancas(antes, depois) {
  return Object.fromEntries(Object.entries(depois).filter(([campo, valor]) => valor !== antes[campo]));
}

export function vinculosAMudar(antes, depois) {
  return [
    ...depois.filter((id) => !antes.includes(id)).map((id) => ['PUT', id]),
    ...antes.filter((id) => !depois.includes(id)).map((id) => ['DELETE', id]),
  ];
}
