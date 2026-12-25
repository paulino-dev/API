import { createHash } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { abrirBanco, type Banco } from '../../src/banco/banco.js';
import { Sessoes } from '../../src/usuarios/sessoes.js';
import { Usuarios, type Usuario } from '../../src/usuarios/usuarios.js';
import { criarEsquemaDeTeste, type EsquemaDeTeste } from '../apoio/banco-de-teste.js';

vi.setConfig({ testTimeout: 30_000, hookTimeout: 30_000 });

let esquema: EsquemaDeTeste | undefined;
let banco: Banco;
let sessoes: Sessoes;
let usuarios: Usuarios;
let ana: Usuario;
beforeAll(async () => {
  esquema = await criarEsquemaDeTeste();
  banco = await abrirBanco(esquema.url);
  sessoes = new Sessoes(banco);
  usuarios = new Usuarios(banco, sessoes);
  ana = await usuarios.criar({ nome: 'Ana', email: 'ana@exemplo.com', senha: 'senha bem longa', papel: 'cliente' });
});
afterAll(async () => {
  await banco?.fechar();
  await esquema?.apagar();
});
beforeEach(() => banco.consultar('DELETE FROM sessoes'));

const vencerEm = (intervalo: string) => banco.consultar('UPDATE sessoes SET vence_em = now() + $1::interval', [intervalo]);
const horasRestantes = async () => {
  const [linha] = await banco.consultar<{ horas: number }>(
    'SELECT (extract(epoch FROM vence_em - now()) / 3600)::float AS horas FROM sessoes',
  );
  return linha!.horas;
};

it('abre com um token de 32 bytes, e o banco só guarda o SHA-256 dele', async () => {
  const token = await sessoes.abrir(ana.id);
  expect(Buffer.from(token, 'base64url')).toHaveLength(32);
  expect(await sessoes.abrir(ana.id)).not.toBe(token);
  expect(await sessoes.obter(token)).toEqual({ usuario: ana });
  const linhas = await banco.consultar<{ resumo_do_token: string }>('SELECT * FROM sessoes');
  expect(linhas.map((linha) => linha.resumo_do_token)).toContain(createHash('sha256').update(token).digest('hex'));
  expect(JSON.stringify(linhas)).not.toContain(token);
});

it('token desconhecido não tem sessão, nem o próprio resumo serve de token', async () => {
  const token = await sessoes.abrir(ana.id);
  for (const outro of ['', 'x', '\0', createHash('sha256').update(token).digest('hex')]) {
    expect(await sessoes.obter(outro)).toBeUndefined();
  }
});

it('vale 7 dias, e a vencida não volta a valer pelo uso', async () => {
  const token = await sessoes.abrir(ana.id);
  expect(await horasRestantes()).toBeCloseTo(7 * 24, 1);
  await vencerEm('-1 second');
  expect(await sessoes.obter(token)).toBeUndefined();
  expect(await sessoes.obter(token)).toBeUndefined();
  await sessoes.abrir(ana.id); // aproveita para apagar as vencidas
  expect(await banco.consultar('SELECT 1 FROM sessoes')).toHaveLength(1);
});

it('o uso renova por mais 7 dias, com no máximo uma gravação por hora', async () => {
  const token = await sessoes.abrir(ana.id);
  await vencerEm('6 days 23 hours 10 minutes');
  await sessoes.obter(token);
  expect(await horasRestantes()).toBeCloseTo(167 + 1 / 6, 1);
  await vencerEm('6 days 22 hours 50 minutes');
  await Promise.all([sessoes.obter(token), sessoes.obter(token)]);
  expect(await horasRestantes()).toBeCloseTo(7 * 24, 1);
});

it('guarda a sala ativa de cada sessão', async () => {
  await banco.consultar(
    `INSERT INTO projetos (id, nome, repositorio, branch, receita, modelo, teto_por_sala_usd)
     VALUES ('p', 'P', 'r', 'main', 'x.json', 'm', 10)`,
  );
  await banco.consultar(`INSERT INTO salas (id, projeto_id, usuario_id, branch, teto_usd) VALUES ('s1', 'p', $1, 'main', 10)`, [ana.id]);
  const [um, dois] = [await sessoes.abrir(ana.id), await sessoes.abrir(ana.id)];
  await sessoes.ativarSala(um, 's1');
  expect(await sessoes.obter(um)).toEqual({ usuario: ana, salaAtiva: 's1' });
  expect(await sessoes.obter(dois)).toEqual({ usuario: ana });
  await sessoes.ativarSala(um, undefined);
  expect(await sessoes.obter(um)).toEqual({ usuario: ana });
});

it('encerrar derruba só aquela sessão e avisa quem pediu, uma vez', async () => {
  const [um, dois] = [await sessoes.abrir(ana.id), await sessoes.abrir(ana.id)];
  const [avisado, cancelado, doOutro] = [vi.fn(), vi.fn(), vi.fn()];
  sessoes.aoCair(um, () => { throw new Error('tela com defeito'); });
  sessoes.aoCair(um, avisado);
  sessoes.aoCair(um, cancelado)();
  sessoes.aoCair(dois, doOutro);
  const registro = vi.spyOn(console, 'error').mockImplementation(() => {});
  await sessoes.encerrar(um);
  await sessoes.encerrar(um);
  expect(registro).toHaveBeenCalledOnce();
  registro.mockRestore();
  expect(avisado).toHaveBeenCalledOnce();
  expect(cancelado).not.toHaveBeenCalled();
  expect(doOutro).not.toHaveBeenCalled();
  expect(await sessoes.obter(um)).toBeUndefined();
  expect(await sessoes.obter(dois)).toBeDefined();
});

it('não abre sessão para quem não existe ou foi desativado, nem durante a desativação', async () => {
  const bia = await usuarios.criar({ nome: 'Bia', email: 'bia@exemplo.com', senha: 'senha bem longa', papel: 'cliente' });
  await expect(sessoes.abrir(crypto.randomUUID())).rejects.toThrow();
  let abertura!: Promise<unknown>;
  await banco.transacao(async (dentro) => {
    await dentro.consultar('UPDATE usuarios SET ativo = false WHERE id = $1', [bia.id]);
    abertura = sessoes.abrir(bia.id).catch((erro: unknown) => erro);
    await new Promise((resolver) => setTimeout(resolver, 100)); // espera a transação terminar
  });
  expect(await abertura).toBeInstanceOf(Error);
  await expect(sessoes.abrir(bia.id)).rejects.toThrow();
  expect(await banco.consultar('SELECT 1 FROM sessoes')).toEqual([]);
});
