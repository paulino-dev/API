import { rmSync } from 'node:fs';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { OperacaoDePonto } from '../../agente/src/protocolo.ts';
import { lerPontosDoPedido } from '../../agente/src/pontos.ts';
import { abrirBanco, type Banco } from '../../src/banco/banco.js';
import { ErroDePonto, Pontos, ultimaNaBranch } from '../../src/pontos/pontos.js';
import { criarEsquemaDeTeste, type EsquemaDeTeste } from '../apoio/banco-de-teste.js';
import { CHAVES_INVENTADAS } from '../apoio/chaves-inventadas.js';
import { criarRaizDeTeste } from '../apoio/projeto-de-teste.js';
import { commit, criarSala, desfeita, mudanca, registrar, SALA, tela } from '../apoio/sala-com-pontos.js';

vi.setConfig({ testTimeout: 30_000, hookTimeout: 30_000 });

const SEGREDO = 'valor-secreto-da-loja-91';
const CHAVE = CHAVES_INVENTADAS[0]![1];
let raiz: string;
let esquema: EsquemaDeTeste | undefined;
let banco: Banco;
let pontos: Pontos;
beforeAll(async () => {
  raiz = criarRaizDeTeste();
  esquema = await criarEsquemaDeTeste();
  banco = await abrirBanco(esquema.url);
});
afterAll(async () => {
  await banco?.fechar();
  await esquema?.apagar();
  rmSync(raiz, { recursive: true, force: true });
});
beforeEach(async () => {
  const projetos = await criarSala(banco, raiz);
  pontos = new Pontos(banco, {
    comSegredos: async (...argumentos) => ({ ...(await projetos.comSegredos(...argumentos)), segredos: [SEGREDO] }),
  });
});

const receber = (...operacoes: unknown[]) => pontos.receber(SALA, operacoes as OperacaoDePonto[]);
const lista = () => pontos.daSala(SALA);
const ponto = async (numero = 1) => (await lista()).pontos.find((item) => item.numero === numero);
const revisao = async () => (await lista()).revisao;
const cursor = async () => (await banco.consultar<{ n: number }>('SELECT ultima_operacao AS n FROM salas'))[0]!.n;
const mudarEstado = (estado: string, numero = 1) => banco.consultar('UPDATE pontos SET estado = $2 WHERE numero = $1', [numero, estado]);
const enviar = async (...numeros: number[]) => pontos.enviar(SALA, numeros, await revisao());
const erro = (status: number, mensagem: string | RegExp = /./) => expect.objectContaining({
  status, message: typeof mensagem === 'string' ? mensagem : expect.stringMatching(mensagem),
});
const MUDOU = erro(409, 'A lista mudou. Confira de novo.');
const MUDOU_ANTES_DO_ENVIO = erro(409, 'A lista mudou. Confira de novo antes de enviar.');

