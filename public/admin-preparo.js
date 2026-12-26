import { escrever } from './escrever.js';
import { dataEHora, emDolares } from './inicio-estado.js';

// O preparo de cada projeto, na aba Projetos: o que a tela diz, as perguntas antes de gastar e as ações. A pergunta, o motivo,
// as tentativas, o aviso e o andamento podem ser textos de uma máquina que não é confiável: só entram na página como texto, e
// nenhum deles muda as ações oferecidas.

const EM_ANDAMENTO = ['na-fila', 'explorando', 'provando', 'estudando', 'aguardando'];
const FALHOU = ['nao-conseguiu', 'interrompido'];
const PROVAS = 3;
const ANTERIOR = 'Os clientes continuam usando a versão anterior.';
const ESTUDO_NAO_MUDA = 'O estudo não muda o que os clientes usam.';

export const preparando = (projeto) => EM_ANDAMENTO.includes(projeto.preparo?.estado);

/** Os de quem não tem o próprio teto. A plataforma de antes não os diz. */
export function limitesDoPreparo(opcoes) {
  return { tetoUsd: 10, horas: 2, ...opcoes?.preparo };
}

function duracao(ms) {
  const minutos = Math.floor(ms / 60_000);
  if (minutos < 1) return 'menos de 1 min';
  const [h, min] = [Math.floor(minutos / 60), minutos % 60];
  return [h > 0 && `${h} h`, min > 0 && `${min} min`].filter(Boolean).join(' ');
}

const trabalhou = ({ gastoUsd, trabalhadoMs }) => gastoUsd > 0 || trabalhadoMs > 0;
const ateAgora = ({ trabalhadoMs, limiteMs, gastoUsd, tetoUsd }) => (
  `Tempo de trabalho: ${duracao(trabalhadoMs)} de ${duracao(limiteMs)} · gasto: ${emDolares(gastoUsd)} de ${emDolares(tetoUsd)}`
);
const noFim = (preparo) => (trabalhou(preparo) ? `Levou ${duracao(preparo.trabalhadoMs)} e gastou ${emDolares(preparo.gastoUsd)}.` : 'Nada foi gasto.');
const agora = ({ andamento }) => andamento && `Agora: ${andamento.replace(/[.…\s]+$/, '')}.`;
const eEstudo = ({ tipo }) => tipo === 'estudo';

/** O que muda para quem usa as salas. Vazio se não há o que dizer, ou se não se sabe. */
function paraOsClientes({ ativo, imagemBase, preparo }) {
  if (eEstudo(preparo)) return ESTUDO_NAO_MUDA;
  return ativo && imagemBase === 'pronta' ? ANTERIOR : '';
}

