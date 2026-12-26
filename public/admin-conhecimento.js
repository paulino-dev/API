import { ITEM, juntos, mudancas } from './admin-estado.js';
import { escrever } from './escrever.js';
import { dataEHora } from './inicio-estado.js';

// A aba Conhecimento: o que ela mostra, os filtros e as ações. Os textos são de um agente, dentro de uma sala: só entram
// na página como texto.

const TIPOS = { 'como-rodar': 'Como rodar', problema: 'Problema e solução', dica: 'Dica' };
const NOS_OUTROS = {
  nada: 'Só este projeto usa', atual: 'Em uso em outros projetos', anterior: 'Em uso em outros projetos, numa versão anterior',
  retida: 'Não vai aos outros projetos',
};
/** O que faz a retida voltar aos outros projetos. */
const SAIDAS = {
  apagar: 'O assunto cita este projeto e não pode ser mudado. Apague-a: o agente pode anotar de novo com outro assunto.',
  corrigir: 'Ela cita este projeto. Corrija-a, e ela volta aos outros.',
  liberar: 'A versão liberada cita este projeto; a versão atual, não. Leia-a e toque em "Usar em outros projetos".',
  'corrigir-e-liberar': 'Tanto a versão liberada como a atual citam este projeto. Corrija-a e depois toque em "Usar em outros projetos".',
};
const POR_VEZ = 50; // o mesmo da plataforma
const CORRIGIDA = 'Corrigida pelo administrador';

const nomesDas = (tecnologias) => tecnologias.map(({ nome, versao }) => (versao ? `${nome} ${versao}` : nome)).join(', ');
const passos = ({ funcionou, naoFuncionou }) => `O que funcionou:\n${funcionou}${naoFuncionou ? `\n\nO que não funcionou:\n${naoFuncionou}` : ''}`;
const origem = ({ salaId, preparoId, branch, commit }) => juntos([salaId ? `sala ${salaId}` : `preparo ${preparoId}`, `branch ${branch}`, commit.slice(0, 7)]);
const linhasDa = (anotacao) => [`${anotacao.projetoNome} · ${origem(anotacao)}`, `Escrita pelo agente em ${dataEHora(anotacao.atualizadaEm)}`];
const acoesDa = ({ proposta }) => [...(proposta ? ['aceitarProposta', 'descartarProposta'] : []), 'corrigirAnotacao', 'apagarAnotacao'];

export function montarProduto(anotacoes) {
  return anotacoes.map((anotacao) => {
    const { id, projetoNome, assunto, texto, corrigida, proposta } = anotacao;
    return {
      ...ITEM, id, projetoNome, estado: 'produto', titulo: assunto, situacao: corrigida ? CORRIGIDA : 'Do agente',
      textos: [texto, proposta && `O agente propõe outro texto (${origem(proposta)}).\n${proposta.texto}`].filter(Boolean),
      linhas: linhasDa(anotacao), acoes: acoesDa(anotacao),
    };
  });
}

export function montarTecnico(anotacoes) {
  return anotacoes.map((anotacao) => {
    const { id, projetoNome, assunto, tipo, tecnologias, corrigida, proposta, nosOutros, liberada, saida } = anotacao;
    const podeLiberar = ['nada', 'anterior'].includes(nosOutros) || saida === 'liberar';
    const daAnotacao = acoesDa(anotacao).filter((acao) => saida !== 'apagar' || acao === 'apagarAnotacao'); // o filtro recusaria as outras
    return {
      ...ITEM, id, projetoNome, estado: { nada: 'inativo', retida: 'falhou' }[nosOutros] ?? 'ativo', titulo: assunto,
      situacao: juntos([NOS_OUTROS[nosOutros], corrigida && CORRIGIDA]),
      textos: [
        passos(anotacao),
        liberada && `${nosOutros === 'retida' ? 'A versão liberada, que ninguém recebe' : 'Os outros projetos ainda recebem a versão anterior'} (${nomesDas(liberada.tecnologias)}).\n${passos(liberada)}`,
        proposta && `O agente propõe outro texto (${origem(proposta)}), para ${nomesDas(proposta.tecnologias)}.\n${passos(proposta)}`,
      ].filter(Boolean),
      linhas: [`${TIPOS[tipo]} · ${nomesDas(tecnologias)}`, ...linhasDa(anotacao)],
      avisos: saida ? [SAIDAS[saida]] : [],
      acoes: [...(podeLiberar ? ['liberarAnotacao'] : []), ...daAnotacao],
    };
  });
}