describe('receber', () => {
  it('as operações mudam a lista e o cursor juntos, e repeti-las não muda nada', async () => {
    const operacoes = [
      mudanca(1, 1), mudanca(2, 2, { pedidoDe: 'Bia' }), registrar(3, 1, { mudancas: [1], tela: '/clientes', simulado: 'o envio', fraseDe: 'Bia' }),
      registrar(4, 2), { n: 5, tipo: 'alterar', numero: 1, conteudo: { titulo: 'Outro título' } }, { n: 6, tipo: 'remover', numero: 2 },
    ];
    expect(await receber(...operacoes)).toMatchObject({ recusadas: [] });
    const depois = await lista();
    expect(depois).toEqual({
      revisao: 1, foraDaLista: [{ mudanca: 2, resumo: 'Resumo 2' }],
      pontos: [{ numero: 1, titulo: 'Outro título', descricao: 'O que muda.', frase: 'preciso disso', fraseDe: 'Bia', tela: '/clientes', simulado: 'o envio', situacao: 'rascunho' }],
    });
    expect(await cursor()).toBe(6);
    expect(await receber(...operacoes)).toMatchObject({ recusadas: [] });
    expect(await lista()).toEqual(depois);
  });

  it('a mesma entrega, ao mesmo tempo, vale uma vez só', async () => {
    const operacoes = [mudanca(1, 1), registrar(2, 1, { mudancas: [1] })];
    expect(await Promise.all([receber(...operacoes), receber(...operacoes)])).toMatchObject([{ recusadas: [] }, { recusadas: [] }]);
    expect(await lista()).toMatchObject({ revisao: 1, pontos: [{ numero: 1 }] });
  });

  it('se uma falha no banco interrompe a entrega, nem a lista nem o cursor mudam', async () => {
    const quebrado: Banco = { ...banco, transacao: (tarefa) => banco.transacao(async (dentro) => {
      await tarefa(dentro);
      throw new Error('caiu');
    }) };
    const outro = new Pontos(quebrado, { comSegredos: async () => ({ projeto: {} as never, segredos: [] }) });
    await expect(outro.receber(SALA, [registrar(1, 1)])).rejects.toThrow('caiu');
    expect([await cursor(), (await lista()).pontos]).toEqual([0, []]);
  });

  it.each<[string, unknown]>([
    ['que não é um objeto', null],
    ['de tipo desconhecido', { tipo: 'enviar', numero: 1 }],
    ['com número inválido', registrar(1, 0)],
    ['com um número grande demais', registrar(1, 2 ** 31 - 1)],
    ['sem conteúdo', { tipo: 'registrar', numero: 1 }],
    ['com título de outro tipo', registrar(1, 1, { titulo: 7 as never })],
    ['com título longo demais', registrar(1, 1, { titulo: 'proibido'.repeat(16) })],
    ['com descrição longa demais', registrar(1, 1, { descricao: 'x'.repeat(4001) })],
    ['com frase longa demais', registrar(1, 1, { frase: 'x'.repeat(1001) })],
    ['com mudanças que não são números', registrar(1, 1, { mudancas: ['1'] as never })],
    ['que revê um ponto que não veio antes', registrar(1, 1, { reve: 1 })],
    ['com uma chave no título', registrar(1, 1, { titulo: `proibido ${CHAVE}` })],
    ['com um segredo na frase', registrar(1, 1, { frase: `proibido ${SEGREDO}` })],
    ['com um segredo no que foi simulado', registrar(1, 1, { simulado: `proibido ${SEGREDO}` })],
    ['com caractere invisível na descrição', registrar(1, 1, { descricao: 'proi\u200bbido' })],
    ['com a tela de outro site', registrar(1, 1, { tela: '//proibido.exemplo' })],
    ['com a tela de outro site, com a barra ao contrário', registrar(1, 1, { tela: '/\\proibido.exemplo' })],
    ['com espaço na tela', registrar(1, 1, { tela: '/proi bido' })],
    ['com a tela longa demais', registrar(1, 1, { tela: `/${'x'.repeat(300)}` })],
    ['de mudança com commit que não é um', mudanca(1, 1, { commit: 'proibido; rm' })],
    ['de mudança com número inválido', mudanca(1, 0)],
  ])('a operação %s é recusada sem travar as seguintes, e o motivo não repete o conteúdo', async (_caso, operacao) => {
    const n = operacao === null ? 0 : 1;
    const { recusadas } = await receber(operacao && { ...operacao as object, n: 1 }, registrar(2, 5));
    expect(recusadas).toEqual([{ n, motivo: expect.any(String) }]);
    expect(recusadas[0]!.motivo).not.toMatch(/proi|secreto|sk-/);
    expect(await lista()).toMatchObject({ pontos: [{ numero: 5 }], foraDaLista: [] });
    expect(await cursor()).toBe(2);
  });

  it('a mudança com número e commit válidos sempre entra, sem a parte que não serve, e o motivo não repete o conteúdo', async () => {
    const { recusadas, incompletas } = await receber(
      mudanca(1, 1, { resumo: `proibido ${CHAVE}` }), mudanca(2, 2, { pedido: `proibido ${SEGREDO}`, pedidoDe: 'Bia' }),
      mudanca(3, 3, { pedido: 'hí\u00adfen', pedidoDe: 'Bi\u200ba' }), mudanca(4, 4, { pedidoDe: 'Bi\u200ba' }),
      { n: 5, tipo: 'mudanca', numero: 5, commit: mudanca(5, 5).commit, telas: 'proibido' }, mudanca(6, 6),
    );
    expect(recusadas).toEqual([]);
    expect(incompletas.map(({ n }) => n)).toEqual([1, 2, 3, 3, 4, 5, 5, 5]);
    expect(JSON.stringify(incompletas)).not.toMatch(/proi|secreto|sk-|Bi/);
    expect(await banco.consultar('SELECT numero, resumo, pedido, pedido_de, telas FROM mudancas ORDER BY numero')).toEqual([
      [1, 'Mudança 1', 'pedido 1', null], [2, 'Resumo 2', '', 'Bia'], [3, 'Resumo 3', '', null], [4, 'Resumo 4', 'pedido 4', null],
      [5, 'Mudança 5', '', null], [6, 'Resumo 6', 'pedido 6', null],
    ].map(([numero, resumo, pedido, pedido_de]) => ({ numero, resumo, pedido, pedido_de, telas: [] })));
    await pontos.incluir(SALA, 2, await revisao());
    expect(await ponto()).toEqual({ numero: 1, titulo: 'Resumo 2', descricao: 'Resumo 2', frase: '', situacao: 'rascunho' });
  });

  it('a tela que não serve sai da mudança, e as outras continuam na posição que têm na VM', async () => {
    await receber(
      mudanca(1, 1, { telas: [tela('//proibido.exemplo'), tela('/a', true, true, 'proibido' as never), tela('/b'), tela('/quarta')] }),
      registrar(2, 1, { mudancas: [1] }), registrar(3, 2, { mudancas: [1], tela: '/quarta' }),
    );
    expect(await ponto()).toMatchObject({ antes: { mudanca: 1, tela: 2 }, depois: { mudanca: 1, tela: 2 } });
    expect(await ponto(2)).not.toHaveProperty('depois');
  });

  it('só com recusadas, a lista continua na mesma revisão', async () => {
    await receber(registrar(1, 0));
    expect([await revisao(), await cursor()]).toEqual([0, 1]);
  });

  it('um número não se repete, nem depois de removido, e cabem 50 pontos', async () => {
    await receber(registrar(1, 1), { n: 2, tipo: 'remover', numero: 1 });
    expect((await receber(registrar(3, 1), mudanca(4, 1), mudanca(5, 1, { resumo: 'outra' }))).recusadas.map(({ n }) => n)).toEqual([3, 5]);
    const muitos = Array.from({ length: 51 }, (_, i) => registrar(i + 6, i + 2));
    expect((await receber(...muitos)).recusadas).toEqual([{ n: 56, motivo: expect.stringMatching(/50/) }]);
    expect((await lista()).pontos).toHaveLength(50);
  });

  it('em `alterar`, um texto vazio apaga tela, simulado e fraseDe, e o que não veio fica', async () => {
    await receber(registrar(1, 1, { tela: '/a', simulado: 's', fraseDe: 'Bia' }), { n: 2, tipo: 'alterar', numero: 1, conteudo: { tela: '', simulado: '', fraseDe: '' } });
    expect(await ponto()).toEqual({ numero: 1, titulo: 'Ponto 1', descricao: 'O que muda.', frase: 'preciso disso', situacao: 'rascunho' });
    expect((await receber({ n: 3, tipo: 'alterar', numero: 1, conteudo: { titulo: '' } }, { n: 4, tipo: 'alterar', numero: 1, conteudo: {} })).recusadas).toHaveLength(2);
  });

  it.each(['na-fila', 'criando', 'enviado', 'impossivel', 'removido'])('o agente não altera nem remove um ponto %s', async (estado) => {
    await receber(registrar(1, 1));
    await mudarEstado(estado);
    const { recusadas } = await receber({ n: 2, tipo: 'alterar', numero: 1, conteudo: { titulo: 'x' } }, { n: 3, tipo: 'remover', numero: 1 });
    expect(recusadas.map(({ n }) => n)).toEqual([2, 3]);
    expect(await banco.consultar('SELECT titulo, estado FROM pontos')).toEqual([{ titulo: 'Ponto 1', estado }]);
  });

  it('a sala que não existe lança', async () => {
    await expect(pontos.receber('ffffffff', [registrar(1, 1)])).rejects.toThrow();
  });
});

