import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { abrirBanco, type Banco } from '../../src/banco/banco.js';
import { criarTravas, ErroDeTrava, travasPresas, type Travas } from '../../src/banco/travas.js';
import { criarEsquemaDeTeste, type EsquemaDeTeste } from '../apoio/banco-de-teste.js';

vi.setConfig({ hookTimeout: 30_000 });

// Dois processos: a plataforma e um comando.
let esquema: EsquemaDeTeste;
let bancos: Banco[];
let plataforma: Travas;
let comando: Travas;
beforeAll(async () => {
  esquema = await criarEsquemaDeTeste();
  bancos = [await abrirBanco(esquema.url), await abrirBanco(esquema.url)];
  [plataforma, comando] = bancos.map((banco) => criarTravas(banco, 20)) as [Travas, Travas];
});
afterAll(async () => {
  for (const banco of bancos ?? []) await banco.fechar();
  await esquema?.apagar();
});

/** Uma tarefa que segura a trava até `soltar`. */
async function segurar(travas: Travas, chave: string, compartilhada = false) {
  const { promise, resolve: soltar } = Promise.withResolvers<void>();
  const pegou = Promise.withResolvers<void>();
  const fim = travas.comTrava(chave, { compartilhada, esperaMs: 1000 }, async () => {
    pegou.resolve();
    await promise;
    return 'feito';
  });
  await Promise.race([pegou.promise, fim]);
  return { soltar, fim };
}

it('a exclusiva é de um processo por vez, e quem espera passa do prazo ou entra quando ela é solta', async () => {
  const dono = await segurar(plataforma, 'a');
  const acao = vi.fn(async () => 1);
  await expect(comando.comTrava('a', { esperaMs: 60 }, acao)).rejects.toThrow(ErroDeTrava);
  expect(acao).not.toHaveBeenCalled();
  expect(await comando.comTrava('outra', { esperaMs: 0 }, acao)).toBe(1);
  const espera = comando.comTrava('a', { esperaMs: 5000 }, acao);
  dono.soltar();
  expect(await dono.fim).toBe('feito');
  expect(await espera).toBe(1);
});

it('a compartilhada é de vários, e exclui a exclusiva', async () => {
  const uma = await segurar(plataforma, 'b', true);
  const outra = await segurar(comando, 'b', true);
  await expect(comando.comTrava('b', { esperaMs: 0 }, async () => 1)).rejects.toThrow(ErroDeTrava);
  uma.soltar();
  outra.soltar();
  await Promise.all([uma.fim, outra.fim]);
  expect(await comando.comTrava('b', { esperaMs: 1000 }, async () => 1)).toBe(1);
});

it('o erro da tarefa é o dela, e solta a trava', async () => {
  await expect(plataforma.comTrava('c', { esperaMs: 0 }, async () => { throw new Error('da tarefa'); })).rejects.toThrow('da tarefa');
  expect(await comando.comTrava('c', { esperaMs: 0 }, async () => 1)).toBe(1);
});

it('quem desiste para de esperar', async () => {
  const dono = await segurar(plataforma, 'd');
  const desistencia = new AbortController();
  const espera = comando.comTrava('d', { esperaMs: 60_000, desistir: desistencia.signal }, async () => 1);
  desistencia.abort(new Error('parou'));
  await expect(espera).rejects.toThrow('parou');
  dono.soltar();
  await dono.fim;
});

it('a tarefa pode conferir que a trava ainda é dela, e fica sabendo se a conexão caiu', async () => {
  let pid = 0;
  const comPid: Banco = { ...bancos[0]!, transacao: (tarefa) => bancos[0]!.transacao(async (conexao) => {
    [{ pid }] = await conexao.consultar<{ pid: number }>('SELECT pg_backend_pid() AS pid') as [{ pid: number }];
    return tarefa(conexao);
  }) };
  await criarTravas(comPid).comTrava('f', { esperaMs: 0 }, async (conferir) => {
    await conferir();
    await bancos[1]!.consultar('SELECT pg_terminate_backend($1)', [pid]);
    await expect(conferir()).rejects.toThrow('a reserva se perdeu');
  });
});

it('se a conexão cai depois de a tarefa terminar, vale o que ela fez', async () => {
  const semFim: Banco = { ...bancos[0]!, transacao: async (tarefa) => { await tarefa(bancos[0]!); throw new Error('a conexão caiu'); } };
  expect(await criarTravas(semFim).comTrava('e', { esperaMs: 0 }, async () => 'feito')).toBe('feito');
});

it('diz quais estão presas, também por outro processo, sem pegá-las', async () => {
  const dono = await segurar(comando, 'presa');
  expect(await travasPresas(bancos[0]!, ['presa', 'solta', 'a'])).toEqual(['presa']);
  dono.soltar();
  await dono.fim;
  expect(await travasPresas(bancos[0]!, ['presa', 'solta'])).toEqual([]);
  expect(await travasPresas(bancos[0]!, [])).toEqual([]);
});
