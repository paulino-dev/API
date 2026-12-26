import { criarConhecimento, montarProduto, montarTecnico } from './admin-conhecimento.js';
import {
  ABAS, abaDoEndereco, abaPelaTecla, dicaDaChave, enderecoDaAba, juntarEncerradas, lerDolares, montarEncerradas, montarPessoas,
  montarProjetos, montarSalas, mudancas, nomeDaSala, perguntaDoEncerramento, vinculosAMudar,
} from './admin-estado.js';
import { criarLista } from './admin-lista.js';
import { criarPontosDaSala } from './admin-pontos.js';
import {
  avisoDeDesativar, avisoDoCadastro, criarPreparo, dicaDoRepositorio, limitesDoPreparo, novidadesDoPreparo, preparando,
} from './admin-preparo.js';
import { criarSegredos } from './admin-segredos.js';
import { agora, aoAcabarASessao, encerrarSala, motivoDaFalha, pedir } from './api.js';
import { montarCabecalho } from './cabecalho.js';
import { estadoInicial, reduzir } from './chat-estado.js';
import { criarMensagem } from './chat-mensagens.js';
import { escrever } from './escrever.js';
import { emDolares } from './inicio-estado.js';
import { avisoDaConsulta, enderecoDaSala } from './sala-estado.js';
import { enderecoDaEntrada } from './volta.js';

const INTERVALO_MS = 15_000;
const INTERVALO_DO_PREPARO_MS = 5000; // na aba Projetos, com algum em andamento
const LIMITE_MS = 20_000;

const elementos = Object.fromEntries([...document.querySelectorAll('[id]')].map((elemento) => [elemento.id, elemento]));

const conhecimento = criarConhecimento({
  elementos, agir, confirmar, abrirFormulario, consultar, pedir: (metodo, caminho, dados) => pedir(metodo, caminho, LIMITE_MS, dados),
});
const preparo = criarPreparo({
  elementos, agir, confirmar, abrirFormulario, fecharFormulario, abrirProjeto, consultar, aoAcabarASessao, pedir: (metodo, caminho, dados) => pedir(metodo, caminho, LIMITE_MS, dados),
  projetoAtual: (id) => dados.projetos?.projetos.find((projeto) => projeto.id === id), opcoes: () => dados.projetos?.opcoes,
});
const pontosDaSala = criarPontosDaSala({
  elementos, confirmar, consultar, pedir: (metodo, caminho, dados) => pedir(metodo, caminho, LIMITE_MS, dados),
});
const ACOES = {
  ...conhecimento.acoes,
  ...preparo.acoes,
  editarProjeto: { rotulo: 'Editar', agir: abrirProjeto },
  desativarProjeto: { rotulo: 'Desativar', agir: desativarProjeto },
  reativarProjeto: { rotulo: 'Reativar', agir: (projeto) => ativar('projetos', projeto, true) },
  projetosDaPessoa: { rotulo: 'Projetos', agir: abrirVinculos },
  editarPessoa: { rotulo: 'Editar', agir: abrirPessoa },
  definirSenha: { rotulo: 'Definir nova senha', agir: abrirSenha },
  trocarMinhaSenha: { rotulo: 'Trocar minha senha', agir: abrirSenha },
  desativarPessoa: { rotulo: 'Desativar', agir: desativarPessoa },
  reativarPessoa: { rotulo: 'Reativar', agir: (pessoa) => ativar('usuarios', pessoa, true) },
  entrar: { rotulo: 'Entrar', endereco: ({ id }) => enderecoDaSala(id) },
  aumentarTeto: { rotulo: 'Aumentar teto', agir: abrirTeto },
  conversa: { rotulo: 'Conversa', agir: abrirConversa },
  pontos: { rotulo: ({ pontos: { total, foraDaLista } }) => (total > 0 ? `Pontos (${total})` : `Mudanças fora da lista (${foraDaLista})`), agir: pontosDaSala.abrir },
  verBranch: { rotulo: 'Branch no GitHub', endereco: ({ branchNoGithub }) => branchNoGithub, outraAba: true },
  encerrar: { rotulo: 'Encerrar', agir: confirmarEncerramento },
};
const daSala = ({ id }) => `, sala ${id}`; // a mesma pessoa pode ter várias do mesmo projeto
const doProjeto = ({ projetoNome }) => `, ${projetoNome}`; // o mesmo assunto pode estar em vários projetos
const listas = {
  projetos: criarLista({ lista: elementos['lista-projetos'], titulo: elementos['titulo-projetos'], acoes: ACOES, copiar, criarQuadro: preparo.criarQuadro }),
  pessoas: criarLista({ lista: elementos['lista-pessoas'], titulo: elementos['titulo-pessoas'], acoes: ACOES, copiar }),
  salas: criarLista({ lista: elementos['lista-salas'], titulo: elementos['titulo-salas'], acoes: ACOES, copiar, distinguir: daSala }),
  encerradas: criarLista({ lista: elementos['lista-encerradas'], titulo: elementos['titulo-encerradas'], acoes: ACOES, copiar, distinguir: daSala }),
  conhecimento: criarLista({ lista: elementos['lista-conhecimento'], titulo: elementos['titulo-conhecimento'], acoes: ACOES, copiar, distinguir: doProjeto }),
  tecnico: criarLista({ lista: elementos['lista-tecnico'], titulo: elementos['titulo-tecnico'], acoes: ACOES, copiar, distinguir: doProjeto }),
};
const LISTAS_DA_ABA = { salas: ['salas', 'encerradas'], conhecimento: ['conhecimento', 'tecnico'] }; // nas outras, só a do mesmo nome
const CAMINHOS = {
  projetos: () => 'admin/projetos', pessoas: () => 'admin/usuarios', salas: () => 'admin/salas', conhecimento: conhecimento.caminho,
};