describe('mudanças desfeitas', () => {
  beforeEach(() => receber(mudanca(1, 1), mudanca(2, 2), registrar(3, 1, { mudancas: [1, 2] })));

  it('uma de duas dá `parte`, e as duas, `tudo`; nenhuma volta para fora da lista', async () => {
    expect(await ponto()).not.toHaveProperty('desfeito');
    await receber(desfeita(4, 2));
    expect(await ponto()).toMatchObject({ desfeito: 'parte' });
    await receber(desfeita(5, 1));
    expect(await lista()).toMatchObject({ pontos: [{ desfeito: 'tudo' }], foraDaLista: [] });
  });

  it('`tudo` na fila volta a rascunho; `parte` continua nela', async () => {
    await enviar(1);
    await receber(desfeita(4, 2));
    expect(await ponto()).toMatchObject({ situacao: 'na-fila', desfeito: 'parte', enviadoEm: expect.any(String) });
    await receber(desfeita(5, 1));
    expect(await ponto()).toMatchObject({ situacao: 'rascunho', desfeito: 'tudo' });
    expect(await ponto()).not.toHaveProperty('enviadoEm');
  });

  it('o ponto na fila volta a rascunho mesmo que a mudança dele tenha chegado com um pedido que não serve', async () => {
    await receber(mudanca(4, 3, { pedido: CHAVE, resumo: SEGREDO }), registrar(5, 2, { mudancas: [3] }));
    await enviar(2);
    expect((await receber(desfeita(6, 3))).recusadas).toEqual([]);
    expect(await ponto(2)).toMatchObject({ situacao: 'rascunho', desfeito: 'tudo' });
  });

  it.each(['criando', 'enviado', 'impossivel'])('`tudo` não mexe no ponto %s', async (estado) => {
    await mudarEstado(estado);
    await receber(desfeita(4, 1), desfeita(5, 2));
    expect(await banco.consultar('SELECT estado FROM pontos')).toEqual([{ estado }]);
  });

  it('o que o cliente enviou já desfeito só sai da fila por ele', async () => {
    await receber(desfeita(4, 1), desfeita(5, 2), mudanca(6, 3));
    await enviar(1);
    await receber(desfeita(7, 3), desfeita(8, 1));
    expect(await ponto()).toMatchObject({ situacao: 'na-fila' });
  });

  it('a fila que pega o ponto no mesmo instante ganha ou perde, sem meio-termo', async () => {
    await enviar(1);
    const pegar = Promise.withResolvers<void>();
    const pegou = Promise.withResolvers<void>();
    const fila = banco.transacao(async (dentro) => {
      await dentro.consultar(`UPDATE pontos SET estado = 'criando' WHERE estado = 'na-fila'`);
      pegou.resolve();
      await pegar.promise;
    });
    await pegou.promise;
    const cancelar = pontos.cancelar(SALA, 1).catch((motivo: unknown) => motivo);
    const desfazer = receber(desfeita(4, 1), desfeita(5, 2));
    await new Promise((resolver) => setTimeout(resolver, 100));
    pegar.resolve();
    await fila;
    expect(await cancelar).toEqual(erro(409));
    await desfazer;
    expect(await banco.consultar('SELECT estado FROM pontos')).toEqual([{ estado: 'criando' }]);
  });

  it('o commit só vale para as mudanças da própria sala', async () => {
    await banco.consultar(`INSERT INTO salas (id, projeto_id, usuario_id, branch, teto_usd) SELECT 'ffffffff', projeto_id, usuario_id, branch, teto_usd FROM salas`);
    await pontos.receber('ffffffff', [mudanca(1, 1), desfeita(2, 2), desfeita(3, 1)]);
    expect(await ponto()).not.toHaveProperty('desfeito');
  });
});

