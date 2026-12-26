import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { ListaDePontos, PontoNaTela } from '../../src/pontos/pontos.js';
import { lerPublico, montarPagina, type NoFalso } from '../apoio/pagina-falsa.js';

// A conversa, sem ligação: os testes dizem quando o agente trabalha e quando a lista muda.
const chat = vi.hoisted(() => ({ trabalha: false, avisos: {} as { aoMudarPontos(): void; aoMudarAndamento(): void } }));
vi.mock('../../public/chat.js', () => ({
  criarChat: (avisos: typeof chat.avisos) => {
    chat.avisos = avisos;
    return { acompanhar() {}, desenhar() {}, aviso: () => '', trabalhando: () => chat.trabalha };
  },
}));

beforeEach(() => {
  vi.resetModules();
  vi.useFakeTimers();
  chat.trabalha = false;
});
afterEach(async () => {
  await passar(); // a consulta que o último passo começou ainda usa a página
  vi.useRealTimers();
  vi.unstubAllGlobals();
});
const { setImmediate: respirar } = globalThis; // o de verdade: ler o corpo de uma resposta pode passar da vez
const passar = async (ms = 0) => {
  await vi.advanceTimersByTimeAsync(ms);
  for (let vez = 0; vez < 5; vez++) await new Promise((seguir) => respirar(seguir));
};

const ID = '0a1b2c3d';
const LISTA = `GET sala/pontos?sala=${ID}`;
const ponto = (numero: number, campos: Partial<PontoNaTela> = {}): PontoNaTela => (
  { numero, titulo: `Ponto ${numero}`, descricao: 'O que muda.', frase: 'preciso disso', situacao: 'rascunho', ...campos });
type Resposta = { status?: number; dados?: unknown };

async function abrir(pontos: PontoNaTela[] = [], { foraDaLista = [] as ListaDePontos['foraDaLista'], podeMexer = true, estado = 'pronta' } = {}) {
  const lista = { revisao: 5, pontos, foraDaLista, podeMexer };
  const sala = { id: ID, projetoId: 'demo', projetoNome: 'Demo', estado, temposMs: {}, ativa: true };
  const respostas: Record<string, Resposta> = {};
  const pagina = montarPagina(lerPublico('sala.html'), (caminho, metodo) => respostas[`${metodo} ${caminho}`]
    ?? (caminho === `sala/pontos?sala=${ID}` ? { dados: structuredClone(lista) } : caminho === `sala?sala=${ID}` ? { dados: sala } : { status: 204 }), `?sala=${ID}`);
  await import('../../public/sala.js');
  await passar();
  const { elemento, pedidos, corpos } = pagina;
  const mudar = async (campos: Partial<typeof lista>) => {
    Object.assign(lista, campos, { revisao: lista.revisao + 1 });
    chat.avisos.aoMudarPontos();
    await passar();
  };
  const linhas = () => elemento('rascunhos').children;
  const responder = async (valor: string) => {
    elemento('pergunta-dos-pontos').returnValue = valor;
    elemento('pergunta-dos-pontos').close();
    await passar();
  };
  const enviados = () => pedidos.flatMap((pedido, i) => (pedido.startsWith('POST sala/pontos/') ? [[pedido.slice(17).replace(/\?.*/, ''), corpos[i]]] : []));
  return { ...pagina, lista, sala, respostas, mudar, linhas, responder, enviados };
}

/** O primeiro, de cima a baixo, que servir. */
function achar(no: NoFalso, serve: (no: NoFalso) => boolean): NoFalso {
  const buscar = (atual: NoFalso): NoFalso | undefined => (serve(atual) ? atual : atual.filhos.map(buscar).find(Boolean));
  return buscar(no) ?? expect.unreachable('não está na página');
}
const botao = (no: NoFalso, texto: string) => achar(no, ({ nome, textContent }) => nome === 'button' && textContent === texto);
const campo = (no: NoFalso, nome: string) => achar(no, (outro) => outro.nome === nome);
const marca = (no: NoFalso) => achar(no, ({ type }) => type === 'checkbox');

