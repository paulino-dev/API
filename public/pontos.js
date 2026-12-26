import { motivoDaFalha, pedir } from './api.js';
import { escrever } from './escrever.js';
import {
  aConferir, AVISO, botaoDoEnvio, contagem, contarPontos, dizerFrase, escolher, estaMarcado, haPendentes, LIMITES, linhaDosPontos, marcados, novidades,
  pendentes, separar, situacaoDoPonto,
} from './pontos-estado.js';

const IMAGEM = `${location.origin}/_plataforma/api/sala/pontos/imagem`;
const LIMITE_DA_CONSULTA_MS = 10_000;
const LIMITE_DA_ACAO_MS = 40_000; // a plataforma traz antes o que falta da sala

const TRABALHANDO = 'O agente está trabalhando. Você pode ler; para editar ou enviar, espere ele terminar.';
const EDITANDO = 'Salve ou cancele a edição antes de enviar.';
const SEM_LISTA = 'Não foi possível buscar os pontos. Tentando de novo…';
const MUDOU = 'A lista mudou. Confira de novo antes de enviar.';
const MARCAS = { novo: 'Novo na lista', mudou: 'Mudou agora' };
const VAZIA = 'Nenhum ponto definido ainda. Eles aparecem aqui conforme você conversa com o agente.';
const CAMPOS = [['titulo', 'Título', 'input'], ['descricao', 'Descrição', 'textarea']];
const MOMENTOS = [['antes', 'Antes'], ['depois', 'Depois']];