describe('imagens de um ponto', () => {
  it('"antes" é o da primeira mudança que vale com imagem daquela tela, e "depois", o da última', async () => {
    await receber(
      mudanca(1, 1, { telas: [tela('/outra')] }),
      mudanca(2, 2, { telas: [tela('/outra'), tela('/clientes')] }),
      mudanca(3, 3, { telas: [tela('/clientes')] }),
      mudanca(4, 4, { telas: [tela('/clientes', false, false)] }),
      registrar(5, 1, { mudancas: [1, 2, 3, 4], tela: '/clientes' }),
    );
    expect(await ponto()).toMatchObject({ antes: { mudanca: 2, tela: 1 }, depois: { mudanca: 3, tela: 0 } });
    await receber(desfeita(6, 3));
    expect(await ponto()).toMatchObject({ antes: { mudanca: 2, tela: 1 }, depois: { mudanca: 2, tela: 1 } });
    await receber(desfeita(7, 2), desfeita(8, 1), desfeita(9, 4));
    expect(await ponto()).not.toHaveProperty('antes');
    expect(await ponto()).not.toHaveProperty('depois');
  });

  it('tela que nasceu na sala não tem "antes", mesmo que outra mudança a tenha capturado depois', async () => {
    await receber(mudanca(1, 1, { telas: [tela('/nova', false)] }), mudanca(2, 2, { telas: [tela('/nova')] }), registrar(3, 1, { mudancas: [1, 2], tela: '/nova' }));
    expect(await ponto()).toMatchObject({ depois: { mudanca: 2, tela: 0 } });
    expect(await ponto()).not.toHaveProperty('antes');
  });

  it('as duas são da mesma largura; e, sem dizer a tela, vale a primeira com imagem', async () => {
    await receber(
      mudanca(1, 1, { telas: [tela('/a', false, false), tela('/b', true, true, 'celular'), tela('/b')] }), mudanca(2, 2, { telas: [tela('/b')] }),
      registrar(3, 1, { mudancas: [1, 2] }), registrar(4, 2, { mudancas: [1, 2], tela: '/nenhuma' }),
    );
    expect(await ponto()).toMatchObject({ antes: { mudanca: 1, tela: 1 }, depois: { mudanca: 1, tela: 1 } });
    expect(await ponto(2)).not.toHaveProperty('depois');
  });
});