it('a linha acompanha a lista, e a revisão abre com ela de novo da plataforma', async () => {
  const { elemento, mudar, pedidos, linhas } = await abrir();
  expect(elemento('linha-dos-pontos').hidden).toBe(true);
  await mudar({ pontos: [ponto(1), ponto(2)] });
  expect([elemento('linha-dos-pontos').hidden, elemento('texto-dos-pontos').textContent]).toEqual([false, 'Pontos definidos (2)']);
  expect(elemento('novidades-dos-pontos').textContent).toBe('Novo na lista: Ponto 1. Novo na lista: Ponto 2.');
  const antes = pedidos.length;
  elemento('revisar').emitir('click');
  await passar();
  expect([elemento('revisao').open, linhas().length, pedidos.slice(antes)]).toEqual([true, 2, [LISTA]]);
});

it('envia os marcados, com a revisão que a pessoa viu, só depois de confirmar com o aviso à vista', async () => {
  const { elemento, linhas, enviados, responder, mudar } = await abrir([ponto(1), ponto(2, { desfeito: 'tudo' }), ponto(3)]);
  elemento('revisar').emitir('click');
  expect(elemento('enviar-pontos').textContent).toBe('Enviar 2 pontos');
  marca(linhas()[0]!).checked = false;
  marca(linhas()[0]!).emitir('change');
  await mudar({ pontos: [ponto(1, { titulo: 'Outro' }), ponto(2, { desfeito: 'tudo' }), ponto(3), ponto(4)] });
  elemento('ja-conferi').emitir('click');
  expect(linhas().map((linha) => marca(linha).checked)).toEqual([false, false, true, true]);
  expect(elemento('aviso-da-equipe').textContent).toContain('A equipe analisa cada solicitação');
  elemento('enviar-pontos').emitir('click');
  expect([elemento('titulo-da-pergunta').textContent, elemento('texto-da-pergunta').textContent])
    .toEqual(['Enviar 2 pontos para a equipe?', elemento('aviso-da-equipe').textContent]);
  expect(elemento('itens-da-pergunta').children.map(({ textContent }) => textContent)).toEqual(['3. Ponto 3', '4. Ponto 4']);
  await responder('voltar');
  expect(enviados()).toEqual([]);
  elemento('enviar-pontos').emitir('click');
  await responder('confirmar');
  expect(enviados()).toEqual([['enviar', { numeros: [3, 4], revisao: 6 }]]);
  expect(elemento('dica-da-revisao').textContent).toBe('2 pontos na fila para a equipe.');
});

it('a lista que muda com a revisão aberta só pode ser enviada depois de a pessoa dizer que conferiu', async () => {
  const { elemento, linhas, enviados, responder, mudar, documento } = await abrir([ponto(1), ponto(2), ponto(3, { situacao: 'na-fila' })]);
  const sinais = () => linhas().map((linha) => achar(linha, ({ className }) => className === 'novidade').textContent);
  await mudar({ pontos: [ponto(1), ponto(2), ponto(3, { situacao: 'na-fila' }), ponto(4)] }); // fechada: ao abrir, ela lê a de agora
  elemento('revisar').emitir('click');
  await passar();
  expect([elemento('conferir').hidden, elemento('enviar-pontos').disabled]).toEqual([true, false]);
  await mudar({ pontos: [ponto(1), ponto(2), ponto(3, { situacao: 'enviado' }), ponto(4)] });
  expect(elemento('conferir').hidden).toBe(true); // só a situação de um já encaminhado

  elemento('enviar-pontos').focus();
  elemento('enviar-pontos').emitir('click');
  await mudar({ pontos: [ponto(1, { descricao: 'Outra.' }), ponto(2), ponto(4), ponto(5)] });
  expect(documento.activeElement).toBe(elemento('ja-conferi')); // o de enviar se desligou, e o foco iria com ele
  expect(elemento('pergunta-dos-pontos').open).toBe(false); // ela perguntava sobre outra lista
  expect([elemento('conferir').hidden, elemento('texto-de-conferir').textContent, elemento('enviar-pontos').disabled])
    .toEqual([false, 'A lista mudou. Confira de novo antes de enviar.', true]);
  expect(sinais()).toEqual(['Mudou agora', '', '', 'Novo na lista']);
  expect(elemento('novidades-da-revisao').textContent).toMatch(/^A lista mudou\. Confira de novo antes de enviar\. Mudou: Ponto 1\./);
  elemento('enviar-pontos').emitir('click');
  expect([elemento('pergunta-dos-pontos').open, enviados()]).toEqual([false, []]);

  elemento('ja-conferi').emitir('click');
  expect([elemento('conferir').hidden, elemento('enviar-pontos').disabled, sinais()]).toEqual([true, false, ['', '', '', '']]);
  elemento('enviar-pontos').emitir('click');
  await responder('confirmar');
  expect(enviados()).toEqual([['enviar', { numeros: [1, 2, 4, 5], revisao: 8 }]]);
});

