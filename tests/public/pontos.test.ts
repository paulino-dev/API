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
  expect(linhas().map((linha) => marca(linha).checked)).toEqual([false, false, true, true]);
  expect(elemento('aviso-da-equipe').textContent).toContain('A equipe analisa cada solicitação');
  elemento('enviar-pontos').emitir('click');
  expect([elemento('titulo-da-pergunta').textContent, elemento('texto-da-pergunta').textContent])
    .toEqual(['Enviar 2 pontos para a equipe?', elemento('aviso-da-equipe').textContent]);
  await responder('voltar');
  expect(enviados()).toEqual([]);
  elemento('enviar-pontos').emitir('click');
  await mudar({ foraDaLista: [{ mudanca: 9, resumo: 'De outra aba' }] }); // depois do que a pessoa viu
  await responder('confirmar');
  expect(enviados()).toEqual([['enviar', { numeros: [3, 4], revisao: 6 }]]);
  expect(elemento('dica-da-revisao').textContent).toBe('2 pontos na fila para a equipe.');
});

it('a recusa aparece, a lista nova vem junto, e nada fica travado', async () => {
  const { elemento, respostas, responder, lista, linhas } = await abrir([ponto(1)]);
  elemento('revisar').emitir('click');
  respostas[`POST sala/pontos/enviar?sala=${ID}`] = { status: 409, dados: { erro: 'A lista mudou. Confira de novo antes de enviar.' } };
  elemento('enviar-pontos').emitir('click');
  lista.pontos = [ponto(1), ponto(2)];
  await responder('confirmar');
  expect(elemento('erro-da-revisao').textContent).toBe('A lista mudou. Confira de novo antes de enviar.');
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
  await mudar({ pontos: [ponto(1), ponto(2, { descricao: 'Do agente' }), ponto(3)] });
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

it('com o agente trabalhando dá para ler, marcar e cancelar um envio, e mais nada', async () => {
  const { elemento, linhas, enviados } = await abrir([ponto(1), ponto(2, { situacao: 'na-fila' })], { foraDaLista: [{ mudanca: 7, resumo: 'Menu azul' }] });
  elemento('revisar').emitir('click');
  chat.trabalha = true;
  chat.avisos.aoMudarAndamento();
  const parados = () => [botao(linhas()[0]!, 'Editar'), botao(linhas()[0]!, 'Remover'), botao(elemento('lista-de-fora'), 'Incluir'), elemento('enviar-pontos')].map(({ disabled }) => disabled);
  expect(parados()).toEqual([true, true, true, true]);
  expect(elemento('dica-da-revisao').textContent).toMatch(/^O agente está trabalhando\./);
  botao(elemento('lista-de-enviados'), 'Cancelar envio').emitir('click');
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
  botao(elemento('lista-de-fora'), 'Incluir').emitir('click');
  await passar();
  expect([elemento('fora').hidden, documento.activeElement]).toEqual([true, achar(linhas()[1]!, ({ nome }) => nome === 'h3')]);
  botao(linhas()[0]!, 'Remover').emitir('click');
  expect(elemento('titulo-da-pergunta').textContent).toBe('Remover "Ponto 1"?');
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
    botao(elemento('lista-de-enviados'), 'Cancelar envio'), elemento('enviar-pontos'), elemento('aviso-da-equipe'),
  ];
  expect(escondidos.map(({ hidden }) => hidden)).toEqual(Array(6).fill(true));
  elemento('encerrar').emitir('click');
  expect([elemento('pendencias').textContent, elemento('revisar-antes').hidden]).toEqual(['Há 2 pontos não enviados.', true]);
});

it('ao encerrar, também na sala pausada, diz quantos faltam e leva à revisão; sem nenhum, não diz nada', async () => {
  const { elemento, mudar, pedidos } = await abrir([ponto(1)], { foraDaLista: [{ mudanca: 7, resumo: 'Menu azul' }], estado: 'pausada' });
  elemento('encerrar').emitir('click');
  expect([elemento('pendencias').hidden, elemento('pendencias').textContent, elemento('revisar-antes').hidden]).toEqual([false, 'Há 2 pontos não enviados.', false]);
  elemento('confirmacao').returnValue = 'revisar';
  elemento('confirmacao').close();
  await passar();
  expect([elemento('revisao').open, pedidos.some((pedido) => pedido.startsWith('DELETE'))]).toEqual([true, false]);
  await mudar({ pontos: [ponto(1, { situacao: 'enviado' })], foraDaLista: [] });
  expect([elemento('pendencias').hidden, elemento('revisar-antes').hidden]).toEqual([true, true]);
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
  const textos = [html.replace(/<[^>]*>/g, ' '), ...['pontos.js', 'pontos-estado.js'].flatMap((nome) => lerPublico(nome).replace(/\/\*[^]*?\*\/|\/\/.*/g, '').match(/'[^'\n]*'|`[^`]*`/g) ?? [])];
  expect(textos.filter((texto) => /\b(issues?|commits?|branch|github)\b/i.test(texto))).toEqual([]);
});