describe('o que o cliente faz', () => {
  it('`incluir` usa o resumo como título e descrição, e o pedido, cortado em 1.000, como frase', async () => {
    const resumo = `${'r'.repeat(119)} ${'s'.repeat(80)}`;
    const pedido = `${'p'.repeat(999)}😀 e mais`;
    await receber(mudanca(1, 1, { resumo, pedido, pedidoDe: 'Bia', telas: [tela('/clientes')] }), registrar(2, 4));
    await pontos.incluir(SALA, 1, await revisao());
    expect(await lista()).toMatchObject({ revisao: 2, foraDaLista: [] });
    expect(await ponto(5)).toEqual({
      numero: 5, titulo: 'r'.repeat(119), descricao: resumo, frase: 'p'.repeat(999), fraseDe: 'Bia', tela: '/clientes', situacao: 'rascunho',
      antes: { mudanca: 1, tela: 0 }, depois: { mudanca: 1, tela: 0 },
    });
  });

  it('`incluir` recusa a que não está fora da lista, e o ponto a mais', async () => {
    await receber(mudanca(1, 1), mudanca(2, 2), mudanca(3, 3), registrar(4, 1, { mudancas: [1] }), desfeita(5, 2));
    for (const numero of [1, 2, 9, '3' as never]) await expect(pontos.incluir(SALA, numero, 1)).rejects.toEqual(erro(404));
    await receber(...Array.from({ length: 49 }, (_, i) => registrar(i + 6, i + 2)));
    await expect(pontos.incluir(SALA, 3, 2)).rejects.toEqual(erro(409, /50/));
  });

  it('`incluir` recusa quando os números da sala acabaram, em vez de criar um ponto que não se edita', async () => {
    await receber(mudanca(1, 1), registrar(2, 10_000));
    await expect(pontos.incluir(SALA, 1, 1)).rejects.toEqual(erro(409, /equipe/));
    expect((await lista()).pontos).toHaveLength(1);
  });

  it('`editar` muda título e descrição, com as mesmas conferências', async () => {
    await receber(registrar(1, 1));
    await pontos.editar(SALA, 1, { titulo: '  Novo\n título ', descricao: 'Linha 1\r\nLinha 2\n' }, 1);
    expect(await ponto()).toMatchObject({ titulo: 'Novo título', descricao: 'Linha 1\nLinha 2' });
    for (const dados of [{}, { titulo: '' }, { titulo: 'x'.repeat(121) }, { titulo: 3 as never }, { descricao: `a ${CHAVE}` }, { descricao: SEGREDO }, { titulo: 'a\u200bb' }]) {
      const motivo: unknown = await pontos.editar(SALA, 1, dados, 2).catch((causa: unknown) => causa);
      expect(motivo).toBeInstanceOf(ErroDePonto);
      expect(motivo).toEqual(erro(400));
      expect((motivo as Error).message).not.toMatch(/secreto|sk-/);
    }
    expect(await revisao()).toBe(2);
  });

  it('`remover` tira o ponto e não traz a mudança de volta para fora da lista', async () => {
    await receber(mudanca(1, 1), registrar(2, 1, { mudancas: [1] }));
    await pontos.remover(SALA, 1, 1);
    expect(await lista()).toEqual({ revisao: 2, pontos: [], foraDaLista: [] });
    await expect(pontos.remover(SALA, 1, 2)).rejects.toEqual(erro(404));
  });

  it('toda ação com a revisão antiga dá 409, e nada muda', async () => {
    await receber(mudanca(1, 1), registrar(2, 1));
    const antiga = await revisao();
    await receber(registrar(3, 2));
    const antes = await lista();
    for (const acao of [
      () => pontos.incluir(SALA, 1, antiga), () => pontos.editar(SALA, 1, { titulo: 'x' }, antiga), () => pontos.remover(SALA, 1, antiga),
    ]) await expect(acao()).rejects.toEqual(MUDOU);
    for (const revisao of [antiga, undefined as never]) await expect(pontos.enviar(SALA, [1], revisao)).rejects.toEqual(MUDOU_ANTES_DO_ENVIO);
    expect(await lista()).toEqual(antes);
  });

  it('duas abas enviando ao mesmo tempo: só uma vale', async () => {
    await receber(registrar(1, 1), registrar(2, 2));
    const fins = await Promise.allSettled([pontos.enviar(SALA, [1], 1), pontos.enviar(SALA, [2], 1)]);
    expect(fins.map(({ status }) => status).sort()).toEqual(['fulfilled', 'rejected']);
    expect((await lista()).pontos.filter(({ situacao }) => situacao === 'na-fila')).toHaveLength(1);
  });

  it('`enviar` põe todos na fila ou nenhum, e recusa lista vazia e o que não é rascunho', async () => {
    await receber(registrar(1, 1), registrar(2, 2), registrar(3, 3));
    for (const numeros of [[], 'x' as never, [1.5]]) await expect(pontos.enviar(SALA, numeros, 1)).rejects.toEqual(erro(400));
    await pontos.enviar(SALA, [1, 1], 1);
    for (const numeros of [[1, 2], [2, 9]]) await expect(pontos.enviar(SALA, numeros, 2)).rejects.toEqual(erro(409));
    expect((await lista()).pontos.map(({ situacao }) => situacao)).toEqual(['na-fila', 'rascunho', 'rascunho']);
    expect(await banco.consultar(`SELECT enviado_por = usuario_id AS dona FROM pontos JOIN salas ON salas.id = sala_id WHERE numero = 1`)).toEqual([{ dona: true }]);
    await expect(pontos.editar(SALA, 1, { titulo: 'x' }, 2)).rejects.toEqual(erro(409));
    await expect(pontos.remover(SALA, 1, 2)).rejects.toEqual(erro(409));
  });

  it('`cancelar` só vale na fila e no que não pôde ser enviado, enquanto é certo que não há issue, e `criando` aparece como na fila', async () => {
    await receber(registrar(1, 1));
    await expect(pontos.cancelar(SALA, 1)).rejects.toEqual(erro(409));
    await enviar(1);
    await pontos.cancelar(SALA, 1);
    expect(await lista()).toMatchObject({ revisao: 3, pontos: [{ situacao: 'rascunho' }] });
    await enviar(1);
    await banco.consultar('UPDATE pontos SET tentado_em = now()'); // a issue pode existir
    for (const estado of ['criando', 'enviado', 'impossivel']) {
      await mudarEstado(estado);
      await expect(pontos.cancelar(SALA, 1)).rejects.toEqual(erro(409));
      expect(await ponto()).toMatchObject({ situacao: estado === 'criando' ? 'na-fila' : estado });
    }
    await banco.consultar('UPDATE pontos SET tentado_em = NULL'); // é certo que não existe
    await pontos.cancelar(SALA, 1);
    expect(await ponto()).toMatchObject({ situacao: 'rascunho' });
    await expect(pontos.cancelar(SALA, 9)).rejects.toEqual(erro(404));
  });

  it('a sala que não existe dá 404', async () => {
    await expect(pontos.daSala('ffffffff')).rejects.toEqual(erro(404));
    await expect(pontos.cancelar('ffffffff', 1)).rejects.toEqual(erro(404));
  });
});