it('o que mudou sem deixar marca na lista é dito no próprio aviso, e se acumula até a pessoa conferir', async () => {
  const fora = (mudanca: number) => ({ mudanca, resumo: `Mudança ${mudanca}` });
  const { elemento, mudar } = await abrir([ponto(1), ponto(2), ponto(3)], { foraDaLista: [fora(7)] });
  const aviso = () => elemento('texto-de-conferir').textContent;
  const PEDIDO = 'A lista mudou. Confira de novo antes de enviar.';
  elemento('revisar').emitir('click');
  await passar();
  await mudar({ pontos: [ponto(1, { descricao: 'Outra.' }), ponto(2), ponto(3)] });
  expect(aviso()).toBe(PEDIDO); // a marca no ponto já diz
  await mudar({ pontos: [ponto(1, { descricao: 'Outra.' }), ponto(3)] });
  expect(aviso()).toBe(`${PEDIDO} Saiu da lista: Ponto 2.`);
  await mudar({ foraDaLista: [fora(7), fora(8)] });
  expect(aviso()).toBe(`${PEDIDO} Saiu da lista: Ponto 2. Fora da lista: Mudança 8.`);
  elemento('ja-conferi').emitir('click');
  await mudar({ pontos: [ponto(1), ponto(3)], foraDaLista: [fora(7), fora(8), fora(9)] });
  expect(aviso()).toBe(`${PEDIDO} Fora da lista: Mudança 9.`); // a marca do ponto não diz isso
  await mudar({ pontos: [ponto(1, { titulo: 'Outro' }), ponto(3)], foraDaLista: [fora(7), fora(8)] });
  expect(aviso()).toBe(`${PEDIDO} Fora da lista: Mudança 9. Saiu das mudanças fora da lista: Mudança 9.`);
  elemento('ja-conferi').emitir('click');
  await mudar({ foraDaLista: [fora(8)] });
  expect(aviso()).toBe(`${PEDIDO} Saiu das mudanças fora da lista: Mudança 7.`);
  expect(elemento('novidades-da-revisao').textContent).toBe(aviso());
});

it('o que a própria pessoa fez não pede conferência, mesmo que o aviso chegue antes da resposta', async () => {
  const { elemento, linhas, lista } = await abrir([ponto(1), ponto(2)]);
  elemento('revisar').emitir('click');
  await passar();
  botao(linhas()[0]!, 'Remover').emitir('click');
  elemento('pergunta-dos-pontos').returnValue = 'confirmar';
  elemento('pergunta-dos-pontos').close();
  Object.assign(lista, { pontos: [ponto(2)], revisao: 6 });
  chat.avisos.aoMudarPontos();
  await passar();
  expect([linhas().length, elemento('conferir').hidden, elemento('enviar-pontos').disabled]).toEqual([1, true, false]);
});

it('a recusa aparece, a lista nova vem junto, e nada fica travado', async () => {
  const { elemento, respostas, responder, lista, linhas } = await abrir([ponto(1)]);
  elemento('revisar').emitir('click');
  respostas[`POST sala/pontos/enviar?sala=${ID}`] = { status: 409, dados: { erro: 'A lista mudou. Confira de novo antes de enviar.' } };
  elemento('enviar-pontos').emitir('click');
  lista.pontos = [ponto(1), ponto(2)];
  await responder('confirmar');
  expect([elemento('conferir').hidden, elemento('erro-da-revisao').textContent]).toEqual([false, '']); // o mesmo aviso, uma vez só
  elemento('ja-conferi').emitir('click');
  expect([linhas().length, elemento('enviar-pontos').textContent, elemento('enviar-pontos').disabled]).toEqual([2, 'Enviar 2 pontos', false]);
});

