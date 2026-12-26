import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import type { OperacaoDePonto } from '../../agente/src/protocolo.ts';
import { abrirBanco, type Banco } from '../../src/banco/banco.js';
import { RespostaInvalida } from '../../src/chat/cliente-do-agente.js';
import { BuscaDePontos } from '../../src/pontos/busca.js';
import { abrirImagem } from '../../src/pontos/imagens.js';
import { Pontos } from '../../src/pontos/pontos.js';
import { criarEsquemaDeTeste, type EsquemaDeTeste } from '../apoio/banco-de-teste.js';
import { criarRaizDeTeste } from '../apoio/projeto-de-teste.js';
import { criarSala, mudanca, registrar, SALA, tela } from '../apoio/sala-com-pontos.js';

vi.setConfig({ testTimeout: 30_000, hookTimeout: 30_000 });

const png = (texto: string) => Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), Buffer.from(texto)]);
let raiz: string;
let dados: string;
let esquema: EsquemaDeTeste | undefined;
let banco: Banco;
let pontos: Pontos;
let registro: ReturnType<typeof vi.spyOn>;
let buscas: BuscaDePontos[];
let ligada: boolean;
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
  dados = mkdtempSync(join(tmpdir(), 'api-pontos-'));
  pontos = new Pontos(banco, await criarSala(banco, raiz));
  registro = vi.spyOn(console, 'error').mockImplementation(() => {});
  buscas = [];
  ligada = true;
});
afterEach(() => {
  for (const busca of buscas) busca.parar();
  vi.restoreAllMocks();
  rmSync(dados, { recursive: true, force: true });
});

type Imagem = (mudanca: number, tela: number, momento: string) => Promise<Buffer | undefined>;
function criar(naVm: OperacaoDePonto[], daVm: Imagem = async (...qual) => png(qual.slice(0, 3).join('-')), porVez = 50) {
  const imagem = vi.fn(daVm);
  const operacoes = vi.fn(async (desde: number, _sinal?: AbortSignal) => naVm.filter(({ n }) => n > desde).slice(0, porVez));
  const aoAplicar = vi.fn((_salaId: string) => {});
  const busca = new BuscaDePontos({
    pontos, pastaDeDados: dados, aoAplicar, cliente: () => (ligada ? { pontos: operacoes, imagem } : undefined), intervaloMs: 5, esperasMs: [10],
  });
  buscas.push(busca);
  return { busca, imagem, operacoes, aoAplicar };
}
const lista = () => pontos.daSala(SALA);

it('traz as operações com as imagens, e avisa as telas depois de aplicar', async () => {
  const { busca, imagem, aoAplicar } = criar([mudanca(1, 1, { telas: [tela('/a', false), tela('/b')] }), registrar(2, 1, { mudancas: [1], tela: '/b' })]);
  aoAplicar.mockImplementation(() => { throw new Error('tela com defeito'); });
  busca.buscar(SALA);
  await vi.waitFor(() => expect(aoAplicar.mock.calls).toEqual([[SALA]]), { timeout: 10_000 });
  expect((await lista()).pontos).toMatchObject([{ antes: { mudanca: 1, tela: 1 }, depois: { mudanca: 1, tela: 1 } }]);
  expect(imagem.mock.calls.map((qual) => qual.slice(0, 3).join('-')).sort()).toEqual(['1-0-depois', '1-1-antes', '1-1-depois']);
  expect(await abrirImagem(dados, SALA, { mudanca: 1, tela: 1, momento: 'antes' })).toEqual(png('1-1-antes'));
  await busca.buscarAgora(SALA, 5000);
  expect(aoAplicar).toHaveBeenCalledOnce();
});

it('a imagem que não veio por falha de rede adia a operação dela e as seguintes, até chegar', async () => {
  let falhar = true;
  const { busca } = criar([registrar(1, 1), mudanca(2, 1, { telas: [tela('/a')] }), registrar(3, 2)], async () => {
    if (falhar) throw new Error('caiu');
    return png('x');
  });
  await expect(busca.buscarAgora(SALA, 5000)).rejects.toThrow();
  expect(await lista()).toMatchObject({ pontos: [{ numero: 1 }], foraDaLista: [] });
  falhar = false;
  busca.buscar(SALA);
  await vi.waitFor(async () => expect(await lista()).toMatchObject({ pontos: [{ numero: 1 }, { numero: 2 }], foraDaLista: [{ mudanca: 1 }] }), { timeout: 10_000 });
});