it('avisa a fila do que muda nela, só depois de gravado', async () => {
  const estados: string[][] = [];
  const avisos: Promise<void>[] = [];
  const avisado = new Pontos(banco, { comSegredos: async () => ({ projeto: {} as never, segredos: [] }) }, () => {
    avisos.push(banco.consultar<{ estado: string }>('SELECT estado FROM pontos').then((linhas) => { estados.push(linhas.map(({ estado }) => estado)); }));
  });
  await avisado.receber(SALA, [mudanca(1, 1), registrar(2, 1, { mudancas: [1] })]);
  await Promise.all(avisos);
  avisos.length = estados.length = 0;
  await avisado.enviar(SALA, [1], await revisao());
  await Promise.all(avisos);
  await avisado.cancelar(SALA, 1);
  await Promise.all(avisos);
  await avisado.enviar(SALA, [1], await revisao());
  await Promise.all(avisos);
  await avisado.receber(SALA, [desfeita(3, 1)]);
  await Promise.all(avisos);
  expect(estados).toEqual([['na-fila'], ['rascunho'], ['na-fila'], ['rascunho']]);
  await expect(avisado.enviar(SALA, [1], -1)).rejects.toThrow();
  expect(avisos).toHaveLength(4);
});

it('`paraAgente` leva a lista na forma que a VM aceita, sem os removidos, e o próximo número', async () => {
  expect(await pontos.paraAgente(SALA)).toEqual({ lista: [], proximo: 1 });
  await receber(registrar(1, 1), registrar(2, 2, { mudancas: [3], tela: '/a', simulado: 's', fraseDe: 'Bia', reve: 1 }), registrar(3, 3), { n: 4, tipo: 'remover', numero: 3 });
  await mudarEstado('criando');
  const pedido = JSON.parse(JSON.stringify(await pontos.paraAgente(SALA)));
  expect(pedido).toEqual({
    proximo: 4,
    lista: [
      { numero: 1, titulo: 'Ponto 1', descricao: 'O que muda.', frase: 'preciso disso', mudancas: [], situacao: 'na-fila' },
      { numero: 2, titulo: 'Ponto 2', descricao: 'O que muda.', frase: 'preciso disso', mudancas: [3], tela: '/a', simulado: 's', fraseDe: 'Bia', reve: 1, situacao: 'rascunho' },
    ],
  });
  expect(lerPontosDoPedido(pedido)).toEqual(pedido);
});

it('`pendentes` conta os rascunhos e as mudanças fora da lista', async () => {
  await receber(mudanca(1, 1), mudanca(2, 2), mudanca(3, 3), desfeita(4, 3), registrar(5, 1, { mudancas: [1] }), registrar(6, 2));
  await enviar(2);
  expect(await pontos.pendentes([SALA, 'ffffffff'])).toEqual(new Map([[SALA, { pontos: 1, mudancas: 1 }]]));
  expect(await pontos.pendentes([])).toEqual(new Map());
});

it('até onde a branch do GitHub vai: sem conhecer a ponta, nada se ela está atrasada, e tudo se está em dia', () => {
  const mudancas = [1, 2, 3].map((numero) => ({ numero, commit: commit(numero) }));
  const [conhecida, outra] = [commit(2), 'f'.repeat(40)];
  const ate = (ponta: string | undefined, pendente: boolean) => ultimaNaBranch(mudancas, { commit: ponta, pendente });
  expect([ate(conhecida, true), ate(conhecida, false)]).toEqual([2, 2]);
  expect([ate(outra, true), ate(outra, false)]).toEqual([0, Infinity]);
  expect([ate(undefined, true), ate(undefined, false)]).toEqual([0, 0]); // ainda não há branch
});