/** Cada uma vira uma linha, com a versão depois de dois-pontos. */
const emLinha = ({ nome, versao }) => (versao ? `${nome}: ${versao}` : nome);

/** A linha que ninguém mudou volta como era: o nome e a versão também podem ter dois-pontos. */
function lerTecnologias(texto, antes) {
  const conhecidas = new Map(antes.map((tecnologia) => [emLinha(tecnologia), tecnologia]));
  return texto.split('\n').filter((linha) => linha.trim()).map((linha) => {
    if (conhecidas.has(linha.trim())) return conhecidas.get(linha.trim());
    const [, nome, versao] = /^(.*):([^:]*)$/.exec(linha) ?? [null, linha, ''];
    return { nome: nome.trim(), ...(versao.trim() && { versao: versao.trim() }) };
  });
}

/** `agir`, `confirmar`, `abrirFormulario` e `pedir` são os da página; `consultar` busca a lista de novo. */
export function criarConhecimento({ elementos, agir, confirmar, abrirFormulario, pedir, consultar }) {
  const filtros = { projeto: elementos['filtro-projeto'], tecnologia: elementos['filtro-tecnologia'] };
  const opcoesAtuais = {};
  let quantas = {}; // de cada lista, se a pessoa pediu mais
  for (const filtro of Object.values(filtros)) {
    filtro.addEventListener('change', () => {
      quantas = {};
      consultar();
    });
  }

  function caminho() {
    const escolhidos = [...Object.entries(filtros).filter(([, { value }]) => value).map(([nome, { value }]) => [nome, value]), ...Object.entries(quantas)];
    return `admin/conhecimento${escolhidos.length > 0 ? `?${new URLSearchParams(escolhidos)}` : ''}`;
  }

  function desenharLimites({ noLimite, maximo }) {
    for (const [lista, nomes] of [['conhecimento', noLimite.produto], ['tecnico', noLimite.tecnico]]) {
      const aviso = elementos[`limite-${lista}`];
      aviso.hidden = nomes.length === 0;
      escrever(aviso, nomes.length === 0 ? '' : `Já no máximo de ${maximo} anotações nesta lista: ${nomes.join(', ')}. As que existem continuam sendo atualizadas, mas nenhuma nova entra até você apagar alguma.`);
    }
  }

  function desenharFiltros({ projetos, tecnologias }) {
    preencher('projeto', 'Todos os projetos', projetos.map(({ id, nome }) => [id, nome]));
    preencher('tecnologia', 'Todas as tecnologias', tecnologias.map((nome) => [nome, nome]));
  }

  /** Só mexe nas opções que mudaram: a pessoa pode estar com a lista aberta. A escolhida continua, mesmo sem mais nenhuma anotação. */
  function preencher(nome, todos, opcoes) {
    const escolhida = filtros[nome].value || '';
    const falta = escolhida && !opcoes.some(([valor]) => valor === escolhida) ? [[escolhida, escolhida]] : [];
    const novas = [['', todos], ...falta, ...opcoes];
    if (opcoesAtuais[nome] === JSON.stringify(novas)) return;
    opcoesAtuais[nome] = JSON.stringify(novas);
    filtros[nome].replaceChildren(...novas.map(([value, textContent]) => Object.assign(document.createElement('option'), { value, textContent })));
    filtros[nome].value = escolhida;
  }

  const enderecoDa = ({ id }) => `admin/conhecimento/${id}`;

  function corrigir(anotacao) {
    const { assunto, revisao, tipo } = anotacao;
    const campos = tipo ? ['tecnologias', 'funcionou', 'naoFuncionou'] : ['texto'];
    elementos['anotacao-area-do-produto'].hidden = Boolean(tipo);
    elementos['anotacao-area-tecnica'].hidden = !tipo;
    const vaiAosOutros = anotacao.nosOutros === 'atual' || anotacao.saida === 'corrigir';
    escrever(elementos['anotacao-dica'], vaiAosOutros ? 'A correção vale também para os outros projetos.' : '');
    const antes = tipo ? {
      tecnologias: anotacao.tecnologias.map(emLinha).join('\n'), funcionou: anotacao.funcionou, naoFuncionou: anotacao.naoFuncionou ?? '',
    } : { texto: anotacao.texto };
    abrirFormulario('anotacao', {
      titulo: `Corrigir: ${assunto}`, valores: antes, campos, feito: `Anotação corrigida: ${assunto}.`,
      async enviar(valores) {
        const novos = mudancas(antes, valores);
        if (Object.keys(novos).length === 0) return;
        if (novos.tecnologias !== undefined) novos.tecnologias = lerTecnologias(novos.tecnologias, anotacao.tecnologias);
        await pedir('PATCH', enderecoDa(anotacao), { ...novos, revisao });
      },
    });
  }

  function apagar(anotacao) {
    const { id, assunto, nosOutros = 'nada' } = anotacao;
    confirmar({
      titulo: `Apagar "${assunto}"?`, botao: 'Apagar',
      texto: `O agente deixa de receber esta anotação${['atual', 'anterior'].includes(nosOutros) ? ', também nos outros projetos' : ''}. Não é possível desfazer.`,
    }, () => agir(id, `Apagando: ${assunto}…`, () => `Anotação apagada: ${assunto}.`, () => pedir('DELETE', enderecoDa(anotacao))));
  }

  function liberar(anotacao) {
    const { id, assunto, revisao } = anotacao;
    return agir(id, `Liberando: ${assunto}…`, () => `Em uso em outros projetos: ${assunto}.`, () => (
      pedir('POST', `${enderecoDa(anotacao)}/liberar`, { revisao })
    ));
  }

  function responder(anotacao, aceitar) {
    const { id, assunto, revisao } = anotacao;
    return agir(id, `Respondendo à proposta: ${assunto}…`, () => `Proposta ${aceitar ? 'aceita' : 'descartada'}: ${assunto}.`, () => (
      pedir('POST', `${enderecoDa(anotacao)}/proposta`, { aceitar, revisao })
    ));
  }

  function aceitar(anotacao) {
    confirmar({
      titulo: 'Aceitar a proposta do agente?', texto: `Ela toma o lugar do texto corrigido de "${anotacao.assunto}".`, botao: 'Aceitar',
    }, () => responder(anotacao, true));
  }

  return {
    caminho,
    /** `lista`: `produtos` ou `tecnicas`. A partir daí, cada consulta traz também a parte seguinte. */
    pedirMais: (lista) => {
      quantas = { ...quantas, [lista]: (quantas[lista] ?? POR_VEZ) + POR_VEZ };
    },
    desenharFiltros,
    desenharLimites,
    /** O que dizer de cada lista vazia. */
    seVazia: () => {
      const texto = (filtrada) => (filtrada ? 'Nenhuma anotação com este filtro.' : 'Nenhuma anotação ainda.');
      return { produto: texto(filtros.projeto.value), tecnico: texto(filtros.projeto.value || filtros.tecnologia.value) };
    },
    acoes: {
      liberarAnotacao: { rotulo: 'Usar em outros projetos', agir: liberar },
      aceitarProposta: { rotulo: 'Aceitar proposta', agir: aceitar },
      descartarProposta: { rotulo: 'Descartar proposta', agir: (anotacao) => responder(anotacao, false) },
      corrigirAnotacao: { rotulo: 'Corrigir', agir: corrigir },
      apagarAnotacao: { rotulo: 'Apagar', agir: apagar },
    },
  };
}