it('a atualização da lista não apaga o que a pessoa está digitando, nem se o ponto sair dela', async () => {
  const { elemento, linhas, mudar, enviados, documento } = await abrir([ponto(1), ponto(2)]);
  elemento('revisar').emitir('click');
  const linha = linhas()[1]!;
  botao(linha, 'Editar').emitir('click');
  const descricao = campo(linha, 'textarea');
  expect([documento.activeElement, descricao.value]).toEqual([campo(achar(linha, ({ nome }) => nome === 'form'), 'input'), 'O que muda.']);
  descricao.value = 'O que eu escrevi';
  descricao.focus();
  expect([elemento('enviar-pontos').disabled, elemento('dica-da-revisao').textContent]).toEqual([true, 'Salve ou cancele a edição antes de enviar.']);
  await mudar({ pontos: [ponto(1), ponto(2), ponto(3)] });
  await mudar({ pontos: [ponto(3)] });
  expect(linhas().map((outra) => outra === linha)).toEqual([true, false]);
  expect([descricao.value, documento.activeElement === descricao]).toEqual(['O que eu escrevi', true]);
  botao(linha, 'Salvar').emitir('click');
  await passar();
  expect(enviados()).toEqual([['editar', { numero: 2, descricao: 'O que eu escrevi', revisao: 7 }]]);
});

it('o erro da edição fica junto do campo, com o texto; salvo, o foco volta a "Editar"', async () => {
  const { elemento, linhas, respostas, documento } = await abrir([ponto(1, { titulo: 'x'.repeat(110) })]);
  elemento('revisar').emitir('click');
  const linha = linhas()[0]!;
  botao(linha, 'Editar').emitir('click');
  expect(achar(linha, ({ id }) => id === 'titulo-do-ponto-1-conta').textContent).toBe('Ainda cabem 10 caracteres.');
  const titulo = campo(achar(linha, ({ nome }) => nome === 'form'), 'input');
  titulo.value = 'x'.repeat(121);
  titulo.emitir('input');
  expect(achar(linha, ({ id }) => id === 'titulo-do-ponto-1-conta').textContent).toBe('Passou 1 caractere do limite de 120.');
  const rota = `POST sala/pontos/editar?sala=${ID}`;
  respostas[rota] = { status: 400, dados: { erro: 'O título é longo demais.', campo: 'titulo' } };
  botao(linha, 'Salvar').emitir('click');
  await passar();
  expect(achar(linha, ({ id }) => id === 'titulo-do-ponto-1-erro').textContent).toBe('O título é longo demais.');
  expect([titulo.value.length, titulo.hasAttribute('aria-invalid'), documento.activeElement === titulo, elemento('erro-da-revisao').textContent]).toEqual([121, true, true, '']);
  delete respostas[rota];
  titulo.value = 'Bom';
  documento.activeElement = documento.body; // o botão foi desabilitado
  botao(linha, 'Salvar').emitir('click');
  await passar();
  expect([achar(linha, ({ nome }) => nome === 'form').hidden, documento.activeElement === botao(linha, 'Editar')]).toEqual([true, true]);
});

it('salvar por cima do que outra pessoa mudou pede confirmação, mostra o texto de agora e não perde nada', async () => {
  const { elemento, linhas, mudar, enviados } = await abrir([ponto(1)]);
  elemento('revisar').emitir('click');
  const linha = linhas()[0]!;
  const conflito = () => achar(linha, ({ className }) => className === 'conflito');
  botao(linha, 'Editar').emitir('click');
  const formulario = achar(linha, ({ nome }) => nome === 'form');
  const [titulo, descricao] = [campo(formulario, 'input'), campo(formulario, 'textarea')];
  descricao.value = 'A minha';
  await mudar({ pontos: [ponto(1, { titulo: 'Título de outra aba', descricao: 'De outra aba' })] });
  expect(conflito().hidden).toBe(true);
  botao(linha, 'Salvar').emitir('click');
  await passar();
  expect([enviados(), conflito().hidden, descricao.value]).toEqual([[], false, 'A minha']);
  expect(titulo.value).toBe('Título de outra aba'); // nele, a pessoa não tinha mexido
  expect(conflito().children.map(({ textContent }) => textContent)).toEqual([
    'Este ponto mudou enquanto você editava. Agora ele diz:', 'Título de outra aba', 'De outra aba', 'Se você salvar, vale o que está nos campos acima.',
  ]);
  botao(linha, 'Salvar o meu texto').emitir('click');
  await passar();
  expect(enviados()).toEqual([['editar', { numero: 1, descricao: 'A minha', revisao: 6 }]]);
});