/** A linha acima do campo de escrever e a revisão. `trabalhando`: se o agente está; `aoMudar` avisa de que a lista é outra. */
export function criarPontos({ trabalhando, aoMudar }) {
  const porId = (id) => document.getElementById(id);
  const revisao = porId('revisao');
  const pergunta = porId('pergunta-dos-pontos');
  const titulo = porId('titulo-da-revisao');
  const itens = { rascunhos: new Map(), fora: new Map(), encaminhados: new Map(), falhos: new Map() };

  let sala; // o id
  let lista; // undefined até a primeira consulta que der certo
  let salaDaLista; // de onde ela veio: as imagens continuam na tela se a sala sair
  let falhou = false; // a última consulta
  let carga; // a consulta em andamento
  let deNovo = false; // a lista pode ter mudado durante ela
  let escolhas = new Map();
  const editando = new Map(); // pelo número, o ponto como era ao abrir a edição
  let agindo = '';
  let incluindo; // a mudança
  let minha; // a ação que deu certo e ainda não se viu na lista
  let conferencia; // o que mudou com a revisão aberta, pelo número; `undefined` se não há o que conferir
  let erro = '';
  let feito = '';
  let aoConfirmar;

  escrever(porId('aviso-da-equipe'), AVISO);
  escrever(porId('texto-de-conferir'), MUDOU);
  porId('revisar').addEventListener('click', abrir);
  porId('fechar-revisao').addEventListener('click', () => revisao.close());
  porId('enviar-pontos').addEventListener('click', confirmarEnvio);
  porId('ja-conferi').addEventListener('click', jaConferi);
  porId('fechar-ampliada').addEventListener('click', () => porId('ampliada').close());
  revisao.addEventListener('close', () => {
    // O navegador devolve o foco a quem abriu, que pode ter sumido.
    if (perdeuOFoco()) (porId('linha-dos-pontos').hidden ? porId('estado') : porId('revisar')).focus();
  });
  pergunta.addEventListener('close', () => {
    if (pergunta.returnValue === 'confirmar') aoConfirmar?.();
    aoConfirmar = undefined;
    if (revisao.open && perdeuOFoco()) (conferencia ? porId('ja-conferi') : titulo).focus(); // ela pode ter se fechado sozinha
  });

  /** `undefined` enquanto a sala não tem pontos a mostrar. O que a pessoa escreveu fica para quando ela voltar. */
  function acompanhar(novaSala) {
    const outra = novaSala !== sala;
    sala = novaSala;
    if (outra && !sala) for (const dialogo of [pergunta, porId('ampliada'), revisao]) dialogo.close('');
    if (sala && (outra || falhou)) carregar();
    if (outra) desenhar();
  }

  /** Termina com a lista de depois da chamada, também se já havia uma consulta em andamento. Nunca rejeita. */
  function carregar() {
    if (!sala) return Promise.resolve();
    deNovo = true;
    carga ??= (async () => {
      try {
        while (deNovo) {
          deNovo = false;
          await buscar();
        }
      } finally {
        carga = undefined;
      }
    })();
    return carga;
  }

  async function buscar() {
    const esta = sala;
    if (!esta) return;
    try {
      const nova = await pedir('GET', `sala/pontos?sala=${esta}`, LIMITE_DA_CONSULTA_MS);
      if (!nova) throw new Error('A resposta veio vazia.');
      const antes = lista;
      lista = nova;
      salaDaLista = esta;
      if (!agindo) receberMudanca(antes); // durante a ação, ainda não se sabe o que é dela
      falhou = false;
    } catch {
      falhou = true; // a próxima consulta da sala tenta de novo
    }
    desenhar();
    // O botão de enviar se desligou, e o foco iria com ele.
    if (conferencia && document.activeElement === porId('enviar-pontos')) porId('ja-conferi').focus();
  }

  /** A pessoa só envia o que viu: o que mudar com a revisão aberta, e não por ação dela, precisa ser conferido. */
  function receberMudanca(antes) {
    if (!antes) return;
    const deOutro = aConferir(antes, lista, minha);
    const daPessoa = Boolean(minha);
    minha = undefined;
    const pedeConferencia = Boolean(deOutro) && revisao.open && podeMexer();
    if (pedeConferencia) {
      conferencia = new Map([...(conferencia ?? []), ...[...deOutro].filter(([numero]) => conferencia?.get(numero) !== 'novo')]);
      pergunta.close(''); // era sobre a lista de antes
    }
    const novidade = daPessoa && !deOutro ? '' : novidades(antes, lista); // do que a própria pessoa fez, a tela já diz
    if (novidade) escrever(porId(revisao.open ? 'novidades-da-revisao' : 'novidades-dos-pontos'), pedeConferencia ? `${MUDOU} ${novidade}` : novidade);
  }

  function jaConferi() {
    conferencia = undefined;
    desenhar();
    if (porId('enviar-pontos').disabled) titulo.focus();
    else porId('enviar-pontos').focus();
  }

  function abrir() {
    erro = feito = '';
    conferencia = undefined;
    desenhar();
    revisao.showModal();
    carregar();
  }

  /** `foco`: para onde ir se o botão usado sumir. `aoFalhar`: mostra o erro em outro lugar; se devolver `false`, ele fica no rodapé. */
  async function agir(acao, dados, { aviso = '', foco, aoFalhar } = {}) {
    if (agindo) return;
    const origem = document.activeElement;
    const antes = lista;
    agindo = acao;
    incluindo = dados.mudanca;
    erro = feito = '';
    desenhar();
    let falha;
    try {
      await pedir('POST', `sala/pontos/${acao}?sala=${sala}`, LIMITE_DA_ACAO_MS, dados);
      if (acao === 'editar') editando.delete(dados.numero);
      minha = { acao, dados };
      feito = aviso;
    } catch (motivo) {
      falha = motivo;
    }
    await carregar();
    agindo = '';
    if (lista !== antes) receberMudanca(antes);
    const jaAvisado = conferencia && falha?.message.startsWith('A lista mudou.');
    if (falha && !aoFalhar?.(falha) && !jaAvisado) erro = motivoDaFalha(falha);
    desenhar();
    if (!revisao.open || !perdeuOFoco()) return;
    const destino = (falha ? undefined : foco?.()) ?? origem;
    if (destino?.isConnected && !destino.disabled) destino.focus();
    if (perdeuOFoco()) titulo.focus();
  }

  function perdeuOFoco() {
    return [document.body, revisao, null].includes(document.activeElement);
  }

  function confirmar({ titulo: oQue, texto, botao, itens: quais = [] }, fazer) {
    escrever(porId('titulo-da-pergunta'), oQue);
    escrever(porId('texto-da-pergunta'), texto);
    escrever(porId('confirmar-pergunta'), botao);
    porId('itens-da-pergunta').hidden = quais.length === 0;
    porId('itens-da-pergunta').replaceChildren(...quais.map((item) => {
      const linha = criar('li');
      linha.textContent = item;
      return linha;
    }));
    aoConfirmar = fazer;
    pergunta.returnValue = '';
    pergunta.showModal();
  }

  function confirmarEnvio() {
    if (porId('enviar-pontos').disabled) return;
    const numeros = marcados(lista.pontos, escolhas);
    const quantos = contarPontos(numeros.length);
    const nomes = lista.pontos.filter(({ numero }) => numeros.includes(numero)).map(({ numero, titulo: nome }) => `${numero}. ${nome}`);
    // Se o que ela mostra mudar, a pergunta se fecha: a revisão da lista é a da hora do sim.
    confirmar({ titulo: `Enviar ${quantos} para a equipe?`, itens: nomes, texto: AVISO, botao: 'Enviar' }, () => (
      agir('enviar', { numeros, revisao: lista.revisao }, { aviso: `${quantos} na fila para a equipe.` })
    ));
  }

  function confirmarRemocao({ numero, titulo: nome }) {
    confirmar({ titulo: `Remover “${nome}”?`, texto: 'O ponto sai da lista e não vai para a equipe. A aplicação continua como está.', botao: 'Remover' }, () => (
      agir('remover', { numero, revisao: lista.revisao }, { aviso: `Removido: ${nome}.` })
    ));
  }

  function incluir({ mudanca, resumo }) {
    const antes = new Set(lista.pontos.map(({ numero }) => numero));
    const novo = () => lista.pontos.find(({ numero }) => !antes.has(numero))?.numero;
    return agir('incluir', { mudanca, revisao: lista.revisao }, { aviso: `Incluído: ${resumo}.`, foco: () => itens.rascunhos.get(novo())?.titulo });
  }

  function cancelar({ numero, titulo: nome }) {
    return agir('cancelar', { numero }, { aviso: `Voltou à lista: ${nome}.`, foco: () => itens.rascunhos.get(numero)?.titulo });
  }

  function editar(ponto) {
    const item = itens.rascunhos.get(ponto.numero);
    item.emConflito = false;
    editando.set(ponto.numero, ponto);
    for (const [nome] of CAMPOS) {
      item.campos[nome].campo.value = ponto[nome];
      item.campos[nome].contar();
    }
    mostrarErros(item, {});
    desenhar();
    item.campos.titulo.campo.focus();
  }

  function deixarDeEditar({ numero }) {
    const item = itens.rascunhos.get(numero);
    editando.delete(numero);
    desenhar();
    if (item.editar.isConnected) item.editar.focus();
    else titulo.focus();
  }

  function salvar(item) {
    if (agindo || trabalhando()) return;
    const { numero } = item.dado;
    const mudouPorFora = atualizarEdicao(item);
    const novos = Object.fromEntries(CAMPOS.map(([nome]) => [nome, item.campos[nome].campo.value]).filter(([nome, valor]) => valor !== item.dado[nome]));
    if (Object.keys(novos).length === 0) return deixarDeEditar(item.dado);
    mostrarErros(item, {});
    if (mudouPorFora) {
      item.emConflito = true;
      desenhar();
      item.conflito.focus();
      return;
    }
    agir('editar', { numero, ...novos, revisao: lista.revisao }, {
      aviso: 'Ponto alterado.', foco: () => itens.rascunhos.get(numero)?.editar,
      aoFalhar: (falha) => {
        const campo = item.campos[falha.campo] ? falha.campo : 'geral';
        mostrarErros(item, { [campo]: motivoDaFalha(falha) });
        if (campo !== 'geral') item.campos[campo].campo.focus();
        return true;
      },
    });
  }

  /** Se o ponto mudou desde que a edição abriu, ela passa a valer sobre o de agora: o que a pessoa digitou fica, e o resto se atualiza. */
  function atualizarEdicao(item) {
    const { dado } = item;
    const antes = editando.get(dado.numero);
    if (CAMPOS.every(([nome]) => antes[nome] === dado[nome])) return false;
    for (const [nome] of CAMPOS) {
      const { campo, contar } = item.campos[nome];
      if (campo.value === antes[nome]) campo.value = dado[nome];
      contar();
    }
    editando.set(dado.numero, dado);
    return true;
  }

  function mostrarErros(item, erros) {
    escrever(item.erro, erros.geral);
    for (const [nome, { campo, erro: aoLado }] of Object.entries(item.campos)) {
      escrever(aoLado, erros[nome]);
      if (erros[nome]) campo.setAttribute('aria-invalid', 'true');
      else campo.removeAttribute('aria-invalid');
    }
  }

  function ampliar({ titulo: nome }, momento, endereco) {
    escrever(porId('titulo-da-ampliada'), `${momento}: ${nome}`);
    Object.assign(porId('imagem-ampliada'), { src: endereco, alt: `${momento} da mudança` });
    porId('ampliada').showModal();
  }

  const podeMexer = () => Boolean(lista?.podeMexer);

  function desenhar() {
    const linha = linhaDosPontos(lista);
    porId('linha-dos-pontos').hidden = !linha;
    escrever(porId('texto-dos-pontos'), linha?.texto);
    escrever(porId('revisar'), linha?.botao);
    desenharRevisao();
    aoMudar();
  }

  function desenharRevisao() {
    const { pontos = [], foraDaLista = [] } = lista ?? {};
    const { rascunhos, encaminhados, falhos } = separar(pontos, editando);
    const parado = Boolean(agindo) || trabalhando();
    escrever(titulo, podeMexer() ? 'Revisar e enviar' : 'Pontos definidos');
    const vazia = rascunhos.length + encaminhados.length + falhos.length + foraDaLista.length === 0;
    porId('sem-pontos').hidden = !vazia;
    escrever(porId('sem-pontos'), lista ? VAZIA : falhou ? '' : 'Buscando os pontos…');
    porId('rascunhos').hidden = rascunhos.length === 0;
    sincronizar(porId('rascunhos'), itens.rascunhos, rascunhos, ({ numero }) => numero, criarPonto, (item) => desenharPonto(item, parado));
    porId('fora').hidden = foraDaLista.length === 0;
    sincronizar(porId('lista-de-fora'), itens.fora, foraDaLista, ({ mudanca }) => mudanca, () => criarCurto('Incluir', incluir), (item) => {
      desenharCurto(item, `“${item.dado.resumo}”`, item.dado.resumo, podeMexer(), parado);
      rotular(item.botao, agindo === 'incluir' && item.dado.mudanca === incluindo ? 'Incluindo…' : 'Incluir');
    });
    for (const [grupo, dela] of Object.entries({ falhos, encaminhados })) {
      porId(grupo).hidden = dela.length === 0;
      sincronizar(porId(`lista-de-${grupo}`), itens[grupo], dela, ({ numero }) => numero, () => criarCurto('Cancelar envio', cancelar), (item) => {
        const { numero, titulo: nome, situacao } = item.dado;
        desenharCurto(item, `${numero}. ${nome} — ${situacaoDoPonto(item.dado)}`, nome, podeMexer() && situacao === 'na-fila', Boolean(agindo));
      });
    }

    const { texto, desligado } = botaoDoEnvio(marcados(pontos, escolhas).length);
    const enviar = porId('enviar-pontos');
    enviar.hidden = porId('aviso-da-equipe').hidden = !podeMexer();
    enviar.disabled = desligado || parado || editando.size > 0 || Boolean(conferencia);
    porId('conferir').hidden = !conferencia;
    escrever(enviar, agindo === 'enviar' ? 'Enviando…' : texto);
    escrever(porId('erro-da-revisao'), erro);
    escrever(porId('dica-da-revisao'), dica());
  }

  function dica() {
    if (falhou) return SEM_LISTA;
    if (agindo === 'incluir') return 'Incluindo…'; // a plataforma traz antes o que falta da sala
    if (!podeMexer() || agindo) return '';
    const porQueNao = trabalhando() ? TRABALHANDO : editando.size > 0 ? EDITANDO : '';
    return [feito, porQueNao].filter(Boolean).join(' ');
  }

  function criarPonto(numero) {
    const item = {
      linha: criar('li'), marca: criar('input'), dados: criar('div', 'dados'), titulo: criar('h3'), rotulo: criar('label', 'escolha'), novidade: criar('p', 'novidade'),
      situacao: criar('p', 'situacao'), tela: criar('p', 'tela'), frase: criar('p', 'frase'), descricao: criar('p', 'descricao'), simulado: criar('p', 'simulado'),
      imagens: criar('div', 'imagens'), acoes: criar('div', 'acoes'), formulario: criar('form'), erro: criar('p', 'erro'), campos: {}, quadros: {},
    };
    item.marca.type = 'checkbox';
    item.marca.id = item.rotulo.htmlFor = `ponto-${numero}`;
    item.marca.addEventListener('change', () => {
      escolhas = escolher(escolhas, item.dado, item.marca.checked);
      desenhar();
    });
    item.titulo.tabIndex = -1;
    item.titulo.append(item.rotulo);
    item.editar = criarBotao('Editar', () => editar(item.dado));
    item.remover = criarBotao('Remover', () => confirmarRemocao(item.dado));
    item.acoes.append(item.editar, item.remover);
    for (const [momento, rotulo] of MOMENTOS) item.imagens.append(criarQuadro(item, momento, rotulo));
    montarFormulario(item, numero);
    item.dados.append(
      item.titulo, item.novidade, item.situacao, item.tela, item.imagens, item.frase, item.descricao, item.simulado, item.formulario, item.acoes,
    );
    item.linha.append(item.marca, item.dados);
    return item;
  }

  function criarQuadro(item, momento, rotulo) {
    const quadro = { figura: criar('figure'), imagem: criar('img'), botao: criar('button'), falta: criar('p') };
    const legenda = criar('figcaption');
    legenda.textContent = rotulo;
    quadro.botao.type = 'button';
    quadro.imagem.loading = 'lazy';
    quadro.botao.append(quadro.imagem);
    quadro.botao.addEventListener('click', () => ampliar(item.dado, rotulo, quadro.imagem.src));
    quadro.falta.textContent = 'A imagem não pôde ser aberta.';
    quadro.falta.hidden = true;
    quadro.imagem.addEventListener('error', () => {
      quadro.botao.hidden = true;
      quadro.falta.hidden = false;
    });
    quadro.figura.append(legenda, quadro.botao, quadro.falta);
    item.quadros[momento] = quadro;
    return quadro.figura;
  }

  function montarFormulario(item, numero) {
    for (const [nome, rotulo, tipo] of CAMPOS) {
      const [legenda, campo, conta, aoLado] = [criar('label'), criar(tipo), criar('p', 'suave'), criar('p', 'erro')];
      legenda.textContent = rotulo;
      campo.id = legenda.htmlFor = `${nome}-do-ponto-${numero}`;
      conta.id = `${campo.id}-conta`;
      aoLado.id = `${campo.id}-erro`;
      aoLado.setAttribute('role', 'alert');
      campo.setAttribute('aria-describedby', `${aoLado.id} ${conta.id}`);
      const contar = () => escrever(conta, contagem(campo.value, LIMITES[nome]));
      campo.addEventListener('input', contar);
      item.campos[nome] = { campo, contar, erro: aoLado };
      item.formulario.append(legenda, campo, conta, aoLado);
    }
    item.conflito = criarConflito(item);
    item.erro.setAttribute('role', 'alert');
    item.salvar = criarBotao('Salvar', () => salvar(item));
    item.salvar.className = 'principal';
    item.cancelar = criarBotao('Cancelar', () => deixarDeEditar(item.dado));
    const acoes = criar('div', 'acoes');
    acoes.append(item.salvar, item.cancelar);
    item.formulario.append(item.conflito, item.erro, acoes);
    item.formulario.addEventListener('submit', (evento) => {
      evento.preventDefault();
      salvar(item);
    });
  }

  function criarConflito(item) {
    const [conflito, explica, avisa] = [criar('div', 'conflito'), criar('p'), criar('p')];
    explica.textContent = 'Este ponto mudou enquanto você editava. Agora ele diz:';
    avisa.textContent = 'Se você salvar, o seu texto fica no lugar deste.';
    item.atual = { titulo: criar('p', 'atual'), descricao: criar('p', 'atual') };
    conflito.setAttribute('role', 'group');
    conflito.setAttribute('aria-label', 'O ponto mudou');
    conflito.tabIndex = -1;
    conflito.append(explica, item.atual.titulo, item.atual.descricao, avisa);
    return conflito;
  }

  function desenharPonto(item, parado) {
    const { dado } = item;
    const { numero, titulo: nome, descricao, tela, simulado, situacao } = dado;
    const emEdicao = editando.has(numero);
    item.marca.hidden = !podeMexer() || situacao !== 'rascunho';
    item.marca.checked = !item.marca.hidden && estaMarcado(dado, escolhas);
    item.dados.className = item.marca.hidden ? 'dados so-leitura' : 'dados';
    escrever(item.rotulo, `${numero}. ${nome}`);
    escreverOuEsconder(item.novidade, MARCAS[conferencia?.get(numero)]);
    escreverOuEsconder(item.situacao, situacaoDoPonto(dado));
    escreverOuEsconder(item.tela, tela && `Tela: ${tela}`);
    escreverOuEsconder(item.frase, dizerFrase(dado, podeMexer()));
    escreverOuEsconder(item.descricao, emEdicao ? '' : descricao);
    escreverOuEsconder(item.simulado, simulado && `Simulado na sala, sem efeito real: ${simulado}`);
    for (const [momento, rotulo] of MOMENTOS) desenharQuadro(item.quadros[momento], dado, momento, rotulo);
    item.imagens.hidden = MOMENTOS.every(([momento]) => !dado[momento]);
    item.formulario.hidden = !emEdicao;
    item.conflito.hidden = !item.emConflito;
    for (const [campo] of CAMPOS) escrever(item.atual[campo], editando.get(numero)?.[campo]);
    rotular(item.salvar, item.emConflito ? 'Salvar o meu texto' : 'Salvar');
    item.acoes.hidden = !podeMexer() || emEdicao;
    item.editar.disabled = item.remover.disabled = item.salvar.disabled = parado;
    escrever(item.editar.querySelector('span'), `: ${nome}`);
    escrever(item.remover.querySelector('span'), `: ${nome}`);
  }

  function desenharQuadro({ figura, imagem, botao, falta }, ponto, momento, rotulo) {
    const onde = ponto[momento];
    figura.hidden = !onde;
    if (!onde) return;
    const endereco = `${IMAGEM}?${new URLSearchParams({ sala: salaDaLista, mudanca: onde.mudanca, tela: onde.tela, momento })}`;
    imagem.alt = `${rotulo} da mudança, ampliar: ${ponto.titulo}`;
    if (imagem.src === endereco) return;
    imagem.src = endereco;
    botao.hidden = false;
    falta.hidden = true;
  }

  return {
    acompanhar, carregar, desenhar, abrir,
    pendencias: () => ({ ...pendentes(lista), podeEnviar: podeMexer() && haPendentes(lista) }),
  };
}