const dados = {}; // a última resposta de cada aba; sem a aba até a primeira que der certo
const ocupados = new Set(); // os ids com uma ação em andamento
let aba;
let consultaCorrente = 0;
let consultaPendente = false;
let proximaConsulta;
let buscandoMais = false;

montarCabecalho(elementos.cabecalho);
for (const nome of Object.keys(ABAS)) {
  const botao = elementos[`aba-${nome}`];
  botao.addEventListener('click', () => irParaAba(nome));
  botao.addEventListener('keydown', (evento) => {
    if (evento.altKey || evento.ctrlKey || evento.metaKey) return; // Alt e seta é o "voltar" do navegador
    const destino = abaPelaTecla(nome, evento.key);
    if (!destino) return;
    evento.preventDefault();
    irParaAba(destino);
    elementos[`aba-${destino}`].focus();
  });
}
window.addEventListener('popstate', () => mostrarAba(abaDoEndereco(location.search)));
document.addEventListener('visibilitychange', () => {
  clearTimeout(proximaConsulta);
  if (!document.hidden && !consultaPendente) consultar();
});
elementos['novo-projeto'].addEventListener('click', () => abrirProjeto());
elementos['nova-pessoa'].addEventListener('click', () => abrirPessoa());
elementos['mais-encerradas'].addEventListener('click', mostrarMaisEncerradas);
elementos['mais-conhecimento'].addEventListener('click', () => mostrarMaisAnotacoes('conhecimento', 'produto', 'produtos'));
elementos['mais-tecnico'].addEventListener('click', () => mostrarMaisAnotacoes('tecnico', 'tecnico', 'tecnicas'));
mostrarAba(abaDoEndereco(location.search));

// Abas e consultas

function irParaAba(nome) {
  if (nome === aba) return;
  history.pushState(null, '', enderecoDaAba(nome));
  mostrarAba(nome);
}

function mostrarAba(nome) {
  aba = nome;
  document.title = `${ABAS[aba]}: administração`;
  for (const outra of Object.keys(ABAS)) {
    const ativa = outra === aba;
    elementos[`aba-${outra}`].setAttribute('aria-selected', String(ativa));
    elementos[`aba-${outra}`].tabIndex = ativa ? 0 : -1;
    elementos[`painel-${outra}`].hidden = !ativa;
  }
  escrever(elementos.erro, '');
  if (ocupados.size === 0) escrever(elementos.andamento, '');
  consultar();
}