it('com o agente trabalhando dá para ler, marcar e cancelar um envio, e mais nada', async () => {
  const { elemento, linhas, enviados } = await abrir([ponto(1), ponto(2, { situacao: 'na-fila' })], { foraDaLista: [{ mudanca: 7, resumo: 'Menu azul' }] });
  elemento('revisar').emitir('click');
  chat.trabalha = true;
  chat.avisos.aoMudarAndamento();
  const parados = () => [botao(linhas()[0]!, 'Editar'), botao(linhas()[0]!, 'Remover'), botao(elemento('lista-de-fora'), 'Incluir'), elemento('enviar-pontos')].map(({ disabled }) => disabled);
  expect(parados()).toEqual([true, true, true, true]);
  expect(elemento('dica-da-revisao').textContent).toMatch(/^O agente está trabalhando\./);
  botao(elemento('lista-de-encaminhados'), 'Cancelar envio').emitir('click');
  await passar();
  expect(enviados()).toEqual([['cancelar', { numero: 2 }]]);
  chat.trabalha = false;
  chat.avisos.aoMudarAndamento();
  expect(parados()).toEqual([false, false, false, false]);
});

it('inclui uma mudança fora da lista e remove um ponto, este depois de confirmar', async () => {
  const { elemento, linhas, enviados, responder, lista, documento } = await abrir([ponto(1)], { foraDaLista: [{ mudanca: 7, resumo: 'Menu azul' }] });
  elemento('revisar').emitir('click');
  await passar();
  Object.assign(lista, { pontos: [ponto(1), ponto(2, { titulo: 'Menu azul' })], foraDaLista: [] });
  const incluir = botao(elemento('lista-de-fora'), 'Incluir');
  incluir.emitir('click');
  expect([incluir.textContent, elemento('dica-da-revisao').textContent]).toEqual(['Incluindo…', 'Incluindo…']);
  await passar();
  expect([elemento('fora').hidden, documento.activeElement]).toEqual([true, achar(linhas()[1]!, ({ nome }) => nome === 'h3')]);
  botao(linhas()[0]!, 'Remover').emitir('click');
  expect(elemento('titulo-da-pergunta').textContent).toBe('Remover “Ponto 1”?');
  await responder('confirmar');
  expect(enviados()).toEqual([['incluir', { mudanca: 7, revisao: 5 }], ['remover', { numero: 1, revisao: 5 }]]);
});

it('quem não abriu a sala lê, sem nenhuma ação', async () => {
  const { elemento, linhas } = await abrir([ponto(1), ponto(2, { situacao: 'na-fila' })], { podeMexer: false, foraDaLista: [{ mudanca: 7, resumo: 'Menu azul' }] });
  expect(elemento('revisar').textContent).toBe('Ver pontos');
  elemento('revisar').emitir('click');
  expect(achar(linhas()[0]!, ({ className }) => className === 'frase').textContent).toBe('O cliente disse: “preciso disso”');
  const escondidos = [
    marca(linhas()[0]!), botao(linhas()[0]!, 'Editar').pai as NoFalso, botao(elemento('lista-de-fora'), 'Incluir'),
    botao(elemento('lista-de-encaminhados'), 'Cancelar envio'), elemento('enviar-pontos'), elemento('aviso-da-equipe'),
  ];
  expect(escondidos.map(({ hidden }) => hidden)).toEqual(Array(6).fill(true));
  elemento('encerrar').emitir('click');
  expect([elemento('pendencias').textContent, elemento('revisar-antes').hidden]).toEqual(['Há 1 ponto não enviado e 1 mudança fora da lista.', true]);
});

it('ao encerrar, também na sala pausada, diz quantos faltam e leva à revisão; sem nenhum, não diz nada', async () => {
  const { elemento, mudar, pedidos } = await abrir([ponto(1)], { foraDaLista: [{ mudanca: 7, resumo: 'Menu azul' }], estado: 'pausada' });
  elemento('encerrar').emitir('click');
  expect([elemento('pendencias').hidden, elemento('pendencias').textContent, elemento('revisar-antes').hidden]).toEqual([false, 'Há 1 ponto não enviado e 1 mudança fora da lista.', false]);
  expect([elemento('revisar-antes').className, elemento('confirmar-encerramento').className]).toEqual(['principal', '']);
  elemento('confirmacao').returnValue = 'revisar';
  elemento('confirmacao').close();
  await passar();
  expect([elemento('revisao').open, pedidos.some((pedido) => pedido.startsWith('DELETE'))]).toEqual([true, false]);
  await mudar({ pontos: [ponto(1, { situacao: 'enviado' })], foraDaLista: [] });
  expect([elemento('pendencias').hidden, elemento('revisar-antes').hidden, elemento('confirmar-encerramento').className]).toEqual([true, true, 'principal']);
});

