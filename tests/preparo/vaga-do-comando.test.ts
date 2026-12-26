import { randomBytes } from 'node:crypto';
import { rmSync } from 'node:fs';
import { afterAll, beforeAll, beforeEach, expect, it } from 'vitest';
import { abrirBanco, type Banco } from '../../src/banco/banco.js';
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
const exigir = (limites = { ativas: 2, total: 3 }) => exigirVaga({ banco, incus: incus.cliente, limites, projetoId: 'loja' });

it('com vaga entre as ativas e no total, passa; a pausada só conta no total, e o que sobrou do próprio projeto não conta', async () => {
  incus.instancias.set('api-nova-loja', { status: 'Running', config: { 'user.api.imagem': 'v' } });
  await exigir();
  await expect(exigir({ ativas: 1, total: 3 })).rejects.toThrow(/1 de 1 salas ativas/);
  await expect(exigir({ ativas: 2, total: 2 })).rejects.toThrow(/2 de 2 no total/);
});

it('um preparo por vez: o de outro projeto e o da plataforma impedem', async () => {
  incus.instancias.set('preparo-horta-0000000a', { status: 'Running', config: { 'user.api.preparo': '1' } });
  await expect(exigir()).rejects.toThrow(/Outro projeto/);
  incus.instancias.get('preparo-horta-0000000a')!.status = 'Stopped'; // espera uma resposta
  await exigir();
  await banco.consultar(`INSERT INTO preparos (id, projeto_id, tipo, estado, repositorio, branch, modelo, teto_usd) VALUES ('0000000a', 'loja', 'completo', 'provando', 'r', 'main', 'm', 10)`);
  await expect(exigir()).rejects.toThrow(/preparando este projeto/);
});