/** Só a aba à vista se atualiza. Os formulários não são tocados: guardam o que tinham ao abrir. */
async function consultar() {
  clearTimeout(proximaConsulta);
  const esta = ++consultaCorrente;
  const deQual = aba;
  consultaPendente = true;
  let novo;
  let aviso = '';
  try {
    novo = await pedir('GET', CAMINHOS[deQual](), LIMITE_MS);
  } catch (erro) {
    aviso = avisoDaConsulta(erro);
  }
  if (esta !== consultaCorrente) return; // a pessoa mudou de aba, ou uma ação terminou depois
  consultaPendente = false;
  escrever(elementos.aviso, aviso);
  if (novo && deQual === 'projetos') escrever(elementos.anuncio, novidadesDoPreparo(dados.projetos?.projetos, novo.projetos, novo.opcoes?.preparo));
  if (novo) dados[deQual] = deQual === 'salas' && dados.salas ? { ...novo, ...juntarEncerradas(dados.salas, novo) } : novo;
  desenhar();
  if (!document.hidden) proximaConsulta = setTimeout(consultar, intervalo());
}

function intervalo() {
  return aba === 'projetos' && dados.projetos?.projetos.some(preparando) ? INTERVALO_DO_PREPARO_MS : INTERVALO_MS;
}

function desenhar() {
  const atual = dados[aba];
  if (!atual) {
    const texto = elementos.aviso.textContent ? '' : 'Consultando…';
    for (const nome of LISTAS_DA_ABA[aba] ?? [aba]) escrever(elementos[`vazio-${nome}`], texto);
  } else if (aba === 'projetos') {
    elementos['novo-projeto'].disabled = false;
    desenharLista('projetos', montarProjetos(atual, preparo.cancelados), atual.projetos, 'Nenhum projeto cadastrado.');
  } else if (aba === 'pessoas') {
    desenharLista('pessoas', montarPessoas(atual), atual.usuarios, 'Nenhuma pessoa cadastrada.');
  } else if (aba === 'conhecimento') {
    const { produto, tecnico } = conhecimento.seVazia();
    conhecimento.desenharFiltros(atual);
    conhecimento.desenharLimites(atual);
    desenharLista('conhecimento', montarProduto(atual.produto), atual.produto, produto);
    desenharLista('tecnico', montarTecnico(atual.tecnico), atual.tecnico, tecnico);
    elementos['mais-conhecimento'].hidden = !atual.haMais.produto;
    elementos['mais-tecnico'].hidden = !atual.haMais.tecnico;
  } else {
    elementos['sem-incus'].hidden = !atual.semIncus;
    desenharLista('salas', montarSalas(atual.abertas, agora()), atual.abertas, 'Nenhuma sala aberta.');
    desenharLista('encerradas', montarEncerradas(atual.encerradas), atual.encerradas, 'Nenhuma sala encerrada.');
    elementos['mais-encerradas'].hidden = !atual.haMais;
  }
}

function desenharLista(nome, descricoes, originais, seVazia) {
  listas[nome].desenhar(descricoes, originais, ocupados);
  escrever(elementos[`vazio-${nome}`], descricoes.length === 0 ? seVazia : '');
}

async function mostrarMaisEncerradas() {
  if (buscandoMais) return;
  buscandoMais = true;
  escrever(elementos.erro, '');
  escrever(elementos['mais-encerradas'], 'Buscando…');
  const antes = dados.salas.encerradas.at(-1).id;
  try {
    const { encerradas, haMais } = await pedir('GET', `admin/salas?antes=${antes}`, LIMITE_MS);
    // Se uma atualização recomeçou a lista nesse meio-tempo, esta parte já não é a continuação dela.
    if (dados.salas.encerradas.at(-1).id === antes) {
      dados.salas = { ...dados.salas, encerradas: [...dados.salas.encerradas, ...encerradas], haMais };
      if (aba === 'salas') desenhar();
      if (!haMais) listas.encerradas.primeiroBotao(encerradas[0]?.id)?.focus(); // o botão usado some
    }
  } catch (erro) {
    escrever(elementos.erro, motivoDaFalha(erro));
  }
  buscandoMais = false;
  escrever(elementos['mais-encerradas'], 'Mostrar mais encerradas');
}