it.each(['pausada', 'desligada'])('na sala %s, a linha fica fora da conversa, e dá para cancelar um envio', async (estado) => {
  const { elemento, enviados } = await abrir([ponto(1, { situacao: 'na-fila' })], { estado });
  expect([elemento('chat').hidden, elemento('pontos-no-painel').hidden, elemento('pontos-no-painel').contains(elemento('linha-dos-pontos'))]).toEqual([true, false, true]);
  expect([elemento('linha-dos-pontos').hidden, elemento('revisar').textContent]).toEqual([false, 'Ver pontos']);
  elemento('revisar').emitir('click');
  botao(elemento('lista-de-encaminhados'), 'Cancelar envio').emitir('click');
  await passar();
  expect(enviados()).toEqual([['cancelar', { numero: 1 }]]);
});

it('a linha volta para a conversa quando a sala volta', async () => {
  const { elemento, sala } = await abrir([ponto(1)], { estado: 'pausada' });
  sala.estado = 'pronta';
  await passar(5000);
  expect([elemento('pontos-no-painel').hidden, elemento('pontos-na-conversa').contains(elemento('linha-dos-pontos'))]).toEqual([true, true]);
});

it('o que não pôde ser enviado fica num grupo próprio', async () => {
  const { elemento } = await abrir([ponto(1, { situacao: 'enviado' }), ponto(2, { situacao: 'impossivel' })]);
  const textos = (lista: string) => elemento(lista).children.map((linha) => campo(linha, 'p').textContent);
  expect([elemento('encaminhados').hidden, textos('lista-de-encaminhados')]).toEqual([false, ['1. Ponto 1 — enviado']]);
  expect([elemento('falhos').hidden, textos('lista-de-falhos')]).toEqual([false, ['2. Ponto 2 — não foi possível enviar; fale com a equipe']]);
});

it('a consulta que falha é repetida, e a tela fica com o que tinha', async () => {
  const { elemento, respostas, linhas, mudar } = await abrir([ponto(1)]);
  respostas[LISTA] = { status: 503, dados: { erro: 'Sem banco.' } };
  await mudar({ pontos: [ponto(1), ponto(2)] });
  expect([linhas().length, elemento('dica-da-revisao').textContent]).toEqual([1, 'Não foi possível buscar os pontos. Tentando de novo…']);
  delete respostas[LISTA];
  await passar(5000);
  expect([linhas().length, elemento('dica-da-revisao').textContent]).toEqual([2, '']);
});

it('a sessão que entrou em outra sala fecha a revisão, e o que foi digitado continua na volta', async () => {
  const { elemento, linhas, sala } = await abrir([ponto(1)]);
  elemento('revisar').emitir('click');
  botao(linhas()[0]!, 'Editar').emitir('click');
  campo(linhas()[0]!, 'textarea').value = 'Pela metade';
  sala.ativa = false;
  await passar(5000);
  expect(elemento('revisao').open).toBe(false);
  sala.ativa = true;
  await passar(5000);
  elemento('revisar').emitir('click');
  await passar();
  expect(campo(linhas()[0]!, 'textarea').value).toBe('Pela metade');
});

it('nenhum texto da revisão fala em termos técnicos', () => {
  const html = lerPublico('sala.html').split('<dialog class="revisao"')[1]!;
  const textos = [html.replace(/<[^>]*>/g, ' '), ...['pontos.js', 'pontos-estado.js', 'pontos-imagens.js', 'partes.js'].flatMap((nome) => lerPublico(nome).replace(/\/\*[^]*?\*\/|\/\/.*/g, '').match(/'[^'\n]*'|`[^`]*`/g) ?? [])];
  expect(textos.filter((texto) => /\b(issues?|commits?|branch|github)\b/i.test(texto))).toEqual([]);
});
