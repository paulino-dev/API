import { randomBytes } from 'node:crypto';
import { rmSync } from 'node:fs';
import { setTimeout as esperar } from 'node:timers/promises';
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import type { Anotacao } from '../../agente/src/protocolo.ts';
import { abrirBanco, type Banco } from '../../src/banco/banco.js';
import { RespostaInvalida } from '../../src/chat/cliente-do-agente.js';
import { BuscaDeAnotacoes } from '../../src/conhecimento/busca.js';
import { Conhecimento } from '../../src/conhecimento/conhecimento.js';
import { Projetos } from '../../src/projetos/projetos.js';
import { criarCifra } from '../../src/seguranca/cifra.js';
import { criarEsquemaDeTeste, type EsquemaDeTeste } from '../apoio/banco-de-teste.js';
import { criarRaizDeTeste, DADOS } from '../apoio/projeto-de-teste.js';

const SALA = '1a2b3c4d';
let raiz: string;
let esquema: EsquemaDeTeste | undefined;
let banco: Banco;
let conhecimento: Conhecimento;
let registro: ReturnType<typeof vi.spyOn>;
let buscas: BuscaDeAnotacoes[];
let ligada: boolean;
let esperasMs: number[];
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
  await banco.consultar('TRUNCATE usuarios, projetos CASCADE');
  const projetos = new Projetos(banco, criarCifra(randomBytes(32)), raiz);
  conhecimento = new Conhecimento(banco, projetos);
  await projetos.criar({ ...DADOS, id: 'pomar', nome: 'Pomar Azul' });
  await banco.consultar(`WITH dona AS (INSERT INTO usuarios (nome, email, resumo_da_senha, papel) VALUES ('Ana', 'ana@exemplo.com', 'r', 'cliente') RETURNING id)
    INSERT INTO salas (id, projeto_id, usuario_id, branch, commit, teto_usd) SELECT $1, 'pomar', id, 'main', 'c1', 10 FROM dona`, [SALA]);
  registro = vi.spyOn(console, 'error').mockImplementation(() => {});
  buscas = [];
  ligada = true;
  esperasMs = [60_000];
});
afterEach(() => {
  for (const busca of buscas) busca.parar();
  vi.restoreAllMocks();
});

/** Com a máquina carregada, o banco demora. */
const quando = (conferir: () => unknown) => vi.waitFor(conferir, { timeout: 10_000, interval: 10 });
const produto = (n: number, texto = 'texto'): Anotacao => ({ n, sobre: 'produto', assunto: `assunto ${n}`, texto });
const ate = (n: number) => Array.from({ length: n }, (_, i) => produto(i + 1));

/** O arquivo da VM, entregue em partes de `porVez`, como o agente faz. */
function criar(naVm: Anotacao[], porVez = 50, antes: () => Promise<unknown> = async () => {}) {
  const anotacoes = vi.fn(async (desde: number, _sinal?: AbortSignal) => {
    await antes();
    return naVm.filter(({ n }) => n > desde).slice(0, porVez);
  });
  const busca = new BuscaDeAnotacoes({ banco, conhecimento, cliente: () => (ligada ? { anotacoes } : undefined), intervaloMs: 5, esperasMs });
  buscas.push(busca);
  return { busca, anotacoes };
}
const guardadas = async () => (await conhecimento.doProduto('pomar')).map(({ assunto }) => assunto).sort();
const cursor = async () => (await banco.consultar<{ n: number }>('SELECT ultima_anotacao AS n FROM salas'))[0]!.n;

it('guarda as novas com a origem da sala, e a mesma não volta', async () => {
  const naVm = ate(2);
  const { busca, anotacoes } = criar(naVm);
  busca.buscar(SALA);
  await quando(async () => expect(await cursor()).toBe(2));
  expect((await conhecimento.doProduto('pomar'))[0]).toMatchObject({ branch: 'main', commit: 'c1' });
  for (const { id } of (await conhecimento.listar()).produto) await conhecimento.apagar(id);
  naVm.push(produto(3));
  await busca.terminar(SALA, 5000);
  expect(await guardadas()).toEqual(['assunto 3']);
  expect(anotacoes.mock.calls.at(-1)![0]).toBe(3);
  expect(registro).not.toHaveBeenCalled();
});

