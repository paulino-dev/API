import { escrever } from './escrever.js';
import { dataEHora, emDolares } from './inicio-estado.js';

// O preparo de cada projeto, na aba Projetos: o que a tela diz, as perguntas antes de gastar e as ações. A pergunta, o motivo,
// as tentativas, o aviso e o andamento podem ser textos de uma máquina que não é confiável: só entram na página como texto, e
// nenhum deles muda as ações oferecidas.

const EM_ANDAMENTO = ['na-fila', 'explorando', 'provando', 'estudando', 'aguardando'];
const FALHOU = ['nao-conseguiu', 'interrompido'];
const NADA_GASTO = 'Nada foi gasto.';
const ANTERIOR = 'Os clientes continuam usando a versão anterior.';
const ESTUDO_NAO_MUDA = 'O estudo não muda o que os clientes usam.';

export const preparando = (projeto) => EM_ANDAMENTO.includes(projeto.preparo?.estado);

/** O teto é o de quem não tem o próprio. A plataforma de antes não os diz, nem quantas são as `provas`. */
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
// O gasto só é registrado quando a resposta do modelo termina, o que pode ser depois do fim do preparo.
function noFim(preparo) {
  if (!trabalhou(preparo)) return NADA_GASTO;
  return `Levou ${duracao(preparo.trabalhadoMs)}${preparo.gastoUsd > 0 ? ` e gastou ${emDolares(preparo.gastoUsd)}.` : '. Nenhum gasto registrado até agora.'}`;
}
const nemComecou = (preparo) => preparo.estado === 'na-fila' && !trabalhou(preparo);
const jaGasto = (preparo) => (nemComecou(preparo) ? NADA_GASTO
  : `O que já foi gasto${preparo.gastoUsd > 0 ? `, ${emDolares(preparo.gastoUsd)} até agora,` : ''} não volta; o valor final aparece na lista.`);
const agora = ({ andamento }) => andamento && `Agora: ${andamento.replace(/[.…\s]+$/, '')}.`;
const eEstudo = ({ tipo }) => tipo === 'estudo';

/** O que muda para quem usa as salas. Vazio se não há o que dizer, ou se não se sabe. */
function paraOsClientes({ ativo, imagemBase, preparo }) {
  if (eEstudo(preparo)) return ESTUDO_NAO_MUDA;
  return ativo && imagemBase === 'pronta' ? ANTERIOR : '';
}