const SITUACOES = {
  'na-fila': ({ preparo }) => {
    const { posicaoNaFila: posicao, tetoUsd, limiteMs } = preparo;
    const lugar = posicao === 1 ? ': é o próximo' : posicao ? `: ${posicao}º lugar` : '';
    const custo = trabalhou(preparo) ? 'Este continua sozinho quando chegar a vez.'
      : `Este começa sozinho quando chegar a vez, e pode gastar até ${emDolares(tetoUsd)} e trabalhar até ${duracao(limiteMs)}.`;
    return {
      situacao: `${eEstudo(preparo) ? 'Estudo na fila' : 'Na fila'}${lugar}`,
      textos: [`Um projeto é preparado por vez. ${custo}`, agora(preparo), trabalhou(preparo) && ateAgora(preparo)],
    };
  },
  explorando: ({ preparo }) => ({
    situacao: 'Preparando: o agente está montando a aplicação',
    textos: ['Ele descobre como instalar e ligar a aplicação, numa máquina de teste.', agora(preparo), ateAgora(preparo)],
  }),
  provando: ({ preparo }) => ({
    situacao: `Preparando: conferindo se a aplicação funciona, ${Math.max(1, preparo.provas)}ª prova de ${PROVAS}`,
    textos: ['A plataforma abre uma sala de teste, entra na aplicação e faz uma mudança de teste.', agora(preparo), ateAgora(preparo)],
  }),
  estudando: ({ preparo }) => ({
    situacao: eEstudo(preparo) ? 'Estudando o projeto' : 'Pronto para usar: o agente ainda está estudando o projeto',
    textos: [
      `${eEstudo(preparo) ? '' : 'Os clientes já podem abrir salas. '}O agente anota as telas, os fluxos e as regras da aplicação.`, agora(preparo), ateAgora(preparo),
    ],
    semAnterior: true, // num preparo completo, a versão nova já está em uso
  }),
  aguardando: ({ preparo }) => ({
    situacao: 'O agente precisa de uma resposta sua',
    citados: [{ rotulo: 'O agente pergunta', texto: preparo.pergunta }],
    textos: [
      'Nunca informe senha ou chave de produção.',
      `Nada é gasto enquanto ele espera.${preparo.venceEm ? ` Sem resposta até ${dataEHora(preparo.venceEm)}, o preparo termina sem ficar pronto.` : ''}`,
      ateAgora(preparo),
    ],
  }),
  pronto: ({ preparo }) => ({
    situacao: `${eEstudo(preparo) ? 'Estudo terminado' : 'Preparado'}${preparo.terminadoEm ? ` em ${dataEHora(preparo.terminadoEm)}` : ''}`,
    citados: [{ rotulo: 'Aviso', texto: preparo.aviso }],
    textos: [noFim(preparo)],
    semClientes: true,
  }),
  'nao-conseguiu': (projeto) => semSucesso(projeto, 'não deu certo'),
  interrompido: (projeto) => semSucesso(projeto, 'foi interrompido'),
};

function semSucesso({ preparo }, oQueHouve) {
  const { terminadoEm, motivo, tentativas } = preparo;
  return {
    situacao: `${eEstudo(preparo) ? 'O estudo' : 'O preparo'} ${oQueHouve}${terminadoEm ? `, em ${dataEHora(terminadoEm)}` : ''}`,
    citados: [
      { rotulo: 'Motivo', texto: motivo }, { rotulo: 'O que o agente tentou', texto: tentativas.map((tentativa, i) => `${i + 1}. ${tentativa}`).join('\n') },
    ],
    textos: [noFim(preparo)],
  };
}

const VAZIO = { situacao: '', textos: [], citados: [], acoes: [] };

/** `cancelados`: os ids dos que foram cancelados por aqui, e cuja máquina ainda pode estar saindo. */
export function montarPreparo(projeto, cancelados = new Set()) {
  const { preparo, ativo, imagemBase } = projeto;
  if (!preparo) {
    const acoes = acoesDeInicio(projeto);
    if (!ativo || imagemBase !== 'ausente') return { ...VAZIO, estado: 'nenhum', acoes };
    const comoComecar = acoes.length > 0 ? 'Toque em "Preparar o projeto" para o agente descobrir como montar a aplicação.'
      : 'Cadastre as chaves, em "Editar", para poder prepará-lo.';
    return { ...VAZIO, estado: 'nenhum', situacao: 'Ainda não foi preparado', textos: [comoComecar], acoes };
  }
  const { id, estado } = preparo;
  if (!Object.hasOwn(SITUACOES, estado)) return { ...VAZIO, estado, situacao: 'Situação desconhecida' };
  const { situacao, textos, citados = [], semClientes, semAnterior } = SITUACOES[estado](projeto);
  const clientes = semClientes || (semAnterior && !eEstudo(preparo)) ? '' : paraOsClientes(projeto);
  if (preparando(projeto) && cancelados.has(id)) {
    return { ...VAZIO, estado, situacao: 'Cancelando: o agente já parou', textos: [ateAgora(preparo), clientes].filter(Boolean) };
  }
  return {
    estado, situacao, textos: [...textos, clientes].filter(Boolean), citados: citados.filter(({ texto }) => texto),
    acoes: preparando(projeto) ? [...(estado === 'aguardando' ? ['responderPreparo'] : []), 'cancelarPreparo'] : acoesDeInicio(projeto),
  };
}