/** `campo`: o da lista na resposta; `parametro`: o de quantas pedir. */
async function mostrarMaisAnotacoes(lista, campo, parametro) {
  const jaNaTela = new Set(dados.conhecimento[campo].map(({ id }) => id));
  conhecimento.pedirMais(parametro);
  await consultar();
  if (!elementos[`mais-${lista}`].hidden) return;
  const nova = dados.conhecimento[campo].find(({ id }) => !jaNaTela.has(id));
  listas[lista].primeiroBotao(nova?.id)?.focus(); // o botão usado some
}

// Ações

/** Só o item da ação fica ocupado: encerrar uma sala pode levar dois minutos. `feito` recebe o que a operação devolver. */
async function agir(id, andamento, feito, operacao) {
  if (ocupados.has(id)) return;
  const origem = document.activeElement;
  ocupados.add(id);
  escrever(elementos.erro, '');
  escrever(elementos.andamento, andamento);
  desenhar();
  let falha = '';
  let resultado;
  try {
    resultado = await operacao();
  } catch (erro) {
    falha = motivoDaFalha(erro);
  }
  ocupados.delete(id);
  escrever(elementos.andamento, falha ? '' : feito(resultado));
  if (falha) escrever(elementos.erro, falha);
  await consultar();
  desenhar(); // a consulta pode ter dado lugar a outra
  // O botão usado perde o foco ao ser desabilitado, e pode ter sumido.
  if (document.activeElement !== document.body) return;
  if (origem?.isConnected && !origem.disabled) origem.focus({ preventScroll: true });
  if (document.activeElement !== document.body) return;
  const doItem = (LISTAS_DA_ABA[aba] ?? [aba]).map((nome) => listas[nome].tituloDe(id)).find((titulo) => titulo?.isConnected);
  if (doItem) doItem.focus({ preventScroll: true });
  else elementos[`titulo-${aba}`].focus();
}

let aoConfirmar;

function confirmar({ titulo, texto, botao, voltar = 'Cancelar' }, operacao) {
  aoConfirmar = operacao;
  escrever(elementos['confirmacao-titulo'], titulo);
  escrever(elementos['confirmacao-texto'], texto);
  escrever(elementos['confirmacao-voltar'], voltar);
  escrever(elementos['confirmacao-confirmar'], botao);
  elementos.confirmacao.returnValue = '';
  elementos.confirmacao.showModal();
}
elementos.confirmacao.addEventListener('close', () => {
  const operacao = aoConfirmar;
  aoConfirmar = undefined; // uma confirmação vale uma vez
  if (elementos.confirmacao.returnValue === 'confirmar') operacao?.();
});

function ativar(tipo, { id, nome }, ativo) {
  return agir(id, `${ativo ? 'Reativando' : 'Desativando'}: ${nome}…`, () => `${ativo ? 'Reativação' : 'Desativação'} concluída: ${nome}.`, () => (
    pedir('PATCH', `admin/${tipo}/${id}`, LIMITE_MS, { ativo })
  ));
}

function desativarProjeto(projeto) {
  confirmar({
    titulo: `Desativar ${projeto.nome}?`, botao: 'Desativar',
    texto: ['Ninguém abre sala nova neste projeto. As que já estão abertas continuam.', avisoDeDesativar(projeto)].filter(Boolean).join(' '),
  }, () => ativar('projetos', projeto, false));
}

function desativarPessoa(pessoa) {
  confirmar({
    titulo: `Desativar ${pessoa.nome}?`, texto: 'A pessoa sai da plataforma na hora e não consegue mais entrar. As salas dela não são encerradas.', botao: 'Desativar',
  }, () => ativar('usuarios', pessoa, false));
}

function confirmarEncerramento(sala) {
  const nome = nomeDaSala(sala);
  confirmar({ ...perguntaDoEncerramento(sala), botao: 'Encerrar' }, () => (
    agir(sala.id, `Encerrando a sala: ${nome}…`, (semCopia) => `Sala encerrada: ${nome}.${semCopia ? ' Não foi possível guardar uma cópia das alterações.' : ''}`,
      () => encerrarSala(sala.id))
  ));
}

async function copiar(comando) {
  escrever(elementos.erro, '');
  escrever(elementos.andamento, '');
  try {
    await navigator.clipboard.writeText(comando);
    escrever(elementos.andamento, 'Comando copiado.');
  } catch { // sem permissão, ou fora de um endereço seguro
    escrever(elementos.erro, 'Não foi possível copiar. Selecione o comando e copie-o.');
  }
}

