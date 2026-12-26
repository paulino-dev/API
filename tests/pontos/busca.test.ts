import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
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

/** Como o cliente de verdade: só termina quando se desiste dela. */
const presa = (sinal?: AbortSignal) => new Promise<never>((_, rejeitar) => {
  const desistir = () => rejeitar(new Error('desistiu'));
  if (sinal!.aborted) desistir();
  sinal!.addEventListener('abort', desistir);
});
type Imagem = (mudanca: number, tela: number, momento: string, sinal?: AbortSignal) => Promise<Buffer | undefined>;
function criar(naVm: OperacaoDePonto[], daVm: Imagem = async (...qual) => png(qual.slice(0, 3).join('-')), porVez = 50, esperasMs = [10]) {
  const imagem = vi.fn(daVm);
  const operacoes = vi.fn(async (desde: number, _sinal?: AbortSignal) => naVm.filter(({ n }) => n > desde).slice(0, porVez));
  const aoAplicar = vi.fn((_salaId: string) => {});
  const busca = new BuscaDePontos({
    pontos, pastaDeDados: dados, aoAplicar, cliente: () => (ligada ? { pontos: operacoes, imagem } : undefined), intervaloMs: 5, esperasMs,
  });
  buscas.push(busca);
  return { busca, imagem, operacoes, aoAplicar };
}
const lista = () => pontos.daSala(SALA);
const pasta = () => join(dados, 'salas', SALA, 'pontos');
const naPasta = () => { try { return readdirSync(pasta()).sort(); } catch { return []; } };
const cursor = async () => (await pontos.recebidas(SALA))!.ultima;
const TRES = [tela('/a'), tela('/b'), tela('/c')];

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
    mudanca(2, 1, { telas: [tela('/a')] }), mudanca(3, 2, { commit: 'x', telas: [tela('/a')] }), { n: 4, tipo: 'mudanca', numero: 3 } as never,
  ], async () => png('outra'));
  await busca.buscarAgora(SALA, 5000);
  expect(imagem).not.toHaveBeenCalled();
  expect(await abrirImagem(dados, SALA, { mudanca: 1, tela: 0, momento: 'antes' })).toEqual(png('1-0-antes'));
  expect(registro).toHaveBeenCalledOnce();
  expect(String(registro.mock.calls[0])).toContain(SALA);
});

it('depois de 200 mudanças com imagem, as seguintes ficam sem', async () => {
  await pontos.receber(SALA, Array.from({ length: 199 }, (_, i) => mudanca(i + 1, i + 1, { telas: [tela('/a')] })));
  mkdirSync(pasta(), { recursive: true });
  for (let numero = 1; numero <= 199; numero++) writeFileSync(join(pasta(), `${numero}-0-antes.png`), png('x'));
  const { busca, imagem } = criar([mudanca(200, 200, { telas: [tela('/a')] }), mudanca(201, 201, { telas: [tela('/a')] })]);
  await busca.buscarAgora(SALA, 10_000);
  expect(imagem.mock.calls.map(([numero]) => numero)).toEqual([200, 200]);
  expect((await lista()).foraDaLista).toHaveLength(201);
});

it('`buscarAgora` sem ligação resolve; com ela, lança se falhar, se passar do prazo ou se não trouxer tudo', async () => {
  const { busca, operacoes } = criar([registrar(1, 1)]);
  ligada = false;
  expect(await busca.buscarAgora(SALA, 5000)).toBe(false);
  expect(operacoes).not.toHaveBeenCalled();
  ligada = true;
  for (const falha of [new Error('caiu'), new RespostaInvalida('formato')]) {
    operacoes.mockRejectedValueOnce(falha);
    await expect(busca.buscarAgora(SALA, 5000)).rejects.toThrow();
  }
  operacoes.mockImplementationOnce((_desde, sinal) => presa(sinal));
  const inicio = performance.now();
  await expect(busca.buscarAgora(SALA, 100)).rejects.toThrow();
  expect(performance.now() - inicio).toBeLessThan(2000);
  expect(operacoes.mock.calls.at(-1)![1]!.aborted).toBe(true);
  expect(await busca.buscarAgora(SALA, 5000)).toBe(true);
  expect((await lista()).pontos).toHaveLength(1);

  const semFim = criar(Array.from({ length: 30 }, (_, i) => mudanca(i + 2, i + 1)), undefined, 1);
  await expect(semFim.busca.buscarAgora(SALA, 10_000)).rejects.toThrow();
});

it('antes de encerrar, traz o que falta; a imagem que não vem não leva os pontos junto, dentro do prazo', async () => {
  await criar([registrar(1, 1)]).busca.terminar(SALA, 5000);
  expect((await lista()).pontos).toHaveLength(1);
  const { busca } = criar(
    [mudanca(2, 1, { telas: [tela('/a')] }), registrar(3, 2, { mudancas: [1] }), registrar(4, 3)],
    (_mudanca, _tela, momento, sinal) => (momento === 'antes' ? Promise.resolve(png('x')) : presa(sinal)), 2,
  );
  const inicio = performance.now();
  await busca.terminar(SALA, 2000);
  expect(performance.now() - inicio).toBeLessThan(1900);
  expect((await lista()).pontos).toMatchObject([{ numero: 1 }, { numero: 2, antes: { mudanca: 1, tela: 0 } }, { numero: 3 }]);
  expect((await lista()).pontos[1]).not.toHaveProperty('depois');
});