function acoesDeInicio(projeto) {
  const { ativo, chaves, imagemBase, preparo } = projeto;
  if (!ativo || !chaves.github || !chaves.anthropic) return [];
  const falhou = FALHOU.includes(preparo?.estado);
  const estudoFalhou = falhou && eEstudo(preparo);
  const preparar = preparo || imagemBase !== 'ausente' ? 'prepararDeNovo' : 'prepararProjeto';
  return [
    ...(falhou ? ['tentarPreparo'] : []), ...(!falhou || estudoFalhou ? [preparar] : []),
    ...(!estudoFalhou && faltaEstudar(projeto) ? ['estudarProjeto'] : []),
  ];
}

/** O estudo parte da imagem do projeto. O que terminou com um aviso pode ter ficado pela metade. */
function faltaEstudar({ imagemBase, comConhecimento, preparo }) {
  if (imagemBase !== 'pronta') return false;
  const pronto = preparo?.estado === 'pronto';
  if (pronto && preparo.aviso) return true;
  return comConhecimento === undefined ? !pronto : !comConhecimento; // a plataforma de antes não o diz
}

/** Para o leitor de tela, quando a lista muda sozinha. O gasto e o andamento mudam a toda hora, e não contam. */
export function novidadesDoPreparo(antes, depois) {
  const estados = new Map(antes?.map(({ id, preparo }) => [id, `${preparo?.id} ${preparo?.estado}`]));
  return depois
    .filter(({ id, preparo }) => preparo && estados.has(id) && estados.get(id) !== `${preparo.id} ${preparo.estado}`)
    .map((projeto) => `${projeto.nome}: ${montarPreparo(projeto).situacao}.`)
    .join(' ');
}

const emHoras = (horas) => (horas === 1 ? '1 hora' : `${String(horas).replace('.', ',')} horas`);
const custo = (ateQuanto, horas) => (
  `pode gastar até ${ateQuanto} da chave da Anthropic do projeto e trabalhar até ${emHoras(horas)}; a última resposta dele pode passar desse valor.`
);

/** `teto`: o que está no campo, já lido; vazio, vale o da plataforma. */
export function avisoDoCadastro(teto, { tetoUsd, horas }) {
  const ateQuanto = teto === null || teto === '' ? emDolares(tetoUsd) : typeof teto === 'number' ? emDolares(teto) : 'o teto informado acima,';
  return `Ao cadastrar, o preparo começa sozinho: um agente monta a aplicação numa máquina de teste, e a plataforma confere se ela funciona. Ele ${custo(ateQuanto, horas)} ` +
    'Você acompanha na lista de projetos e pode cancelar quando quiser. Antes, confira a branch: ela precisa ser de uma versão de teste ou homologação, nunca a de produção.';
}

export function perguntaDoPreparo(projeto, tipo, limites) {
  const { nome, preparo, imagemBase, tetoDoPreparoUsd = limites.tetoUsd } = projeto;
  const gasto = custo(emDolares(tetoDoPreparoUsd), limites.horas);
  const vaga = 'Enquanto trabalha, ocupa uma das vagas de sala.';
  if (tipo === 'estudo') {
    return {
      titulo: `Estudar ${nome}?`, botao: 'Estudar',
      texto: `O agente percorre a aplicação e anota as telas, os fluxos e as regras, para atender melhor os clientes. As anotações ficam na aba Conhecimento.\n\nEle ${gasto} ${vaga}\n\nNada muda no que os clientes usam.`,
    };
  }
  const deNovo = Boolean(preparo) || imagemBase !== 'ausente';
  const doZero = FALHOU.includes(preparo?.estado) && preparo.gastoUsd > 0
    ? `O preparo começa do zero, e os ${emDolares(preparo.gastoUsd)} já gastos não voltam. ` : '';
  const clientes = {
    pronta: 'Os clientes continuam usando a versão de hoje, que só é trocada se a nova funcionar.',
    ausente: 'Os clientes só podem abrir sala quando ele ficar pronto.',
  }[imagemBase];
  return {
    titulo: `Preparar ${nome}${deNovo ? ' de novo' : ''}?`, botao: deNovo ? 'Preparar de novo' : 'Preparar',
    texto: `${doZero}O agente monta a aplicação numa máquina de teste, e a plataforma confere se ela funciona.\n\nEle ${gasto} ${vaga}${clientes ? `\n\n${clientes}` : ''}`,
  };
}