// Formulários: o campo tem o id "formulário-campo", e o erro dele, "formulário-campo-erro"

const CAMPOS = {
  projeto: ['id', 'nome', 'repositorio', 'branch', 'github', 'anthropic', 'receita', 'modelo', 'tetoPorSalaUsd', 'tetoDoPreparoUsd', 'dadosFicticios', 'demonstracao'],
  pessoa: ['nome', 'email', 'papel', 'senha'],
  vinculos: [],
  senha: ['senhaAtual', 'senha'],
  teto: ['tetoUsd'],
  anotacao: ['texto', 'tecnologias', 'funcionou', 'naoFuncionou'],
  resposta: ['texto'],
};
const SEGREDOS_DE_TESTE = 'segredosDeTeste'; // são vários campos, que `segredos` lê
const segredos = criarSegredos({ lista: elementos['projeto-segredos'], novo: elementos['projeto-novo-segredo'] });
const SECRETOS = ['github', 'anthropic', 'senhaAtual', 'senha'];
let formulario; // o que está aberto: { nome, campos, enviar, feito, salvar, salvando, enviando }

for (const [nome, campos] of Object.entries(CAMPOS)) {
  const dialogo = elementos[nome];
  elementos[`${nome}-formulario`].addEventListener('submit', (evento) => {
    evento.preventDefault();
    enviarFormulario();
  });
  elementos[`${nome}-cancelar`].addEventListener('click', () => fecharFormulario(nome));
  dialogo.addEventListener('cancel', (evento) => { // a tecla Esc
    if (formulario?.enviando) evento.preventDefault();
  });
  dialogo.addEventListener('close', () => {
    if (dialogo.open) return; // já foi aberto de novo
    limparSegredos(nome, campos);
    if (nome === 'projeto') segredos.limpar();
    if (formulario?.nome === nome) formulario = undefined;
  });
}

function limparSegredos(nome, campos) {
  for (const campo of campos) if (SECRETOS.includes(campo)) elementos[`${nome}-${campo}`].value = '';
}

/** `campos`: os que este uso do formulário tem; os outros não são enviados. `enviar` recebe o que foi digitado. */
function abrirFormulario(nome, { titulo, valores = {}, campos = CAMPOS[nome], enviar, feito, salvar = 'Salvar', salvando = 'Salvando…' }) {
  formulario = { nome, campos, enviar, feito, salvar, salvando, enviando: false };
  if (titulo) escrever(elementos[`${nome}-titulo`], titulo);
  for (const campo of CAMPOS[nome]) elementos[`${nome}-${campo}`].value = valores[campo] ?? '';
  limparErros(nome);
  escrever(elementos[`${nome}-salvar`], salvar);
  elementos[nome].showModal();
}

/** Devolve se fechou: o que está sendo enviado fica até a resposta. */
function fecharFormulario(nome) {
  if (formulario?.enviando) return false;
  elementos[nome].close();
  return true;
}

const comErro = (nome, campos) => (nome === 'projeto' ? [...campos, SEGREDOS_DE_TESTE] : campos);

function limparErros(nome) {
  escrever(elementos[`${nome}-erro`], '');
  for (const campo of comErro(nome, CAMPOS[nome])) {
    escrever(elementos[`${nome}-${campo}-erro`], '');
    elementos[`${nome}-${campo}`].removeAttribute('aria-invalid');
  }
}

async function enviarFormulario() {
  const este = formulario;
  if (!este || este.enviando) return;
  const { nome, campos, enviar, feito } = este;
  este.enviando = true;
  limparErros(nome);
  escrever(elementos.erro, '');
  escrever(elementos.andamento, '');
  escrever(elementos[`${nome}-salvar`], este.salvando);
  let falha;
  let saiu;
  try {
    saiu = await enviar(Object.fromEntries(campos.map((campo) => [campo, elementos[`${nome}-${campo}`].value])));
  } catch (erro) {
    falha = erro;
  }
  este.enviando = false;
  const aberto = formulario === este; // o navegador deixa fechar à força, com dois Esc
  if (aberto) escrever(elementos[`${nome}-salvar`], este.salvar);
  if (falha) mostrarFalha(este, falha, aberto);
  else {
    if (aberto) elementos[nome].close();
    if (saiu === SAIU) return;
    escrever(elementos.andamento, [feito, ...(saiu?.avisos ?? [])].join(' '));
  }
  consultar();
}