/** Cada item mantém o elemento dele, e só entra ou sai o que mudou: recriá-lo, ou tirá-lo do lugar, interromperia quem está escrevendo. */
function sincronizar(elemento, itens, dados, chaveDe, criarItem, desenharItem) {
  const presentes = new Set(dados.map(chaveDe));
  for (const [chave, { linha }] of itens) {
    if (presentes.has(chave)) continue;
    linha.remove();
    itens.delete(chave);
  }
  dados.forEach((dado, i) => {
    const chave = chaveDe(dado);
    if (!itens.has(chave)) itens.set(chave, criarItem(chave));
    const item = itens.get(chave);
    item.dado = dado;
    if (elemento.children[i] !== item.linha) elemento.insertBefore(item.linha, elemento.children[i] ?? null);
    desenharItem(item);
  });
}

function criarCurto(rotulo, aoClicar) {
  const item = { linha: criar('li'), texto: criar('p') };
  item.botao = criarBotao(rotulo, () => aoClicar(item.dado));
  item.linha.append(item.texto, item.botao);
  return item;
}

function desenharCurto({ texto, botao }, oQue, nome, comBotao, parado) {
  escrever(texto, oQue);
  botao.hidden = !comBotao;
  botao.disabled = parado;
  escrever(botao.querySelector('span'), `: ${nome}`);
}

function escreverOuEsconder(elemento, texto) {
  escrever(elemento, texto || '');
  elemento.hidden = !texto;
}

function criar(nome, classe = '') {
  return Object.assign(document.createElement(nome), { className: classe });
}

/** O `span` diz ao leitor de tela de que item é o botão. */
function criarBotao(rotulo, aoClicar) {
  const botao = criar('button');
  botao.type = 'button';
  rotular(botao, rotulo);
  botao.addEventListener('click', aoClicar);
  return botao;
}

function rotular(botao, rotulo) {
  if (botao.dataset.rotulo === rotulo) return;
  botao.dataset.rotulo = rotulo;
  botao.replaceChildren(rotulo, botao.querySelector('span') ?? criar('span', 'so-leitor'));
}