const SITUACOES = {
  'na-fila': ({ preparo, tetoDoPreparoUsd }, limites) => {
    const { posicaoNaFila: posicao, limiteMs } = preparo;
    const tetoUsd = tetoDoPreparoUsd ?? limites.tetoUsd; // o que ainda não começou usa o de quando chegar a vez
    const lugar = posicao === 1 ? ': é o próximo' : posicao ? `: ${posicao}º lugar` : '';
    const custo = !nemComecou(preparo) ? 'Este continua sozinho quando chegar a vez.'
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
  provando: ({ preparo }, { provas }) => ({
    situacao: `Preparando: conferindo se a aplicação funciona, ${Math.max(1, preparo.provas)}ª prova${provas ? ` de ${provas}` : ''}`,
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
export function montarPreparo(projeto, limites = limitesDoPreparo(), cancelados = new Set()) {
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
  const { situacao, textos, citados = [], semClientes, semAnterior } = SITUACOES[estado](projeto, limites);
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
export function novidadesDoPreparo(antes, depois, limites) {
  const estados = new Map(antes?.map(({ id, preparo }) => [id, `${preparo?.id} ${preparo?.estado}`]));
  return depois
    .filter(({ id, preparo }) => preparo && estados.has(id) && estados.get(id) !== `${preparo.id} ${preparo.estado}`)
    .map((projeto) => `${projeto.nome}: ${montarPreparo(projeto, limites).situacao}.`)
    .join(' ');
}

const emHoras = (horas) => (horas === 1 ? '1 hora' : `${String(horas).replace('.', ',')} horas`);
const custo = (ateQuanto, horas) => (
  `pode gastar até ${ateQuanto} da chave da Anthropic do projeto e trabalhar até ${emHoras(horas)}; a última resposta dele pode passar desse valor.`
);

/** `teto`: o que está no campo, já lido; vazio, vale o da plataforma. */
export function avisoDoCadastro(teto, { tetoUsd, horas }) {
  const ateQuanto = teto === null || teto === '' ? emDolares(tetoUsd) : typeof teto === 'number' ? emDolares(teto) : 'o teto informado acima,';
  return `Com as duas chaves, o preparo começa sozinho ao cadastrar: um agente monta a aplicação numa máquina de teste, e a plataforma confere se ela funciona. Ele ${custo(ateQuanto, horas)} ` +
    'Você acompanha na lista de projetos e pode cancelar quando quiser. Antes, confira a branch: ela precisa ser de uma versão de teste ou homologação, nunca a de produção. Sem as duas chaves, o projeto só é cadastrado.';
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
  const falhou = FALHOU.includes(preparo?.estado);
  const oQueFaz = `O agente monta a aplicação${falhou ? ' de novo' : ''} numa máquina de teste, ${falhou ? 'aproveitando o que já tiver anotado, ' : ''}e a plataforma confere se ela funciona.`;
  const jaGastos = falhou && preparo.gastoUsd > 0 ? ` Os ${emDolares(preparo.gastoUsd)} já gastos não voltam.` : '';
  const clientes = {
    pronta: 'Os clientes continuam usando a versão de hoje, que só é trocada se a nova funcionar.',
    ausente: 'Os clientes só podem abrir sala quando ele ficar pronto.',
  }[imagemBase];
  return {
    titulo: `Preparar ${nome}${deNovo ? ' de novo' : ''}?`, botao: deNovo ? 'Preparar de novo' : 'Preparar',
    texto: `${oQueFaz}${jaGastos}\n\nEle ${gasto} ${vaga}${clientes ? `\n\n${clientes}` : ''}`,
  };
}

export function perguntaDoCancelamento(projeto) {
  const { nome, preparo, ativo, imagemBase } = projeto;
  const { estado } = preparo;
  const qual = eEstudo(preparo) ? 'o estudo' : 'o preparo';
  const oQueHouve = nemComecou(preparo) ? 'Ele sai da fila.'
    : eEstudo(preparo) ? 'O agente para, e o que ele já anotou fica.'
      : estado === 'estudando' ? 'O projeto já está pronto e continua assim: só o estudo para, e o que o agente já anotou fica.'
        : 'O agente para, e o que ele montou neste preparo se perde; o que já anotou fica. Para ter o projeto pronto, será preciso começar outro.';
  const clientes = !eEstudo(preparo) && estado !== 'estudando' && ativo && imagemBase === 'pronta' ? ANTERIOR : '';
  return { titulo: `Cancelar ${qual} de ${nome}?`, texto: [oQueHouve, jaGasto(preparo), clientes].filter(Boolean).join(' '), botao: `Cancelar ${qual}`, voltar: 'Voltar' };
}

/** Vazio se não há preparo em andamento. */
export function avisoDeDesativar(projeto) {
  const { preparo } = projeto;
  if (!preparando(projeto)) return '';
  const qual = eEstudo(preparo) ? 'O estudo' : 'O preparo';
  return `${qual} ${nemComecou(preparo) ? 'sai da fila' : 'em andamento é cancelado'}. ${jaGasto(preparo)}`;
}

/** Na edição do projeto. Vazia se o próximo preparo já parte do repositório novo sem ninguém pedir. */
export function dicaDoRepositorio(projeto) {
  const { preparo, imagemBase } = projeto;
  if (preparando(projeto) && !nemComecou(preparo)) return 'Se mudar para outro repositório, prepare o projeto de novo depois: o preparo em andamento usa o código do anterior.';
  if (imagemBase === 'ausente') return '';
  const botao = FALHOU.includes(preparo?.estado) && !eEstudo(preparo) ? 'Tentar de novo' : 'Preparar de novo';
  return `Se mudar para outro repositório, toque depois em "${botao}", na lista: o que as salas usam hoje foi feito com o código do anterior.`;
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

const RASCUNHOS = 'respostas-ao-agente';

/**
 * O que se começou a responder, por pergunta: fechar o formulário não o perde. Ao sair da página, como quando a sessão acaba,
 * fica no navegador até a volta. A resposta recusada, que pode ter uma chave, nunca fica.
 */
function criarRascunhos() {
  const recusadas = new Set();
  const noNavegador = (fazer) => {
    try {
      return fazer(sessionStorage);
    } catch {
      return undefined; // o navegador pode não deixar guardar
    }
  };
  const rascunhos = new Map(noNavegador((guardado) => JSON.parse(guardado.getItem(RASCUNHOS))) ?? []);
  const esquecer = () => noNavegador((guardado) => guardado.removeItem(RASCUNHOS));
  esquecer();
  window.addEventListener('pagehide', () => {
    const aGuardar = [...rascunhos].filter(([chave, texto]) => texto && !recusadas.has(chave));
    if (aGuardar.length > 0) noNavegador((guardado) => guardado.setItem(RASCUNHOS, JSON.stringify(aGuardar)));
  });
  return {
    ler: (chave) => rascunhos.get(chave),
    anotar: (chave, texto) => rascunhos.set(chave, texto),
    apagar(chave) {
      rascunhos.delete(chave);
      esquecer();
    },
    naoGuardar(chave) {
      recusadas.add(chave);
      esquecer();
    },
  };
}

/**
 * `agir`, `confirmar`, `abrirFormulario`, `fecharFormulario`, `abrirProjeto` e `pedir` são os da página. `projetoAtual` dá o da
 * última consulta, e `opcoes`, as do cadastro.
 */
export function criarPreparo({ elementos, agir, confirmar, abrirFormulario, fecharFormulario, abrirProjeto, pedir, projetoAtual, opcoes }) {
  const cancelados = new Set();
  const rascunhos = criarRascunhos();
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
      agir(id, `Cancelando: ${nome}…`, (naFila) => `Cancelado: ${nome}. ${naFila ? 'Ele saiu da fila.' : 'O agente parou de gastar.'}`, async () => {
        const naFila = nemComecou(projetoAtual(id)?.preparo ?? preparo);
        await pedir('POST', caminho(projeto, '/cancelar'), {});
        cancelados.add(preparo.id);
        return naFila;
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
      titulo: `Responder ao agente: ${nome}`, valores: { texto: rascunhos.ler(chave) }, salvar: 'Enviar resposta', salvando: 'Enviando…',
      feito: `Resposta enviada: ${nome}. O preparo continua quando chegar a vez na fila.`,
      async enviar({ texto }) {
        const atual = projetoAtual(id)?.preparo;
        if (atual?.estado === 'aguardando' && chaveDo(atual) !== chave) {
          throw Object.assign(new Error('A pergunta do agente mudou, e nada foi enviado. Copie o que quiser aproveitar, feche e toque em "Responder" de novo.'), { status: 409, campo: 'texto' });
        }
        try {
          await pedir('POST', caminho(projeto, '/resposta'), { preparo: preparo.id, pergunta: preparo.pergunta, texto });
        } catch (erro) {
          if (erro.status === 400) rascunhos.naoGuardar(chave);
          throw erro;
        }
        rascunhos.apagar(chave);
      },
    });
  }

  elementos['resposta-texto'].addEventListener('input', () => rascunhos.anotar(respondendo.chave, elementos['resposta-texto'].value));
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