const SAIU = Symbol('a sessão acabou, e a página vai para a entrada');

function mostrarFalha({ nome, campos }, erro, aberto) {
  const motivo = motivoDaFalha(erro);
  if (!aberto) return escrever(elementos.erro, motivo);
  const conhecidos = comErro(nome, campos);
  if (!conhecidos.includes(erro.campo)) return escrever(elementos[`${nome}-erro`], motivo);
  for (const problema of erro.problemas ?? [{ campo: erro.campo, erro: motivo }]) {
    if (!conhecidos.includes(problema.campo)) continue;
    escrever(elementos[`${nome}-${problema.campo}-erro`], problema.erro);
    elementos[`${nome}-${problema.campo}`].setAttribute('aria-invalid', 'true');
  }
  elementos[`${nome}-${erro.campo}`].focus(); // o leitor de tela lê o erro junto, pelo `aria-describedby`
}

let avisarDoPreparo; // no formulário aberto, com o teto e as chaves que estão nos campos
for (const campo of ['tetoDoPreparoUsd', 'github', 'anthropic']) elementos[`projeto-${campo}`].addEventListener('input', () => avisarDoPreparo());
const lerTetoDoPreparo = (texto) => (texto.trim() ? lerDolares(texto) : null); // vazio, o da plataforma

function abrirProjeto(projeto) {
  const { opcoes } = dados.projetos;
  const novo = !projeto;
  elementos['projeto-area-do-id'].hidden = !novo;
  elementos['projeto-github-repositorio'].hidden = novo;
  const doRepositorio = novo ? '' : dicaDoRepositorio(projeto);
  escrever(elementos['projeto-repositorio-imagem'], doRepositorio);
  elementos['projeto-repositorio-imagem'].hidden = !doRepositorio;
  escrever(elementos['projeto-github-dica'], novo ? '' : dicaDaChave(projeto.chaves.github));
  escrever(elementos['projeto-anthropic-dica'], novo ? '' : dicaDaChave(projeto.chaves.anthropic));
  preencherOpcoes(elementos['projeto-receita'], projeto?.receita ? opcoes.receitas : ['', ...opcoes.receitas], projeto?.receita);
  escrever(elementos['projeto-receita-dica'], projeto?.receitaEmUso?.origem === 'preparo'
    ? 'Está em uso a receita que o agente escreveu no preparo. Trocar este arquivo não muda as salas.'
    : 'Ela diz como montar a aplicação. Não é preciso escolher: no preparo, o agente escreve a dele, que passa a valer no lugar do arquivo.');
  const limites = limitesDoPreparo(opcoes);
  escrever(elementos['projeto-tetoDoPreparoUsd-dica'], `Vazio, vale o da plataforma: ${emDolares(limites.tetoUsd)}. Muda só os preparos que ainda vão começar.`);
  preencherOpcoes(elementos['projeto-modelo'], opcoes.modelos, projeto?.modelo);
  segredos.mostrar(projeto?.segredosDeTeste ?? []);
  const ler = (valores) => ({ ...valores, tetoPorSalaUsd: lerDolares(valores.tetoPorSalaUsd), tetoDoPreparoUsd: lerTetoDoPreparo(valores.tetoDoPreparoUsd) });
  const comSegredos = (dadosDoProjeto) => {
    const mudados = segredos.ler();
    return mudados ? { ...dadosDoProjeto, [SEGREDOS_DE_TESTE]: mudados } : dadosDoProjeto;
  };
  elementos['projeto-preparo'].hidden = !novo;
  avisarDoPreparo = () => {
    if (!novo) return;
    escrever(elementos['projeto-preparo'], avisoDoCadastro(lerTetoDoPreparo(elementos['projeto-tetoDoPreparoUsd'].value), limites));
    formulario.salvar = elementos['projeto-github'].value.trim() && elementos['projeto-anthropic'].value.trim() ? 'Cadastrar e preparar' : 'Cadastrar';
    if (!formulario.enviando) escrever(elementos['projeto-salvar'], formulario.salvar);
  };
  if (novo) {
    abrirFormulario('projeto', {
      titulo: 'Cadastrar projeto', valores: { modelo: opcoes.modelos[0] }, feito: 'Projeto cadastrado.',
      enviar: async (valores) => pedir('POST', 'admin/projetos', LIMITE_MS, comSegredos({ ...ler(valores), receita: valores.receita || undefined })),
    });
    return avisarDoPreparo();
  }
  const campos = CAMPOS.projeto.filter((campo) => campo !== 'id');
  const antes = Object.fromEntries(campos.map((campo) => [campo, SECRETOS.includes(campo) ? '' : projeto[campo] ?? '']));
  for (const teto of ['tetoPorSalaUsd', 'tetoDoPreparoUsd']) antes[teto] = String(antes[teto]).replace('.', ',');
  abrirFormulario('projeto', {
    titulo: `Editar ${projeto.nome}`, valores: antes, campos, feito: `Projeto atualizado: ${projeto.nome}.`,
    // Mesmo sem mudanças: salvar faz a plataforma conferir a chave de novo.
    enviar: (valores) => pedir('PATCH', `admin/projetos/${projeto.id}`, LIMITE_MS, comSegredos(mudancas(ler(antes), ler(valores)))),
  });
}