export function perguntaDoCancelamento(projeto) {
  const { nome, preparo, ativo, imagemBase } = projeto;
  const { estado, gastoUsd } = preparo;
  const qual = eEstudo(preparo) ? 'o estudo' : 'o preparo';
  const jaGasto = gastoUsd > 0 ? `O que já foi gasto, ${emDolares(gastoUsd)}, não volta.` : 'Nada foi gasto.';
  const oQueHouve = estado === 'na-fila' && !trabalhou(preparo) ? 'Ele sai da fila.'
    : eEstudo(preparo) ? 'O agente para, e o que ele já anotou fica.'
      : estado === 'estudando' ? 'O projeto já está pronto e continua assim: só o estudo para, e o que o agente já anotou fica.'
        : 'O agente para, e o que ele montou neste preparo se perde. Para ter o projeto pronto, será preciso começar outro.';
  const clientes = !eEstudo(preparo) && estado !== 'estudando' && ativo && imagemBase === 'pronta' ? ANTERIOR : '';
  return { titulo: `Cancelar ${qual} de ${nome}?`, texto: [oQueHouve, jaGasto, clientes].filter(Boolean).join(' '), botao: `Cancelar ${qual}`, voltar: 'Voltar' };
}

const criar = (nome, className = '') => Object.assign(document.createElement(nome), { className });

/** A parte do preparo num item da lista. Cada elemento é mantido: recriá-lo desfaria a rolagem e a seleção de quem lê. */
function criarQuadro() {
  const elemento = criar('div', 'preparo');
  const [situacao, citados, textos] = [criar('p', 'situacao-do-preparo'), criar('div'), criar('div')];
  elemento.append(situacao, citados, textos);

  function desenhar({ preparo }) {
    elemento.hidden = !preparo?.situacao;
    if (elemento.hidden) return;
    elemento.dataset.preparo = preparo.estado;
    escrever(situacao, preparo.situacao);
    if (citados.children.length !== preparo.citados.length) citados.replaceChildren(...preparo.citados.map(criarCitado));
    preparo.citados.forEach(({ rotulo, texto }, i) => {
      const [titulo, corpo] = citados.children[i].children;
      escrever(titulo, rotulo);
      corpo.setAttribute('aria-label', rotulo);
      escrever(corpo, texto);
    });
    if (textos.children.length !== preparo.textos.length) textos.replaceChildren(...preparo.textos.map(() => criar('p', 'linha')));
    preparo.textos.forEach((texto, i) => escrever(textos.children[i], texto));
  }

  return { elemento, desenhar };
}

function criarCitado() {
  const [area, titulo, corpo] = [criar('div'), criar('p', 'rotulo-do-citado'), criar('div', 'citado')];
  corpo.tabIndex = 0; // para rolar com o teclado
  corpo.setAttribute('role', 'region');
  area.append(titulo, corpo);
  return area;
}

/**
 * `agir`, `confirmar`, `abrirFormulario`, `fecharFormulario`, `abrirProjeto` e `pedir` são os da página. `projetoAtual` dá o da
 * última consulta, e `opcoes`, as do cadastro.
 */