it('duas buscas ao mesmo tempo não duplicam nem perdem', async () => {
  const { busca } = criar(ate(30), 7);
  busca.buscar(SALA);
  await Promise.all([busca.terminar(SALA, 5000), busca.terminar(SALA, 5000)]);
  expect(await guardadas()).toHaveLength(30);
  expect((await conhecimento.listar()).produto.every(({ revisao }) => revisao === 1)).toBe(true);
});

it('o que passa de uma parte vem nas seguintes, sem ninguém pedir de novo', async () => {
  const { busca } = criar(ate(12), 5);
  busca.buscar(SALA);
  await quando(async () => expect(await cursor()).toBe(12));
});

it('pedidos seguidos viram uma busca só, e mais uma no fim', async () => {
  const porta = Promise.withResolvers<void>();
  const { busca, anotacoes } = criar([], 50, () => porta.promise);
  for (let i = 0; i < 100; i++) busca.buscar(SALA);
  await quando(() => expect(anotacoes).toHaveBeenCalledOnce());
  for (let i = 0; i < 100; i++) busca.buscar(SALA);
  porta.resolve();
  await quando(() => expect(anotacoes).toHaveBeenCalledTimes(2));
  await esperar(50);
  expect(anotacoes).toHaveBeenCalledTimes(2);
});

it('um agente que nunca para de mandar não prende a plataforma: cada pedido tem um máximo de partes', async () => {
  let n = 0;
  const anotacoes = vi.fn(async () => [produto(++n)]);
  const busca = new BuscaDeAnotacoes({ banco, conhecimento, cliente: () => ({ anotacoes }), intervaloMs: 1 });
  buscas.push(busca);
  await busca.terminar(SALA, 20_000);
  expect(anotacoes).toHaveBeenCalledTimes(10);
});

it('contagem que recomeçou não regrava nada nem falha', async () => {
  await criar(ate(5)).busca.terminar(SALA, 5000);
  const { busca } = criar([produto(1, 'outro texto')]);
  await busca.terminar(SALA, 5000);
  expect(await cursor()).toBe(5);
  expect((await conhecimento.doProduto('pomar')).every(({ texto }) => texto === 'texto')).toBe(true);
});

it('a recusada é registrada sem o conteúdo, e não volta', async () => {
  const { busca } = criar([{ n: 1, sobre: 'tecnico', tipo: 'dica', tecnologias: [{ nome: 'Node' }], assunto: 'Rodar o Pomar Azul', funcionou: 'passos-inventados' }, produto(2)]);
  await busca.terminar(SALA, 5000);
  expect(await cursor()).toBe(2);
  expect(registro).toHaveBeenCalledOnce();
  const linha = JSON.stringify(registro.mock.calls);
  expect(linha).toContain(SALA);
  expect(linha).toMatch(/nome do projeto/);
  expect(linha).not.toMatch(/passos-inventados|Pomar Azul/);
});

it('falha ao buscar ou ao guardar só vai para o registro, e a próxima traz tudo', async () => {
  let falhar = true;
  const { busca } = criar(ate(3), 50, async () => { if (falhar) throw new Error('resposta inválida'); });
  busca.buscar(SALA);
  await quando(() => expect(registro).toHaveBeenCalledOnce());
  await expect(busca.terminar(SALA, 5000)).resolves.toBeUndefined();
  falhar = false;
  vi.spyOn(conhecimento, 'receber').mockRejectedValueOnce(new Error('banco fora'));
  await busca.terminar(SALA, 5000);
  expect(registro).toHaveBeenCalledTimes(3);
  await busca.terminar(SALA, 5000);
  expect(await guardadas()).toHaveLength(3);
});