async function alterar(caminho, novos) {
  return Object.keys(novos).length > 0 ? pedir('PATCH', caminho, LIMITE_MS, novos) : undefined;
}

/** A atual entra na lista mesmo que a plataforma já não a ofereça: a edição de outro campo não pode trocá-la. */
function preencherOpcoes(selecao, opcoes, atual) {
  const todas = atual && !opcoes.includes(atual) ? [atual, ...opcoes] : opcoes;
  selecao.replaceChildren(...todas.map((valor) => {
    const opcao = document.createElement('option');
    opcao.value = valor;
    opcao.textContent = valor || 'Nenhum: o agente escreve a receita';
    return opcao;
  }));
}

function abrirPessoa(pessoa) {
  const nova = !pessoa;
  elementos['pessoa-area-do-email'].hidden = !nova;
  elementos['pessoa-area-da-senha'].hidden = !nova;
  elementos['pessoa-papel'].disabled = Boolean(pessoa?.voce);
  escrever(elementos['pessoa-papel-dica'], nova ? 'O administrador vê todas as salas e projetos, e esta página.'
    : pessoa.voce ? 'Ninguém muda o próprio papel. Peça a outro administrador.' : 'Se o papel mudar, a pessoa terá de entrar de novo.');
  if (nova) {
    return abrirFormulario('pessoa', {
      titulo: 'Cadastrar pessoa', valores: { papel: 'cliente' }, feito: 'Pessoa cadastrada.',
      enviar: (valores) => pedir('POST', 'admin/usuarios', LIMITE_MS, valores),
    });
  }
  const { id, nome, papel } = pessoa;
  abrirFormulario('pessoa', {
    titulo: `Editar ${nome}`, valores: { nome, papel }, campos: ['nome', 'papel'], feito: `Cadastro atualizado: ${nome}.`,
    enviar: (valores) => alterar(`admin/usuarios/${id}`, mudancas({ nome, papel }, valores)),
  });
}

function abrirSenha({ id, nome, voce }) {
  elementos['senha-area-da-atual'].hidden = !voce;
  escrever(elementos['senha-senha-dica'], `De 10 a 200 caracteres. ${voce ? 'Depois de salvar, entre de novo com ela.'
    : 'Ela não é mostrada depois: anote-a para passar à pessoa, que terá de entrar de novo.'}`);
  abrirFormulario('senha', {
    titulo: voce ? 'Trocar minha senha' : `Definir nova senha para ${nome}`, campos: voce ? CAMPOS.senha : ['senha'], feito: `Senha nova definida: ${nome}.`,
    async enviar(valores) {
      await pedir('PATCH', `admin/usuarios/${id}`, LIMITE_MS, valores);
      if (!voce) return;
      location.replace(enderecoDaEntrada(location));
      return SAIU;
    },
  });
}