it('a que a VM não tem, ou que não é um PNG, conta como sem imagem', async () => {
  const { busca } = criar([mudanca(1, 1, { telas: [tela('/a')] }), registrar(2, 1, { mudancas: [1] })],
    async (_mudanca, _tela, momento) => (momento === 'antes' ? undefined : Buffer.from('<html>')));
  await busca.buscarAgora(SALA, 5000);
  const [ponto] = (await lista()).pontos;
  expect(ponto).toMatchObject({ numero: 1 });
  expect(ponto).not.toHaveProperty('antes');
  expect(ponto).not.toHaveProperty('depois');
});

it('uma mudança repetida não troca as imagens guardadas, e a malformada não pede nenhuma', async () => {
  await criar([mudanca(1, 1, { telas: [tela('/a')] })]).busca.buscarAgora(SALA, 5000);
  const { busca, imagem } = criar([
    mudanca(2, 1, { telas: [tela('/a')] }), mudanca(3, 2, { telas: Array(9).fill(tela('/a')) }), { n: 4, tipo: 'mudanca', numero: 3 } as never,
  ], async () => png('outra'));
  await busca.buscarAgora(SALA, 5000);
  expect(imagem).not.toHaveBeenCalled();
  expect(await abrirImagem(dados, SALA, { mudanca: 1, tela: 0, momento: 'antes' })).toEqual(png('1-0-antes'));
  expect(registro).toHaveBeenCalledOnce();
  expect(String(registro.mock.calls[0])).toContain(SALA);
});

it('depois de 200 mudanças com imagem, as seguintes ficam sem', async () => {
  await pontos.receber(SALA, Array.from({ length: 199 }, (_, i) => mudanca(i + 1, i + 1, { telas: [tela('/a')] })));
  const { busca, imagem } = criar([mudanca(200, 200, { telas: [tela('/a')] }), mudanca(201, 201, { telas: [tela('/a')] })]);
  await busca.buscarAgora(SALA, 10_000);
  expect(imagem.mock.calls.map(([numero]) => numero)).toEqual([200, 200]);
  expect((await lista()).foraDaLista).toHaveLength(201);
});

it('`buscarAgora` sem ligação resolve; com ela, lança se falhar, se passar do prazo ou se não trouxer tudo', async () => {
  const { busca, operacoes } = criar([registrar(1, 1)]);
  ligada = false;
  await busca.buscarAgora(SALA, 5000);
  expect(operacoes).not.toHaveBeenCalled();
  ligada = true;
  for (const falha of [new Error('caiu'), new RespostaInvalida('formato')]) {
    operacoes.mockRejectedValueOnce(falha);
    await expect(busca.buscarAgora(SALA, 5000)).rejects.toThrow();
  }
  operacoes.mockReturnValueOnce(new Promise(() => {}));
  const inicio = performance.now();
  await expect(busca.buscarAgora(SALA, 100)).rejects.toThrow();
  expect(performance.now() - inicio).toBeLessThan(2000);
  expect(operacoes.mock.calls.at(-1)![1]!.aborted).toBe(true);
  await busca.buscarAgora(SALA, 5000);
  expect((await lista()).pontos).toHaveLength(1);

  const semFim = criar(Array.from({ length: 30 }, (_, i) => mudanca(i + 2, i + 1)), undefined, 1);
  await expect(semFim.busca.buscarAgora(SALA, 10_000)).rejects.toThrow();
});

it('antes de encerrar, traz o que falta, e não passa do prazo', async () => {
  await criar([registrar(1, 1)]).busca.terminar(SALA, 5000);
  expect((await lista()).pontos).toHaveLength(1);
  const { busca } = criar([mudanca(2, 1, { telas: [tela('/a')] })], () => new Promise(() => {}));
  const inicio = performance.now();
  await busca.terminar(SALA, 100);
  expect(performance.now() - inicio).toBeLessThan(2000);
});