it('antes de encerrar, a busca de fundo presa numa imagem dá a vez', async () => {
  const { busca, imagem } = criar([mudanca(1, 1, { telas: [tela('/a')] }), registrar(2, 1)], (_mudanca, _tela, _momento, sinal) => presa(sinal));
  busca.buscar(SALA);
  await vi.waitFor(() => expect(imagem).toHaveBeenCalled());
  await busca.terminar(SALA, 2000);
  expect(await lista()).toMatchObject({ pontos: [{ numero: 1 }], foraDaLista: [{ mudanca: 1 }] });
});

it('a VM que troca o número da mudança a cada falha não acumula imagens, e a operação entra na quinta tentativa', async () => {
  let numero = 0;
  const operacoes = vi.fn(async (desde: number) => (desde === 0 ? [mudanca(1, ++numero, { telas: TRES }), registrar(2, 1)] : []));
  const imagem = vi.fn(async (_mudanca: number, posicao: number, momento: string) => {
    if (posicao === 2 && momento === 'depois') throw new Error('500');
    return png('x');
  });
  const busca = new BuscaDePontos({ pontos, pastaDeDados: dados, aoAplicar: () => {}, cliente: () => ({ pontos: operacoes, imagem }) });
  buscas.push(busca);
  for (let tentativa = 1; tentativa < 5; tentativa++) {
    await expect(busca.buscarAgora(SALA, 5000)).rejects.toThrow();
    expect([naPasta(), await cursor()]).toEqual([[], 0]);
  }
  await busca.buscarAgora(SALA, 5000);
  expect(await cursor()).toBe(2);
  expect(naPasta()).toEqual(['5-0-antes.png', '5-0-depois.png', '5-1-antes.png', '5-1-depois.png', '5-2-antes.png']);
  expect((await lista()).foraDaLista).toEqual([{ mudanca: 5, resumo: 'Resumo 5' }]);
});

it('nada é baixado para o que os segredos do projeto recusariam', async () => {
  const { projeto } = await (await criarSala(banco, raiz)).comSegredos('pomar');
  pontos = new Pontos(banco, { comSegredos: async () => ({ projeto, segredos: ['valor-secreto-da-loja-91'] }) });
  const { busca, imagem } = criar([mudanca(1, 1, { telas: [tela('/valor-secreto-da-loja-91'), tela('/b')] })]);
  await busca.buscarAgora(SALA, 5000);
  expect(imagem.mock.calls.map(([, posicao]) => posicao)).toEqual([1, 1]);
  expect(naPasta()).toEqual(['1-1-antes.png', '1-1-depois.png']);
  expect(JSON.stringify(registro.mock.calls)).not.toContain('secreto');
});

it('a sobra de uma queda sai da pasta, e as imagens das mudanças gravadas ficam', async () => {
  await criar([mudanca(1, 1, { telas: [tela('/a')] })]).busca.buscarAgora(SALA, 5000);
  for (const nome of ['7-0-antes.png', '1-0-antes.png.abc.tmp']) writeFileSync(join(pasta(), nome), png('sobra'));
  await criar([registrar(2, 1)]).busca.buscarAgora(SALA, 5000);
  expect(naPasta()).toEqual(['1-0-antes.png', '1-0-depois.png']);
});

it('uma busca por vez em cada sala: a que chega espera, e traz o que surgiu depois', async () => {
  const naVm: OperacaoDePonto[] = [mudanca(1, 1, { telas: [tela('/a', false)] })];
  const porta = Promise.withResolvers<void>();
  const { busca, imagem, operacoes } = criar(naVm, async () => { await porta.promise; return png('x'); });
  busca.buscar(SALA);
  await vi.waitFor(() => expect(imagem).toHaveBeenCalled());
  const agora = [busca.buscarAgora(SALA, 5000), busca.buscarAgora(SALA, 5000)];
  await new Promise((resolver) => setTimeout(resolver, 50));
  expect(operacoes).toHaveBeenCalledOnce();
  naVm.push(registrar(2, 1));
  porta.resolve();
  await Promise.all(agora);
  expect(imagem).toHaveBeenCalledOnce();
  expect((await lista()).pontos).toHaveLength(1);
});

it('com a plataforma parando, `buscarAgora` lança', async () => {
  const { busca, imagem } = criar([mudanca(1, 1, { telas: [tela('/a')] })], (_mudanca, _tela, _momento, sinal) => presa(sinal));
  const agora = expect(busca.buscarAgora(SALA, 5000)).rejects.toThrow();
  await vi.waitFor(() => expect(imagem).toHaveBeenCalled());
  busca.parar();
  await agora;
  await expect(busca.buscarAgora(SALA, 5000)).rejects.toThrow();
});

it('o que passa do máximo de partes continua sozinho depois', async () => {
  const { busca } = criar(Array.from({ length: 25 }, (_, i) => mudanca(i + 1, i + 1)), undefined, 1);
  busca.buscar(SALA);
  await vi.waitFor(async () => expect(await cursor()).toBe(25), { timeout: 10_000 });
});