export function criarPreparo({ elementos, agir, confirmar, abrirFormulario, fecharFormulario, abrirProjeto, pedir, projetoAtual, opcoes }) {
  const cancelados = new Set();
  const rascunhos = new Map(); // o que se começou a responder, por pergunta: fechar o formulário não o perde
  let respondendo; // { projetoId, pergunta } da que está aberta, ou foi a última
  let ajusteAberto;

  const caminho = ({ id }, resto = '') => `admin/projetos/${id}/preparo${resto}`;

  function pedirPreparo(projeto, tipo) {
    const { id, nome } = projeto;
    const qual = tipo === 'estudo' ? 'Estudo' : 'Preparo';
    confirmar(perguntaDoPreparo(projeto, tipo, limitesDoPreparo(opcoes())), () => (
      agir(id, `Pedindo o ${qual.toLowerCase()}: ${nome}…`, () => `${qual} pedido: ${nome}.`, () => pedir('POST', caminho(projeto), { tipo }))
    ));
  }

  function cancelar(projeto) {
    const { id, nome, preparo } = projeto;
    confirmar(perguntaDoCancelamento(projeto), () => (
      agir(id, `Cancelando: ${nome}…`, () => `Cancelado: ${nome}. O agente parou de gastar.`, async () => {
        await pedir('POST', caminho(projeto, '/cancelar'), {});
        cancelados.add(preparo.id);
      })
    ));
  }

  const chaveDo = ({ id, pergunta }) => `${id} ${pergunta}`;

  function responder(projeto) {
    const { id, nome, preparo } = projeto;
    respondendo = { projetoId: id, chave: chaveDo(preparo) };
    const { chave } = respondendo;
    escrever(elementos['resposta-pergunta'], preparo.pergunta);
    abrirFormulario('resposta', {
      titulo: `Responder ao agente: ${nome}`, valores: { texto: rascunhos.get(chave) }, salvar: 'Enviar resposta', salvando: 'Enviando…',
      feito: `Resposta enviada: ${nome}. O preparo continua quando chegar a vez na fila.`,
      async enviar({ texto }) {
        const atual = projetoAtual(id)?.preparo;
        if (atual?.estado === 'aguardando' && chaveDo(atual) !== chave) {
          throw Object.assign(new Error('A pergunta do agente mudou, e nada foi enviado. Copie o que quiser aproveitar, feche e toque em "Responder" de novo.'), { status: 409, campo: 'texto' });
        }
        await pedir('POST', caminho(projeto, '/resposta'), { texto });
        rascunhos.delete(chave);
      },
    });
  }

  elementos['resposta-texto'].addEventListener('input', () => rascunhos.set(respondendo.chave, elementos['resposta-texto'].value));
  elementos['resposta-segredos'].addEventListener('click', () => {
    const projeto = projetoAtual(respondendo.projetoId);
    if (!projeto || !fecharFormulario('resposta')) return;
    abrirProjeto(projeto);
    elementos['projeto-segredosDeTeste'].focus();
  });

  async function verAjuste({ id, nome }) {
    const este = ajusteAberto = {};
    escrever(elementos['ajuste-titulo'], `Ajuste no código: ${nome}`);
    escrever(elementos['ajuste-recado'], 'Buscando o ajuste…');
    escrever(elementos['ajuste-texto'], '');
    elementos['ajuste-texto'].hidden = true;
    elementos.ajuste.showModal();
    let recado = '';
    let ajuste = '';
    try {
      ({ ajuste } = await pedir('GET', `admin/projetos/${id}/ajuste`));
      if (!ajuste) recado = 'A receita em uso já não tem ajuste no código.';
    } catch (erro) {
      recado = erro.status ? erro.message : 'A plataforma não respondeu. Feche e tente de novo.';
    }
    if (este !== ajusteAberto) return; // outro foi aberto depois
    escrever(elementos['ajuste-recado'], recado);
    escrever(elementos['ajuste-texto'], ajuste);
    elementos['ajuste-texto'].hidden = !ajuste;
  }
  elementos['ajuste-fechar'].addEventListener('click', () => elementos.ajuste.close());

  return {
    cancelados,
    criarQuadro,
    acoes: {
      responderPreparo: { rotulo: 'Responder', principal: true, agir: responder },
      cancelarPreparo: { rotulo: 'Cancelar', oQue: ' o preparo', agir: cancelar },
      prepararProjeto: { rotulo: 'Preparar o projeto', principal: true, agir: (projeto) => pedirPreparo(projeto, 'completo') },
      prepararDeNovo: { rotulo: 'Preparar de novo', agir: (projeto) => pedirPreparo(projeto, 'completo') },
      tentarPreparo: { rotulo: 'Tentar de novo', principal: true, agir: (projeto) => pedirPreparo(projeto, projeto.preparo.tipo) },
      estudarProjeto: { rotulo: 'Estudar o projeto', agir: (projeto) => pedirPreparo(projeto, 'estudo') },
      verAjuste: { rotulo: 'Ver ajuste', oQue: ' no código', agir: verAjuste },
    },
  };
}