it('a que falhou é tentada de novo sozinha, com esperas que crescem, até chegar', async () => {
  esperasMs = [20, 60, 60_000];
  let faltam = 2;
  const { busca, anotacoes } = criar(ate(2), 50, async () => { if (faltam-- > 0) throw new Error('sem resposta'); });
  const chamadas: number[] = [];
  anotacoes.mockImplementation(((original) => (...a: Parameters<typeof original>) => (chamadas.push(performance.now()), original(...a)))(anotacoes.getMockImplementation()!));
  busca.buscar(SALA);
  await quando(async () => expect(await cursor()).toBe(2));
  expect(chamadas[1]! - chamadas[0]!).toBeGreaterThanOrEqual(18);
  expect(chamadas[2]! - chamadas[1]!).toBeGreaterThanOrEqual(58);
});

it('um pedido novo não espera a hora da nova tentativa', async () => {
  let falhar = true;
  const { busca } = criar(ate(1), 50, async () => { if (falhar) throw new Error('sem resposta'); });
  busca.buscar(SALA);
  await quando(() => expect(registro).toHaveBeenCalledOnce());
  await esperar(30);
  falhar = false;
  busca.buscar(SALA);
  await quando(async () => expect(await cursor()).toBe(1));
});

it.each([
  ['a resposta não serve', () => { throw new RespostaInvalida('formato'); }, () => {}],
  ['a ligação acabou', () => { throw new Error('caiu'); }, () => { ligada = false; }],
  ['a sala acabou', () => { throw new Error('caiu'); }, (busca: BuscaDeAnotacoes) => busca.esquecer(SALA)],
  ['a plataforma parou', () => { throw new Error('caiu'); }, (busca: BuscaDeAnotacoes) => busca.parar()],
])('não tenta de novo quando %s', async (_caso, falhar, depois) => {
  esperasMs = [500];
  const { busca, anotacoes } = criar(ate(1), 50, async () => falhar());
  busca.buscar(SALA);
  await quando(() => expect(registro).toHaveBeenCalledOnce());
  depois(busca);
  await esperar(800);
  expect(anotacoes).toHaveBeenCalledOnce();
});

it('ao encerrar sem ligação, diz se a última busca tinha falhado', async () => {
  let falhar = true;
  const { busca } = criar(ate(1), 50, async () => { if (falhar) throw new Error('caiu'); });
  busca.buscar(SALA);
  await quando(() => expect(registro).toHaveBeenCalledOnce());
  await esperar(30);
  ligada = false;
  await busca.terminar(SALA, 5000);
  expect(registro).toHaveBeenCalledTimes(2);
  expect(JSON.stringify(registro.mock.calls[1])).toMatch(/perdid/);

  // Depois de uma que deu certo, não há o que dizer.
  ligada = true;
  falhar = false;
  busca.buscar(SALA);
  await quando(async () => expect(await cursor()).toBe(1));
  await esperar(50);
  ligada = false;
  await busca.terminar(SALA, 5000);
  expect(registro).toHaveBeenCalledTimes(2);
});

it('antes de encerrar, desiste no prazo e cancela o pedido à VM', async () => {
  const { busca, anotacoes } = criar(ate(1), 50, () => new Promise(() => {}));
  const inicio = performance.now();
  await busca.terminar(SALA, 100);
  expect(performance.now() - inicio).toBeLessThan(2000);
  expect(anotacoes.mock.calls[0]![1]!.aborted).toBe(true);
  expect(await cursor()).toBe(0);
});

it('sem ligação com o agente, ou com uma sala que o banco não conhece, não faz nada', async () => {
  const semLigacao = new BuscaDeAnotacoes({ banco, conhecimento, cliente: () => undefined });
  await semLigacao.terminar(SALA, 5000);
  const { busca, anotacoes } = criar(ate(1));
  await busca.terminar('ffffffff', 5000);
  expect(anotacoes).not.toHaveBeenCalled();
  expect(registro).not.toHaveBeenCalled();
});
