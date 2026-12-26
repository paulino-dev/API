import { randomBytes } from 'node:crypto';
import { rmSync } from 'node:fs';
import { afterAll, beforeAll, beforeEach, expect, it } from 'vitest';
import { abrirBanco, type Banco } from '../../src/banco/banco.js';
import { criarTravas } from '../../src/banco/travas.js';
import { Trocas } from '../../src/preparo/troca.js';
import { exigirVaga } from '../../src/preparo/vaga-do-comando.js';
import { Projetos } from '../../src/projetos/projetos.js';
import { criarCifra } from '../../src/seguranca/cifra.js';
import { criarEsquemaDeTeste, type EsquemaDeTeste } from '../apoio/banco-de-teste.js';
import { incusFalso } from '../apoio/incus-falso.js';
import { criarRaizDeTeste, DADOS } from '../apoio/projeto-de-teste.js';

let raiz: string;
let esquema: EsquemaDeTeste | undefined;
let banco: Banco;
let incus: ReturnType<typeof incusFalso>;
beforeAll(async () => {
  raiz = criarRaizDeTeste();
  esquema = await criarEsquemaDeTeste();
  banco = await abrirBanco(esquema.url);
  await new Projetos(banco, criarCifra(randomBytes(32)), raiz).criar(DADOS);
});
afterAll(async () => {
  await banco?.fechar();
  await esquema?.apagar();
  rmSync(raiz, { recursive: true, force: true });
});
beforeEach(() => {
  incus = incusFalso();
  sala(1, 'pronta', 'Running');
  sala(2, 'pausada', 'Frozen');
});
const sala = (n: number, estado: string, status: string) => incus.instancias.set(`sala-loja-0000000${n}`, { status, config: { 'user.api.projeto': 'loja', 'user.api.estado': estado } });
const exigir = (limites = { ativas: 2, total: 3 }) => exigirVaga({ banco, incus: incus.cliente, trocas: { emAndamento: async () => ocupados }, limites, projetoId: 'loja' });
let ocupados: string[] = [];

it('com vaga entre as ativas e no total, passa; a pausada só conta no total, e o que sobrou do próprio projeto não conta', async () => {
  incus.instancias.set('api-nova-loja', { status: 'Running', config: { 'user.api.imagem': 'v' } });
  await exigir();
  await expect(exigir({ ativas: 1, total: 3 })).rejects.toThrow(/1 de 1 salas ativas/);
  await expect(exigir({ ativas: 2, total: 2 })).rejects.toThrow(/2 de 2 no total/);
});

it('um preparo por vez: o da plataforma impede; a VM que sobrou de outro projeto só ocupa uma vaga', async () => {
  incus.instancias.set('preparo-horta-0000000a', { status: 'Running', config: { 'user.api.preparo': '1' } });
  await expect(exigir()).rejects.toThrow(/2 de 2 salas ativas/);
  await exigir({ ativas: 3, total: 4 });
  ocupados = ['horta']; // outro comando
  await expect(exigir({ ativas: 3, total: 4 })).rejects.toThrow(/Outro projeto/);
  ocupados = [];
  incus.instancias.get('preparo-horta-0000000a')!.status = 'Stopped'; // espera uma resposta
  await exigir();
  await banco.consultar(`INSERT INTO preparos (id, projeto_id, tipo, estado, repositorio, branch, modelo, teto_usd) VALUES ('0000000a', 'loja', 'completo', 'provando', 'r', 'main', 'm', 10)`);
  await expect(exigir()).rejects.toThrow(/preparando este projeto/);
  await banco.consultar('DELETE FROM preparos');
});

it('quem está com a vez de um projeto é visto pelos outros, e não por si mesmo; quem só limpa sobras não conta', async () => {
  const travas = criarTravas(banco, 5);
  const [comando, plataforma] = [1, 2].map(() => new Trocas({ incus: incus.cliente, travas, projetos: { imagemEmUso: async () => null, guardarReceita: async () => {}, guardarImagem: async () => {} }, intervaloMs: 5 }));
  await comando!.naVez('loja', async () => {
    expect(await plataforma!.emAndamento(banco)).toEqual(['loja']);
    expect(await comando!.emAndamento(banco)).toEqual([]);
  });
  expect(await plataforma!.emAndamento(banco)).toEqual([]);
  const vistos: string[][] = [];
  incus = incusFalso(async ([operacao]) => { if (operacao === 'delete') vistos.push(await plataforma!.emAndamento(banco)); return undefined; });
  incus.instancias.set('prova-loja-0000000a', { status: 'Running', config: { 'user.api.prova': '1' } });
  await new Trocas({ incus: incus.cliente, travas, projetos: { imagemEmUso: async () => null, guardarReceita: async () => {}, guardarImagem: async () => {} }, intervaloMs: 5 }).terminarTrocas();
  expect(vistos).toEqual([[]]);
  expect(incus.instancias.size).toBe(0);
});

it('o preparo que a plataforma está começando neste instante é visto: a leitura espera por ele', async () => {
  let pedido: Promise<unknown> | undefined;
  await banco.transacao(async (dentro) => {
    await dentro.consultar('LOCK TABLE salas IN SHARE ROW EXCLUSIVE MODE'); // como a reserva da vaga
    pedido = exigir().catch((erro: unknown) => erro);
    await new Promise((resolver) => setTimeout(resolver, 100));
    await dentro.consultar(`INSERT INTO preparos (id, projeto_id, tipo, estado, repositorio, branch, modelo, teto_usd) VALUES ('0000000a', 'loja', 'completo', 'explorando', 'r', 'main', 'm', 10)`);
  });
  expect(await pedido).toMatchObject({ message: expect.stringMatching(/preparando este projeto/) });
  await banco.consultar('DELETE FROM preparos');
});