function abrirVinculos(pessoa) {
  let atuais = pessoa.projetos;
  const caixas = dados.pessoas.projetos.map(({ id, nome, ativo }, i) => {
    const caixa = Object.assign(document.createElement('input'), { type: 'checkbox', id: `vinculo-${i}`, checked: atuais.includes(id) });
    const rotulo = Object.assign(document.createElement('label'), { htmlFor: caixa.id, textContent: ativo ? nome : `${nome} (desativado)` });
    const opcao = Object.assign(document.createElement('div'), { className: 'opcao' });
    opcao.append(caixa, rotulo);
    return { id, caixa, opcao };
  });
  elementos['vinculos-opcoes'].replaceChildren(...caixas.map(({ opcao }) => opcao));
  abrirFormulario('vinculos', {
    titulo: `Projetos de ${pessoa.nome}`, feito: `Projetos atualizados: ${pessoa.nome}.`,
    async enviar() {
      const marcados = caixas.filter(({ caixa }) => caixa.checked).map(({ id }) => id);
      for (const [metodo, id] of vinculosAMudar(atuais, marcados)) {
        await pedir(metodo, `admin/projetos/${id}/clientes/${pessoa.id}`, LIMITE_MS);
        atuais = metodo === 'PUT' ? [...atuais, id] : atuais.filter((outro) => outro !== id); // se um falhar, repete só o que falta
      }
    },
  });
}

function abrirTeto(sala) {
  const nome = nomeDaSala(sala);
  escrever(elementos['teto-sala'], `${nome}: ${emDolares(sala.gastoUsd)} de ${emDolares(sala.tetoUsd)}.`);
  abrirFormulario('teto', {
    feito: `Teto novo definido: ${nome}.`,
    enviar: ({ tetoUsd }) => pedir('PATCH', `admin/salas/${sala.id}`, LIMITE_MS, { tetoUsd: lerDolares(tetoUsd) }),
  });
}

// Conversa, só para ler

let conversa; // a que está aberta: { id, pessoa, estado, proxima, buscando }
elementos['conversa-mais'].addEventListener('click', buscarConversa);
elementos['conversa-fechar'].addEventListener('click', () => elementos.conversa.close());
elementos.conversa.addEventListener('close', () => {
  if (elementos.conversa.open) return; // já foi aberta de novo
  conversa = undefined;
  elementos['conversa-mensagens'].replaceChildren();
});

function abrirConversa(sala) {
  conversa = { id: sala.id, pessoa: sala.donoNome, estado: estadoInicial(), proxima: 0, buscando: false };
  escrever(elementos['conversa-titulo'], `Conversa: ${nomeDaSala(sala)}`);
  elementos['conversa-mensagens'].replaceChildren();
  elementos['conversa-mensagens'].hidden = true;
  elementos['conversa-mais'].hidden = true;
  elementos.conversa.showModal();
  buscarConversa();
}

async function buscarConversa() {
  const esta = conversa;
  if (!esta || esta.buscando) return;
  esta.buscando = true;
  escrever(elementos['recado-conversa'], 'Buscando a conversa…');
  let recado = '';
  try {
    const { eventos, proxima } = await pedir('GET', `admin/salas/${esta.id}/conversa?desde=${esta.proxima}`, LIMITE_MS);
    if (esta !== conversa) return;
    const jaNaTela = esta.estado.mensagens.length;
    esta.estado = eventos.reduce(reduzir, esta.estado);
    esta.proxima = proxima;
    elementos['conversa-mensagens'].append(...esta.estado.mensagens.slice(jaNaTela).map((mensagem) => criarMensagem(mensagem, esta.pessoa)));
    if (esta.estado.mensagens.length === 0 && proxima === undefined) recado = 'Nenhuma conversa nesta sala.';
  } catch (erro) {
    if (esta !== conversa) return;
    recado = motivoDaFalha(erro);
  }
  esta.buscando = false;
  escrever(elementos['recado-conversa'], recado);
  elementos['conversa-mensagens'].hidden = esta.estado.mensagens.length === 0;
  const comFoco = document.activeElement === elementos['conversa-mais'];
  elementos['conversa-mais'].hidden = esta.proxima === undefined;
  if (comFoco && elementos['conversa-mais'].hidden) elementos['conversa-mensagens'].focus({ preventScroll: true });
}
