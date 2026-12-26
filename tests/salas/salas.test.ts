import { randomBytes } from 'node:crypto';
import { readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { abrirBanco, type Banco } from '../../src/banco/banco.js';
import { Projetos } from '../../src/projetos/projetos.js';
import { recusaDaSala } from '../../src/rotas/salas.js';
import { lerReceita } from '../../src/receita.js';
import { GerenteIncus } from '../../src/salas/gerente-incus.js';
import type { GerenteDeSalas, Panorama, Sala } from '../../src/salas/gerente.js';
import {
  ErroDeAcesso, ErroDeCapacidade, ErroDeConsulta, ErroDeEncerramento, ErroDeEstado, ErroDeImagemBase, ErroDeRetomada, ErroDeSalaDesligada, ErroDeSalaOcupada, Salas, type Limites,
} from '../../src/salas/salas.js';
import { criarCifra } from '../../src/seguranca/cifra.js';
import { Sessoes } from '../../src/usuarios/sessoes.js';
import type { Usuario } from '../../src/usuarios/usuarios.js';
import { abrirSessao, criarEsquemaDeTeste, type EsquemaDeTeste } from '../apoio/banco-de-teste.js';
import { GerenteFalso, novaSala } from '../apoio/gerente-falso.js';
import { incusFalso } from '../apoio/incus-falso.js';
import { criarRaizDeTeste, DADOS } from '../apoio/projeto-de-teste.js';

vi.setConfig({ testTimeout: 30_000, hookTimeout: 30_000 });

const CHEIA = 'Não há capacidade para outra sala agora. Tente de novo mais tarde.';

let raiz: string;
let esquema: EsquemaDeTeste | undefined;
let banco: Banco;
let projetos: Projetos;
let ana: Usuario;
let bia: Usuario;
let dono: Usuario; // o administrador
beforeAll(async () => {
  raiz = criarRaizDeTeste();
  esquema = await criarEsquemaDeTeste();
  banco = await abrirBanco(esquema.url);
  projetos = new Projetos(banco, criarCifra(randomBytes(32)), raiz);
  await projetos.criar({ ...DADOS, id: 'demo', nome: 'Demonstração' });
  await projetos.criar({ ...DADOS, id: 'demo-b', nome: 'Outro' });
  [ana, bia, dono] = [await criarUsuario('Ana', 'cliente'), await criarUsuario('Bia', 'cliente'), await criarUsuario('Dono', 'administrador')];
});
afterAll(async () => {
  await banco?.fechar();
  await esquema?.apagar();
  rmSync(raiz, { recursive: true, force: true });
});
beforeEach(async () => {
  await banco.consultar('TRUNCATE sessoes, salas, clientes_do_projeto CASCADE');
  await banco.consultar('UPDATE projetos SET ativo = true, teto_por_sala_usd = 2.5');
  for (const { id } of [ana, bia]) await projetos.vincular('demo', id);
});
afterEach(() => vi.restoreAllMocks());

async function criarUsuario(nome: string, papel: Usuario['papel']): Promise<Usuario> {
  const [usuario] = await banco.consultar<Usuario>(
    `INSERT INTO usuarios (nome, email, resumo_da_senha, papel) VALUES ($1, lower($1) || '@exemplo.com', 'x', $2)
     RETURNING id, nome, email, papel, ativo`, [nome, papel],
  );
  return usuario!;
}

function montar(gerente: GerenteDeSalas = new GerenteFalso(), limites: Partial<Limites> = {}, prazoDaConsultaMs?: number, terminarEspelho?: (id: string, prazoMs: number) => Promise<void>, terminarAnotacoes?: (id: string, prazoMs: number) => Promise<void>, terminarPontos?: (id: string, prazoMs: number) => Promise<void>) {
  const salas = new Salas({ banco, projetos, gerente, limites: { ativas: 3, total: 8, ...limites }, prazoDaConsultaMs, pastaDeDados: '/dados', terminarEspelho, terminarAnotacoes, terminarPontos });
  const encerradas: string[] = [];
  const avisos: string[] = [];
  salas.aoEncerrar((id) => encerradas.push(id));
  salas.aoPausar((id) => avisos.push(`pausou ${id}`));
  salas.aoRetomar(({ sala: { id, estado }, endereco }) => avisos.push(`retomou ${id} ${estado} ${endereco.host}`));
  return { salas, encerradas, avisos };
}

const linhas = () => banco.consultar<{ id: string; aberta: boolean; commit: string }>(
  'SELECT id, encerrada_em IS NULL AS aberta, commit FROM salas ORDER BY criada_em',
);
const inserirSala = (id: string, usuario: Usuario, projetoId = 'demo') => banco.consultar(
  `INSERT INTO salas (id, projeto_id, usuario_id, branch, teto_usd) VALUES ($1, $2, $3, 'main', 2.5)`, [id, projetoId, usuario.id],
);

describe('abrir', () => {
  it('grava o dono antes de pedir a criação, e devolve o que o banco e o Incus dizem dela', async () => {
    const gerente = new GerenteFalso();
    const criar = gerente.criar.bind(gerente);
    let antes: unknown;
    gerente.criar = async (projeto, id) => {
      antes = await linhas();
      return criar(projeto, id);
    };
    const { salas } = montar(gerente);
    const sala = await salas.abrir(ana, 'demo');
    expect(sala.id).toMatch(/^[0-9a-f]{8}$/);
    expect(antes).toEqual([{ id: sala.id, aberta: true, commit: '' }]);
    expect(sala).toMatchObject({
      projetoId: 'demo', projetoNome: 'Demonstração', donoId: ana.id, donoNome: 'Ana', estado: 'criando', etapa: 'vm',
      branch: 'main', commit: '', tetoUsd: 2.5, gastoUsd: 0, usadaEm: expect.stringMatching(/^\d{4}-.*Z$/),
    });
    expect(gerente.criadas).toEqual([{ id: sala.id, projetoId: 'demo' }]);
    expect(await salas.obter(ana, sala.id)).toEqual(sala);
  });

  it('a mesma pessoa pode ter várias, cada uma com o teto que o projeto tinha ao abrir', async () => {
    const { salas } = montar();
    const primeira = await salas.abrir(ana, 'demo');
    await projetos.alterar('demo', { tetoPorSalaUsd: 7 });
    const segunda = await salas.abrir(ana, 'demo');
    expect((await salas.listar(ana)).map(({ id, tetoUsd }) => [id, tetoUsd])).toEqual([[segunda.id, 7], [primeira.id, 2.5]]);
  });

  it('exige vínculo e projeto ativo, com a mesma resposta de um projeto que não existe; o administrador abre qualquer um', async () => {
    const gerente = new GerenteFalso();
    gerente.imagens = ['demo', 'demo-b'];
    const { salas } = montar(gerente);
    const recusar = async (usuario: Usuario, projetoId: string) => {
      const erro = await salas.abrir(usuario, projetoId).then(() => expect.unreachable(), (e: unknown) => e);
      expect(erro).toBeInstanceOf(ErroDeAcesso);
      expect((erro as Error).message).toBe('Projeto não encontrado.');
    };
    for (const id of ['demo-b', 'nao-existe', '\0', '']) await recusar(ana, id);
    await projetos.alterar('demo', { ativo: false });
    await recusar(ana, 'demo');
    await recusar(dono, 'demo');
    expect(gerente).toMatchObject({ criadas: [], consultas: 0 });
    expect((await salas.abrir(dono, 'demo-b')).projetoNome).toBe('Outro');
  });

  it('sem imagem base, diz que o projeto não está pronto, sem reservar', async () => {
    const gerente = new GerenteFalso();
    gerente.imagens = ['demo-b'];
    const erro = await montar(gerente).salas.abrir(ana, 'demo').then(() => expect.unreachable(), (e: unknown) => e);
    expect(erro).toBeInstanceOf(ErroDeImagemBase);
    expect((erro as Error).message).toBe('Este projeto ainda não está pronto para abrir salas. Fale com a equipe.');
    expect(await linhas()).toEqual([]);
  });

  it('se a criação nem começar, a linha é encerrada', async () => {
    const gerente = new GerenteFalso();
    gerente.criar = async () => { throw new Error('não começou'); };
    const { salas } = montar(gerente);
    await expect(salas.abrir(ana, 'demo')).rejects.toThrow('não começou');
    expect(await linhas()).toMatchObject([{ aberta: false }]);
    expect(await salas.listar(ana)).toEqual([]);
  });

  it('com o Incus fora do ar, ou lento demais, falha sem reservar e sem mostrar o detalhe', async () => {
    const registro = vi.spyOn(console, 'error').mockImplementation(() => {});
    for (const resposta of [() => Promise.reject(new Error('incus\nfora do ar')), () => new Promise<never>(() => {})]) {
      const gerente = new GerenteFalso();
      gerente.consultar = resposta;
      const erro = await montar(gerente, {}, 50).salas.abrir(ana, 'demo').then(() => expect.unreachable(), (e: unknown) => e);
      expect(erro).toBeInstanceOf(ErroDeConsulta);
      expect((erro as Error).message).toBe('Não foi possível consultar as salas agora. Tente de novo em instantes.');
      expect(gerente.criadas).toEqual([]);
    }
    expect(await linhas()).toEqual([]);
    expect(registro.mock.calls.map(([, detalhe]) => detalhe)).toEqual(['incus fora do ar', 'a consulta não terminou em 50 ms']);
  });
});

describe('a branch da sala', () => {
  const [A, B] = ['0000000a', '0000000b'];

  it('a sala guarda o repositório de que abriu, e não o que o projeto tiver depois', async () => {
    const { salas } = montar();
    const { id } = await salas.abrir(ana, 'demo');
    const repositorio = async () => (await banco.consultar('SELECT repositorio FROM salas WHERE id = $1', [id]))[0];
    expect(await repositorio()).toEqual({ repositorio: DADOS.repositorio });
  });

  it('abertas e encerradas trazem o endereço dela e o motivo do atraso', async () => {
    for (const id of [A, B]) await inserirSala(id, ana);
    await banco.consultar(
      `UPDATE salas SET repositorio = 'https://github.com/exemplo/loja.git', branch_commit = 'abc', branch_erro = 'O GitHub recusou.'`,
    );
    await banco.consultar('UPDATE salas SET encerrada_em = now(), branch_erro = NULL WHERE id = $1', [B]);
    const { salas } = montar(new GerenteFalso([novaSala({ id: A })]));
    expect((await salas.abertas()).salas).toMatchObject([
      { id: A, branchNoGithub: `https://github.com/exemplo/loja/tree/sala/${A}`, atrasoDaBranch: 'O GitHub recusou.' },
    ]);
    const [encerrada] = (await salas.encerradas()).salas;
    expect(encerrada).toMatchObject({ id: B, branchNoGithub: `https://github.com/exemplo/loja/tree/sala/${B}` });
    expect(encerrada).not.toHaveProperty('atrasoDaBranch');
    await banco.consultar('UPDATE salas SET branch_commit = NULL');
    expect((await salas.abertas()).salas[0]).not.toHaveProperty('branchNoGithub'); // ainda não foi criada
  });

  describe('a busca dos commits', () => {
    async function comBuscaPresa(estado: Sala['estado'] = 'pronta') {
      await inserirSala(A, ana);
      const gerente = new GerenteFalso([novaSala({ id: A, estado })], { host: '10.77.0.9', porta: 80 });
      const { salas } = montar(gerente);
      const presa = Promise.withResolvers<'commits'>();
      const buscar = vi.spyOn(gerente, 'guardarCommits').mockReturnValueOnce(presa.promise);
      const busca = salas.guardarCommits(A, '/d');
      busca.catch(() => {});
      await vi.waitFor(() => expect(buscar).toHaveBeenCalled());
      return { gerente, salas, presa, busca, buscar };
    }

    it('a pausa fica para a próxima conferência, e a retomada espera a vez', async () => {
      const { gerente, salas, presa, busca } = await comBuscaPresa();
      await salas.pausar(A);
      expect(gerente.pausadas).toEqual([]);
      gerente.mudar(A, 'pausada');
      const retomada = salas.retomar(ana, A);
      await new Promise((resolver) => setTimeout(resolver, 50));
      expect(gerente.retomadas).toEqual([]);
      presa.resolve('commits');
      expect(await busca).toBe('commits');
      await retomada;
      expect(gerente.retomadas).toEqual([A]);
    });

    it('quem encerra não espera por ela, que é desfeita como se a sala estivesse ocupada', async () => {
      const { gerente, salas, busca, buscar } = await comBuscaPresa();
      await salas.encerrar(ana, A);
      await expect(busca).rejects.toBeInstanceOf(ErroDeSalaOcupada);
      expect(buscar.mock.calls[0]![2]!.aborted).toBe(true);
      expect(gerente.destruidas).toEqual([A]);
    });

    it('com outra operação na sala, nem começa', async () => {
      const { gerente, salas, presa, busca } = await comBuscaPresa();
      await expect(salas.guardarCommits(A, '/d')).rejects.toBeInstanceOf(ErroDeSalaOcupada);
      presa.resolve('commits');
      await busca;
      gerente.guardarCommits = async () => { throw new Error('git quebrou'); };
      await expect(salas.guardarCommits(A, '/d')).rejects.toThrow('git quebrou');
    });
  });
});

describe('capacidade', () => {
  const comEstados = (...estados: Parameters<typeof novaSala>[0][]) =>
    new GerenteFalso(estados.map((campos, i) => novaSala({ id: `0000000${i}`, ...campos })));

  it('dois pedidos simultâneos na última vaga: só um abre', async () => {
    for (let i = 0; i < 5; i++) {
      await banco.consultar('TRUNCATE salas CASCADE');
      const gerente = new GerenteFalso();
      const { salas } = montar(gerente, { ativas: 2 });
      await salas.abrir(bia, 'demo');
      const respostas = await Promise.allSettled([salas.abrir(ana, 'demo'), salas.abrir(bia, 'demo'), salas.abrir(ana, 'demo')]);
      expect(respostas.map(({ status }) => status).sort()).toEqual(['fulfilled', 'rejected', 'rejected']);
      for (const { reason } of respostas.filter((r) => r.status === 'rejected')) {
        expect(reason).toBeInstanceOf(ErroDeCapacidade);
        expect(reason.message).toBe(CHEIA);
      }
      expect(gerente.criadas).toHaveLength(2);
      expect(await linhas()).toHaveLength(2);
    }
  });

  it('as ativas são as em criação e as prontas', async () => {
    const cheia = comEstados({ estado: 'pronta' }, { estado: 'criando' });
    await expect(montar(cheia, { ativas: 2 }).salas.abrir(ana, 'demo')).rejects.toThrow(CHEIA);
    const comVaga = comEstados({ estado: 'pronta' }, { estado: 'pausada' }, { estado: 'falhou' });
    await montar(comVaga, { ativas: 2 }).salas.abrir(ana, 'demo');
  });

  it('o total conta também as pausadas, as com falha, as sem dono e o que o Incus ainda cria ou remove', async () => {
    const gerente = comEstados({ estado: 'pausada' }, { estado: 'falhou' });
    gerente.ocupantesSemSala = ['ffffffff'];
    await inserirSala('00000000', ana); // a outra é sem dono
    await expect(montar(gerente, { total: 3 }).salas.abrir(ana, 'demo')).rejects.toThrow(CHEIA);
    await montar(gerente, { total: 4 }).salas.abrir(ana, 'demo');
  });

  it('o que ainda não tem configuração no Incus conta como ativo', async () => {
    const gerente = new GerenteFalso();
    gerente.ocupantesSemSala = ['ffffffff'];
    await expect(montar(gerente, { ativas: 1 }).salas.abrir(ana, 'demo')).rejects.toThrow(CHEIA);
  });

  describe('com um preparo', () => {
    const inserirPreparo = (id: string, estado: string, projetoId = 'demo') => banco.consultar(
      `INSERT INTO preparos (id, projeto_id, tipo, estado, repositorio, branch, modelo, teto_usd) VALUES ($1, $2, 'completo', $3, 'r', 'main', 'm', 10)`,
      [id, projetoId, estado]);
    const comecar = (id: string) => async (dentro: Banco) => (
      (await dentro.consultar(`UPDATE preparos SET estado = 'explorando' WHERE id = $1 RETURNING id`, [id])).length > 0);
    afterEach(async () => void await banco.consultar('DELETE FROM preparos'));

    it.each(['explorando', 'provando', 'estudando'])('%s, ocupa uma vaga mesmo sem VM; com a dele no Incus, continua sendo uma', async (estado) => {
      await inserirPreparo('0000000f', estado);
      const gerente = new GerenteFalso();
      gerente.ocupantesSemSala = ['preparo:demo'];
      for (const cada of [new GerenteFalso(), gerente]) {
        await expect(montar(cada, { ativas: 1 }).salas.abrir(ana, 'demo')).rejects.toThrow(CHEIA);
        await montar(cada, { ativas: 2 }).salas.abrir(ana, 'demo');
        await banco.consultar('TRUNCATE salas CASCADE');
      }
    });

    it.each(['na-fila', 'aguardando', 'pronto', 'interrompido'])('%s, não ocupa', async (estado) => {
      await inserirPreparo('0000000f', estado);
      await montar(new GerenteFalso(), { ativas: 1 }).salas.abrir(ana, 'demo');
    });

    it('a reserva dele só acontece com vaga, e uma sala ao mesmo tempo não a toma', async () => {
      await inserirPreparo('0000000f', 'na-fila');
      const cheia = montar(comEstados({ estado: 'pronta' }), { ativas: 1 }).salas;
      expect(await cheia.reservarPreparo('demo', comecar('0000000f'))).toEqual({ motivo: 'esperando uma vaga entre as salas ativas' });
      const { salas } = montar(new GerenteFalso(), { ativas: 1 });
      const [reservou, abriu] = await Promise.allSettled([salas.reservarPreparo('demo', comecar('0000000f')), salas.abrir(ana, 'demo')]);
      expect([reservou.status === 'fulfilled' && reservou.value, abriu.status === 'fulfilled'].filter(Boolean)).toHaveLength(1);
    });

    it('o que sobrou do preparo de outro projeto ocupa uma vaga, mas não segura a fila; o do próprio precisa sair antes', async () => {
      await inserirPreparo('0000000f', 'na-fila');
      const gerente = new GerenteFalso();
      gerente.ocupantesSemSala = ['preparo:demo-b'];
      expect(await montar(gerente, { ativas: 1 }).salas.reservarPreparo('demo', comecar('0000000f'))).toEqual({ motivo: expect.stringMatching(/vaga.*sobr.*demo-b/) });
      expect(await montar(gerente, { ativas: 2 }).salas.reservarPreparo('demo', comecar('0000000f'))).toBe(true);
      await banco.consultar(`UPDATE preparos SET estado = 'na-fila'`);
      gerente.ocupantesSemSala = ['preparo:demo'];
      expect(await montar(gerente, { ativas: 3 }).salas.reservarPreparo('demo', comecar('0000000f'))).toEqual({ motivo: expect.stringMatching(/máquina de teste.*deste projeto/), soDesteProjeto: true });
      gerente.ocupantesSemSala = [];
      expect(await montar(gerente, { ativas: 1 }).salas.reservarPreparo('demo', comecar('0000000f'))).toBe(true);
    });

    it('com o Incus fora, a mesma falha é registrada uma vez; depois de voltar, de novo', async () => {
      const registro = vi.spyOn(console, 'error').mockImplementation(() => {});
      const gerente = new GerenteFalso();
      const { salas } = montar(gerente);
      const consultar = vi.spyOn(gerente, 'consultar').mockRejectedValue(new Error('incus fora do ar'));
      const tentar = () => salas.reservarPreparo('demo', async () => true).catch(() => {});
      for (let i = 0; i < 3; i++) await tentar();
      expect(registro).toHaveBeenCalledOnce();
      consultar.mockRestore();
      await tentar();
      vi.spyOn(gerente, 'consultar').mockRejectedValue(new Error('incus fora do ar'));
      await tentar();
      expect(registro).toHaveBeenCalledTimes(2);
      registro.mockRestore();
    });

    it('com um em andamento, os clientes ficam com as outras duas', async () => {
      await inserirPreparo('0000000f', 'provando');
      const { salas } = montar();
      await salas.abrir(ana, 'demo');
      await salas.abrir(bia, 'demo');
      await expect(salas.abrir(bia, 'demo')).rejects.toThrow(CHEIA);
    });
  });

  it('a falha que nem chegou a criar a VM não ocupa vaga', async () => {
    const gerente = new GerenteFalso([novaSala({ estado: 'falhou' })]);
    const panorama = gerente.panorama.bind(gerente);
    gerente.panorama = (salas) => ({ ...panorama(salas), ocupantes: [] });
    await inserirSala(novaSala().id, ana);
    await montar(gerente, { ativas: 1, total: 1 }).salas.abrir(ana, 'demo');
  });

  it('a linha reservada que o Incus ainda não mostra conta', async () => {
    const gerente = new GerenteFalso();
    const { salas } = montar(gerente, { ativas: 1 });
    const consulta = Promise.withResolvers<Panorama>();
    const consultar = vi.spyOn(gerente, 'consultar').mockReturnValueOnce(consulta.promise);
    const segunda = salas.abrir(bia, 'demo');
    await vi.waitFor(() => expect(consultar).toHaveBeenCalledOnce());
    await salas.abrir(ana, 'demo'); // reserva enquanto a listagem da outra, já vazia, não chega
    consulta.resolve(gerente.panorama([]));
    await expect(segunda).rejects.toThrow(CHEIA);
  });

  it('a que caiu entre a linha e a instância não prende a vaga', async () => {
    await inserirSala('0000000a', bia);
    const { salas, encerradas } = montar(new GerenteFalso(), { ativas: 1, total: 1 });
    const { id } = await salas.abrir(ana, 'demo');
    expect(await linhas()).toEqual([{ id: '0000000a', aberta: false, commit: '' }, { id, aberta: true, commit: '' }]);
    expect(encerradas).toEqual(['0000000a']);
  });
});

describe('o que a página de início mostra', () => {
  const [A, B] = ['0000000a', '0000000b'];
  it.each<[string, Partial<Limites>, Sala['estado'], boolean]>([
    ['há vaga', { ativas: 2 }, 'pronta', false],
    ['as ativas acabaram', { ativas: 1 }, 'pronta', true],
    ['a pausada não ocupa vaga entre as ativas', { ativas: 1 }, 'pausada', false],
    ['o total acabou', { total: 1 }, 'pausada', true],
  ])('%s', async (_caso, limites, estado, semVaga) => {
    const { salas } = montar(new GerenteFalso([novaSala({ id: A, estado })]), limites);
    await inserirSala(A, bia); // de outra pessoa: a vaga é de todos
    expect(await salas.inicio(ana)).toEqual({ salas: [], semVaga });
    expect((await salas.inicio(bia)).salas).toMatchObject([{ id: A, estado }]);
  });

  it('consulta o Incus no máximo a cada 2 s, mas mostra logo o que mudou pela plataforma', async () => {
    const gerente = new GerenteFalso([novaSala({ id: A }), novaSala({ id: B })], { host: '10.77.0.9', porta: 80 });
    for (const id of [A, B]) await inserirSala(id, ana);
    const { salas } = montar(gerente);
    const estados = async () => (await salas.inicio(ana)).salas.map(({ id, estado }) => `${id} ${estado}`).sort();
    await Promise.all([estados(), estados(), salas.inicio(bia)]);
    expect(await estados()).toEqual([`${A} pronta`, `${B} pronta`]);
    expect(gerente.consultas).toBe(1);
    await salas.pausar(A);
    expect(await estados()).toEqual([`${A} pausada`, `${B} pronta`]);
    await salas.retomar(ana, A);
    expect(await estados()).toEqual([`${A} pronta`, `${B} pronta`]);
    await salas.encerrar(ana, B);
    expect(await estados()).toEqual([`${A} pronta`]);
    const { id } = await salas.abrir(ana, 'demo');
    expect(await estados()).toEqual([`${A} pronta`, `${id} criando`].sort());
    gerente.mudar(id, 'pronta'); // no Incus, sem passar por aqui
    await vi.waitFor(async () => expect(await estados()).toContain(`${id} pronta`), 5000);
  });

  it('a consulta que falha não fica guardada', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const gerente = new GerenteFalso();
    const { salas } = montar(gerente);
    vi.spyOn(gerente, 'consultar').mockRejectedValueOnce(new Error('fora do ar'));
    await expect(salas.inicio(ana)).rejects.toBeInstanceOf(ErroDeConsulta);
    expect(await salas.inicio(ana)).toEqual({ salas: [], semVaga: false });
  });
});

describe('acesso', () => {
  const ID = novaSala().id;
  let gerente: GerenteFalso;
  let salas: Salas;
  let encerradas: string[];
  beforeEach(async () => {
    gerente = new GerenteFalso([novaSala()], { host: '10.77.0.5', porta: 5133 });
    ({ salas, encerradas } = montar(gerente));
    await inserirSala(ID, ana);
  });

  it('só o dono e o administrador; para os outros, é como se não existisse', async () => {
    for (const usuario of [ana, dono]) {
      expect(await salas.podeAcessar(usuario, ID)).toBe(true);
      expect(await salas.obter(usuario, ID)).toMatchObject({ id: ID, donoNome: 'Ana' });
      expect((await salas.listar(usuario)).map(({ id }) => id)).toEqual([ID]);
      for (const id of ['ffffffff', '', '\0', ID.toUpperCase()]) {
        expect(await salas.podeAcessar(usuario, id)).toBe(false);
        expect(await salas.obter(usuario, id)).toBeUndefined();
      }
    }
    // A Bia está no mesmo projeto.
    expect(await salas.podeAcessar(bia, ID)).toBe(false);
    expect(await salas.obter(bia, ID)).toBeUndefined();
    expect(await salas.listar(bia)).toEqual([]);
    const mensagens = await Promise.all([ID, 'ffffffff', '\0'].map((id) => salas.encerrar(bia, id).catch((erro: unknown) => erro)));
    for (const erro of mensagens) expect(erro).toBeInstanceOf(ErroDeAcesso);
    expect(new Set(mensagens.map((erro) => (erro as Error).message))).toEqual(new Set(['Sala não encontrada.']));
    expect(gerente.destruidas).toEqual([]);
  });

  it('o dono desvinculado do projeto, ou de um projeto desativado, mantém a sala, mas não abre outra', async () => {
    await projetos.desvincular('demo', ana.id);
    await projetos.alterar('demo', { ativo: false });
    expect(await salas.obter(ana, ID)).toMatchObject({ id: ID });
    await expect(salas.abrir(ana, 'demo')).rejects.toBeInstanceOf(ErroDeAcesso);
    await salas.encerrar(ana, ID);
    expect(gerente.destruidas).toEqual([ID]);
  });

  it('encerrar remove a instância, fecha a linha e avisa; a segunda vez não encontra mais', async () => {
    await salas.encerrar(ana, ID);
    expect(await linhas()).toMatchObject([{ id: ID, aberta: false }]);
    expect(encerradas).toEqual([ID]);
    expect(await salas.podeAcessar(ana, ID)).toBe(false);
    await expect(salas.encerrar(ana, ID)).rejects.toBeInstanceOf(ErroDeAcesso);
  });

  it('se a instância não pôde ser removida, a sala continua aberta', async () => {
    const registro = vi.spyOn(console, 'error').mockImplementation(() => {});
    gerente.destruir = async () => { throw new Error('volume ocupado'); };
    await expect(salas.encerrar(ana, ID)).rejects.toBeInstanceOf(ErroDeEncerramento);
    expect(registro.mock.calls.flat().join(' ')).toContain('volume ocupado');
    expect(await linhas()).toMatchObject([{ aberta: true }]);
    expect(encerradas).toEqual([]);
  });

  it('um aviso que falha não impede os outros', async () => {
    const registro = vi.spyOn(console, 'error').mockImplementation(() => {});
    const avisos: string[] = [];
    salas.aoEncerrar(() => { throw new Error('x'); });
    salas.aoEncerrar((id) => avisos.push(id));
    await salas.encerrar(ana, ID);
    expect(avisos).toEqual([ID]);
    expect(registro).toHaveBeenCalledOnce();
  });

  it('a instância sem linha aparece só para o administrador, como "sem dono", e ele pode encerrá-la', async () => {
    gerente.salas = [novaSala(), novaSala({ id: '0000000f', projetoId: '' })];
    expect(await salas.listar(ana)).toHaveLength(1);
    expect(await salas.obter(ana, '0000000f')).toBeUndefined();
    await expect(salas.encerrar(ana, '0000000f')).rejects.toBeInstanceOf(ErroDeAcesso);
    const [comDono, semDono] = await salas.listar(dono);
    expect(comDono!.id).toBe(ID);
    expect(semDono).toMatchObject({ id: '0000000f', donoNome: 'sem dono', tetoUsd: 0, gastoUsd: 0 });
    expect(semDono).not.toHaveProperty('donoId');
    expect(await salas.podeAcessar(dono, '0000000f')).toBe(false); // não há como ser a ativa de uma sessão
    await salas.encerrar(dono, '0000000f');
    expect(gerente.destruidas).toEqual(['0000000f']);
    expect(encerradas).toEqual(['0000000f']);
  });
});

describe('a conta', () => {
  it('traz o projeto, o teto, o gasto e o modelo com que a sala abriu, e some quando ela é encerrada', async () => {
    const { salas } = montar();
    const { id } = await salas.abrir(ana, 'demo');
    const { modelo } = (await projetos.obter('demo'))!;
    await projetos.alterar('demo', { modelo: 'claude-haiku-5-5' });
    await inserirSala('0000000b', ana); // de antes da coluna do modelo
    await banco.consultar('UPDATE salas SET teto_usd = 3 WHERE id = $1', [id]);
    expect(await salas.conta(id)).toEqual({ projetoId: 'demo', modelo, tetoUsd: 3, gastoUsd: 0 });
    expect(await salas.conta('0000000b')).toMatchObject({ modelo: 'claude-haiku-5-5' });
    await projetos.alterar('demo', { modelo });
    await salas.encerrar(ana, id);
    for (const outra of [id, 'ffffffff', '']) expect(await salas.conta(outra)).toBeUndefined();
  });

  it('gravações simultâneas somam, até na sala que acabou de ser encerrada; a que não existe é avisada', async () => {
    const registro = vi.spyOn(console, 'error').mockImplementation(() => {});
    const { salas } = montar();
    await inserirSala('0a1b2c3d', ana);
    await Promise.all(Array.from({ length: 10 }, () => salas.registrarGasto('0a1b2c3d', 0.0000125)));
    expect((await salas.conta('0a1b2c3d'))?.gastoUsd).toBeCloseTo(0.000125, 12);
    await banco.consultar('UPDATE salas SET encerrada_em = now()');
    await salas.registrarGasto('0a1b2c3d', 1);
    const [{ gasto_usd: gasto }] = await banco.consultar<{ gasto_usd: string }>('SELECT gasto_usd FROM salas') as [{ gasto_usd: string }];
    expect(Number(gasto)).toBeCloseTo(1.000125, 12);
    expect(registro).not.toHaveBeenCalled();
    await salas.registrarGasto('ffffffff', 0.5);
    expect(registro).toHaveBeenCalledOnce();
  });
});

describe('o que o Incus diz', () => {
  const ID = novaSala().id;

  it('linha sem instância é encerrada na listagem que deu certo, e uma consulta que falhou não encerra nada', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    await inserirSala(ID, ana);
    const gerente = new GerenteFalso();
    const { salas, encerradas } = montar(gerente);
    vi.spyOn(gerente, 'consultar').mockRejectedValueOnce(new Error('fora do ar'));
    await expect(salas.listar(ana)).rejects.toBeInstanceOf(ErroDeConsulta);
    expect(await linhas()).toMatchObject([{ aberta: true }]);
    expect(encerradas).toEqual([]);
    expect(await salas.listar(ana)).toEqual([]);
    expect(await linhas()).toMatchObject([{ aberta: false }]);
    expect(encerradas).toEqual([ID]);
  });

  it('a instância que o Incus mostra sem configuração não some', async () => {
    await inserirSala(ID, ana);
    const gerente = new GerenteFalso();
    gerente.ocupantesSemSala = [ID];
    await montar(gerente).salas.listar(ana);
    expect(await linhas()).toMatchObject([{ aberta: true }]);
  });

  it('para o administrador, a que o Incus mostra sem configuração aparece sem estado, e pode ser encerrada', async () => {
    await inserirSala(ID, ana);
    const gerente = new GerenteFalso([novaSala({ id: '0000000f', projetoId: '' })]);
    gerente.ocupantesSemSala = [ID];
    const { salas } = montar(gerente);
    const { salas: abertas, semIncus } = await salas.abertas();
    expect(semIncus).toBe(false);
    expect(abertas).toMatchObject([{ id: ID, donoNome: 'Ana', projetoNome: 'Demonstração', tetoUsd: 2.5 }, { id: '0000000f', donoNome: 'sem dono' }]);
    expect(abertas[0]!.estado).toBeUndefined();
    await salas.encerrar(dono, ID);
    expect(gerente.destruidas).toEqual([ID]);
    expect(await linhas()).toMatchObject([{ aberta: false }]);
  });

  it('a que acabou de ser encerrada não aparece como "sem dono", mesmo que o Incus ainda a mostre', async () => {
    await inserirSala(ID, ana);
    const gerente = new GerenteFalso([novaSala(), novaSala({ id: '0000000f', projetoId: '' })]);
    const { salas } = montar(gerente);
    expect((await salas.abertas()).salas.map(({ id }) => id)).toEqual([ID, '0000000f']);
    await banco.consultar('UPDATE salas SET encerrada_em = now()');
    expect((await salas.abertas()).salas.map(({ id }) => id)).toEqual(['0000000f']);
    expect(gerente.consultas).toBe(1); // a mesma consulta ao Incus serviu às duas
  });

  it('listagens simultâneas não encerram a sala que está sendo criada', async () => {
    const gerente = new GerenteFalso();
    const { salas } = montar(gerente);
    const criacao = Promise.withResolvers<void>();
    const criar = gerente.criar.bind(gerente);
    const chamada = vi.spyOn(gerente, 'criar').mockImplementation(async (projeto, id) => (await criacao.promise, criar(projeto, id)));
    const abertura = salas.abrir(ana, 'demo');
    await vi.waitFor(() => expect(chamada).toHaveBeenCalledOnce());
    await Promise.all([salas.listar(ana), salas.listar(dono)]); // a linha já existe, a instância não
    criacao.resolve();
    const { id } = await abertura;
    expect(await linhas()).toEqual([{ id, aberta: true, commit: '' }]);
    expect((await salas.listar(ana)).map((sala) => sala.id)).toEqual([id]);
  });

  it('nem a que foi reservada depois de a listagem começar', async () => {
    const gerente = new GerenteFalso();
    const { salas } = montar(gerente);
    const antiga = Promise.withResolvers<Panorama>();
    const consultar = vi.spyOn(gerente, 'consultar').mockReturnValueOnce(antiga.promise);
    const listagem = salas.listar(ana);
    await vi.waitFor(() => expect(consultar).toHaveBeenCalledOnce());
    await salas.abrir(ana, 'demo');
    antiga.resolve(gerente.panorama([]));
    await listagem;
    expect(await linhas()).toMatchObject([{ aberta: true }]);
  });

  it('destino e prontas: só as que têm dono e respondem num endereço', async () => {
    const gerente = new GerenteFalso([novaSala(), novaSala({ id: '0000000b', estado: 'pausada' }), novaSala({ id: '0000000f' })],
      { host: '10.77.0.5', porta: 5133 });
    await inserirSala(ID, ana);
    await inserirSala('0000000b', ana);
    const { salas } = montar(gerente);
    expect(await salas.destino(ID)).toMatchObject({ sala: { id: ID }, endereco: { host: '10.77.0.5' }, prontidao: { status: 200 } });
    expect(await salas.destino('0000000b')).toBeUndefined();
    expect((await salas.prontas()).map(({ sala }) => sala.id)).toEqual([ID]);
    await salas.encerrar(ana, ID);
    gerente.salas = [novaSala()]; // uma listagem atrasada ainda a mostra
    expect(await salas.destino(ID)).toBeUndefined();
    expect(await salas.renovarDestino(ID)).toBeUndefined();
  });
});

describe('com o gerente de verdade, num Incus falso', () => {
  const COMMIT = 'c'.repeat(40);

  function subir(incus: ReturnType<typeof incusFalso>, obterCodigo?: () => Promise<{ arquivoTar: string; commit: string }>) {
    const gerente = new GerenteIncus({
      incus: incus.cliente,
      lerReceita: ({ receita }) => lerReceita({ arquivo: join(raiz, receita!) }),
      obterCodigo: obterCodigo ?? (async () => {
        const arquivoTar = join(raiz, `${randomBytes(4).toString('hex')}.tar.gz`);
        writeFileSync(arquivoTar, 'pacote');
        return { arquivoTar, commit: COMMIT };
      }),
      verificarProntidao: async () => 200,
      segredosDeTeste: async () => ({}),
      agente: { empacotar: async (destino) => writeFileSync(destino, 'agente'), montarAmbiente: async () => '', responde: async () => true },
      aoObterCodigo: (id, commit) => salas.registrarCommit(id, commit),
      aoConhecerEndereco: (id, endereco) => salas.ocuparEndereco(id, endereco),
    });
    const { salas } = montar(gerente);
    return { gerente, salas };
  }

  beforeEach(() => projetos.alterar('demo', { receita: 'receitas/sem-dados.json', dadosFicticios: null, demonstracao: null }));

  it('a plataforma reiniciada mantém o dono, a sala ativa da sessão, o commit e o gasto', async () => {
    const incus = incusFalso();
    incus.instancias.set('api-base-demo', { status: 'Stopped', config: {} });
    const antes = subir(incus);
    const { id } = await antes.salas.abrir(ana, 'demo');
    const token = await abrirSessao(banco, new Sessoes(banco), ana.id);
    await new Sessoes(banco).ativarSala(token, id);
    await vi.waitFor(async () => expect((await antes.gerente.obter(id))?.estado).toBe('pronta'), 10_000);
    expect(await linhas()).toEqual([{ id, aberta: true, commit: COMMIT }]);
    await banco.consultar('UPDATE salas SET gasto_usd = 1.25 WHERE id = $1', [id]);

    const depois = subir(incus);
    await depois.gerente.recuperar();
    expect(await new Sessoes(banco).obter(token)).toMatchObject({ usuario: { id: ana.id }, salaAtiva: id });
    expect(await depois.salas.obter(ana, id)).toMatchObject({ estado: 'pronta', donoNome: 'Ana', commit: COMMIT, gastoUsd: 1.25, tetoUsd: 2.5 });
    expect(await depois.salas.obter(bia, id)).toBeUndefined();
    expect((await depois.salas.destino(id))?.endereco).toEqual({ host: '10.77.0.23', porta: 5000 });
  });

  it('a que caiu durante a criação volta como falha, com o mesmo dono', async () => {
    const incus = incusFalso();
    incus.instancias.set('api-base-demo', { status: 'Stopped', config: {} });
    const antes = subir(incus, () => new Promise(() => {}));
    const { id } = await antes.salas.abrir(ana, 'demo');
    await vi.waitFor(async () => expect((await antes.gerente.obter(id))?.etapa).toBe('codigo'));
    const depois = subir(incus);
    await depois.gerente.recuperar();
    expect(await depois.salas.obter(ana, id)).toMatchObject({ estado: 'falhou', donoNome: 'Ana' });
    await depois.salas.encerrar(ana, id);
    expect([...incus.instancias.keys()]).toEqual(['api-base-demo']);
  });

  it.each(['Running', 'Frozen', 'Stopped'])('a da fatia 2, %s, sem dono nem portão: o administrador a vê, encerra, e as alterações ficam guardadas', async (status) => {
    const incus = incusFalso();
    incus.instancias.set('sala-demo-0000000f', { status, config: {
      'user.api.projeto': 'demo', 'user.api.branch': 'main', 'user.api.estado': 'pronta', 'user.api.criada-em': '2026-12-24T10:00:00.000Z',
      'user.api.aplicacao': '{"porta":5000,"caminho":"/","status":200}',
    } });
    const { gerente } = subir(incus);
    const salas = new Salas({ banco, projetos, gerente, limites: { ativas: 3, total: 8 }, pastaDeDados: raiz });
    expect((await salas.abertas()).salas).toMatchObject([{ id: '0000000f', donoNome: 'sem dono' }]);
    expect(await salas.encerrar(dono, '0000000f')).toEqual({ alteracoes: 'guardadas' });
    expect(readFileSync(join(raiz, 'salas/0000000f/alteracoes.patch'), 'utf8')).toBe(incus.patch);
    expect(incus.instancias.size).toBe(0);
    rmSync(join(raiz, 'salas'), { recursive: true });
  });

  it('o endereço da sala apagada por fora, entregue à VM de outra, deixa de servir a antiga', async () => {
    let apagar: (() => void) | undefined;
    const incus = incusFalso(([operacao]) => {
      if (operacao === 'copy') apagar?.(); // depois da listagem que abriu a segunda: a plataforma ainda não sabe
      return undefined;
    });
    incus.instancias.set('api-base-demo', { status: 'Stopped', config: {} });
    const { salas, gerente } = subir(incus);
    const abrir = async (usuario: Usuario) => {
      const { id } = await salas.abrir(usuario, 'demo');
      await vi.waitFor(async () => expect((await gerente.obter(id))?.estado).toBe('pronta'), 10_000);
      return id;
    };
    const antiga = await abrir(ana);
    expect((await salas.destino(antiga))?.endereco.host).toBe('10.77.0.23');
    apagar = () => incus.instancias.delete(`sala-demo-${antiga}`);
    const nova = await abrir(bia);
    vi.spyOn(gerente, 'consultar').mockReturnValue(new Promise(() => {})); // só a memória responde
    expect(await salas.destino(antiga)).toBeUndefined();
    vi.mocked(gerente.consultar).mockRestore();
    expect((await salas.destino(nova))?.endereco.host).toBe('10.77.0.23');
  });
});

describe('pausa e retomada', () => {
  const [A, B, C] = ['0000000a', '0000000b', '0000000c'];
  const DESTINO = { host: '10.77.0.9', porta: 80 };
  async function comSalas(estados: Record<string, Sala['estado']>, limites?: Partial<Limites>) {
    const gerente = new GerenteFalso(Object.entries(estados).map(([id, estado]) => novaSala({ id, estado })), DESTINO);
    for (const id of Object.keys(estados)) await inserirSala(id, ana);
    return { gerente, ...montar(gerente, limites) };
  }
  const estadoDe = (gerente: GerenteFalso, id: string) => gerente.salas.find((sala) => sala.id === id)?.estado;

  it('pausar tira a sala do ar antes de congelá-la, e retomar a devolve só no fim', async () => {
    const { gerente, salas, avisos } = await comSalas({ [A]: 'pronta' });
    expect(await salas.situacao(A)).toMatchObject({ pronta: { endereco: DESTINO }, pausada: false });
    const pausar = gerente.pausar.bind(gerente);
    gerente.pausar = async (id) => {
      expect(avisos).toEqual([`pausou ${A}`]);
      expect(await salas.situacao(A)).toEqual({ pronta: undefined, pausada: true });
      return pausar(id);
    };
    await salas.pausar(A);
    expect(estadoDe(gerente, A)).toBe('pausada');
    const retomar = gerente.retomar.bind(gerente);
    gerente.retomar = async (...argumentos) => {
      const pronta = await retomar(...argumentos);
      expect(await salas.destino(A)).toBeUndefined();
      return pronta;
    };
    await salas.retomar(ana, A);
    expect(avisos).toEqual([`pausou ${A}`, `retomou ${A} pronta ${DESTINO.host}`]);
    expect((await salas.destino(A))?.endereco).toEqual(DESTINO);
  });

  it('sabe da pausada também depois de um reinício', async () => {
    const { salas } = await comSalas({ [A]: 'pausada' });
    expect(await salas.situacao(A)).toEqual({ pronta: undefined, pausada: true });
    await salas.retomar(ana, A);
    expect(await salas.situacao(A)).toMatchObject({ pronta: { sala: { id: A } }, pausada: false });
  });

  it('a pausa que falha devolve a sala ao ar', async () => {
    const { gerente, salas, avisos } = await comSalas({ [A]: 'pronta' });
    gerente.pausar = async () => { throw new Error('incus ocupado'); };
    await expect(salas.pausar(A)).rejects.toThrow('incus ocupado');
    expect(avisos).toEqual([`pausou ${A}`, `retomou ${A} pronta ${DESTINO.host}`]);
    expect(await salas.destino(A)).toBeDefined();
  });

  it('só pausa a que está pronta', async () => {
    const { gerente, salas, avisos } = await comSalas({ [A]: 'criando', [B]: 'falhou', [C]: 'pausada' });
    for (const id of [A, B, C]) await salas.pausar(id);
    expect([gerente.pausadas, avisos]).toEqual([[], []]);
  });

  it('o uso que chega durante a pausa prevalece: a sala volta sozinha, sem perder a vaga', async () => {
    const { gerente, salas, avisos } = await comSalas({ [A]: 'pronta' }, { ativas: 1 });
    let usada = false;
    const pausar = gerente.pausar.bind(gerente);
    let abertura: Promise<unknown> | undefined;
    gerente.pausar = async (id) => {
      await pausar(id);
      usada = true;
      abertura = salas.abrir(ana, 'demo').catch((erro: unknown) => erro);
      expect(await abertura).toBeInstanceOf(ErroDeCapacidade);
    };
    await salas.pausar(A, () => usada);
    expect(estadoDe(gerente, A)).toBe('pronta');
    expect(avisos.at(-1)).toBe(`retomou ${A} pronta ${DESTINO.host}`);
    expect(abertura).toBeDefined();
  });

  it('o uso que chega logo antes nem deixa a pausa começar', async () => {
    const { gerente, salas, avisos } = await comSalas({ [A]: 'pronta' });
    await salas.pausar(A, () => true);
    expect([gerente.pausadas, avisos]).toEqual([[], []]);
  });

  it('sem vaga, retomar recusa com a mensagem de capacidade, e a sala continua pausada', async () => {
    const { gerente, salas, avisos } = await comSalas({ [A]: 'pausada', [B]: 'pronta' }, { ativas: 1 });
    const erro = await salas.retomar(ana, A).then(() => expect.unreachable(), (e: unknown) => e);
    expect(erro).toBeInstanceOf(ErroDeCapacidade);
    expect((erro as Error).message).toBe(CHEIA);
    expect([estadoDe(gerente, A), avisos]).toEqual(['pausada', []]);
    await salas.pausar(B);
    await salas.retomar(ana, A);
    expect(estadoDe(gerente, A)).toBe('pronta');
  });

  it('uma abertura e uma retomada na última vaga: só uma passa, e a que está sendo retomada conta', async () => {
    for (let i = 0; i < 5; i++) {
      await banco.consultar('TRUNCATE sessoes, salas CASCADE');
      const { salas } = await comSalas({ [A]: 'pausada' }, { ativas: 1 });
      const fins = await Promise.allSettled([salas.abrir(ana, 'demo'), salas.retomar(ana, A)]);
      expect(fins.map(({ status }) => status).sort()).toEqual(['fulfilled', 'rejected']);
    }
    await banco.consultar('TRUNCATE sessoes, salas CASCADE');
    const { gerente, salas } = await comSalas({ [A]: 'pausada', [B]: 'pausada' }, { ativas: 1 });
    const demora = Promise.withResolvers<void>();
    const retomar = gerente.retomar.bind(gerente);
    const chamada = vi.spyOn(gerente, 'retomar').mockImplementation(async (...argumentos) => {
      await demora.promise;
      return retomar(...argumentos);
    });
    const primeira = salas.retomar(ana, A);
    await vi.waitFor(() => expect(chamada).toHaveBeenCalled());
    await expect(salas.abrir(ana, 'demo')).rejects.toBeInstanceOf(ErroDeCapacidade);
    await expect(salas.retomar(ana, B)).rejects.toBeInstanceOf(ErroDeCapacidade);
    demora.resolve();
    await primeira;
  });

  it('a abertura que consultou antes de a retomada começar e terminar não toma a vaga dela', async () => {
    const { gerente, salas } = await comSalas({ [A]: 'pausada' }, { ativas: 1 });
    const consultar = gerente.consultar.bind(gerente);
    const solta = Promise.withResolvers<void>();
    vi.spyOn(gerente, 'consultar').mockImplementationOnce(async () => {
      const velho = await consultar();
      await solta.promise;
      return velho;
    });
    const abertura = salas.abrir(ana, 'demo');
    await vi.waitFor(() => expect(gerente.consultar).toHaveBeenCalledOnce());
    await salas.retomar(ana, A);
    solta.resolve();
    await expect(abertura).rejects.toBeInstanceOf(ErroDeCapacidade);
  });

  it('o dono e o administrador juntos: uma retomada só, e os dois são atendidos', async () => {
    const { gerente, salas } = await comSalas({ [A]: 'pausada' });
    await Promise.all([salas.retomar(ana, A), salas.retomar(dono, A), salas.retomar(ana, A)]);
    expect(gerente.retomadas).toEqual([A]);
    await salas.retomar(dono, A); // já estava pronta
    expect(gerente.retomadas).toEqual([A]);
  });

  it('retomar é do dono e do administrador; a de outro é como a que não existe', async () => {
    const { gerente, salas } = await comSalas({ [A]: 'pausada', [B]: 'criando' });
    for (const id of [A, 'ffffffff', '../x']) {
      await expect(salas.retomar(bia, id)).rejects.toEqual(new ErroDeAcesso('Sala não encontrada.'));
    }
    expect(gerente.retomadas).toEqual([]);
    await expect(salas.retomar(ana, B)).rejects.toBeInstanceOf(ErroDeEstado);
  });

  it('a retomada que falha não mostra o detalhe, e solta a vaga', async () => {
    const registro = vi.spyOn(console, 'error').mockImplementation(() => {});
    const { gerente, salas } = await comSalas({ [A]: 'pausada' }, { ativas: 1 });
    vi.spyOn(gerente, 'retomar').mockRejectedValueOnce(new Error('detalhe do incus'));
    const erro = await salas.retomar(ana, A).then(() => expect.unreachable(), (e: unknown) => e);
    expect(erro).toBeInstanceOf(ErroDeRetomada);
    expect((erro as Error).message).not.toContain('detalhe');
    expect(registro.mock.calls.flat().join(' ')).toContain('detalhe do incus');
    expect(await salas.situacao(A)).toMatchObject({ pausada: true });
    await salas.abrir(ana, 'demo');
  });

  it('encerrar durante a retomada ou a pausa termina com a sala destruída', async () => {
    const { gerente, salas, encerradas } = await comSalas({ [A]: 'pausada', [B]: 'pronta' });
    const retomar = vi.spyOn(gerente, 'retomar').mockImplementation((_id, desistir) => new Promise((_, recusar) => {
      desistir!.addEventListener('abort', () => recusar(new Error('desistiu')));
    }));
    const retomada = salas.retomar(ana, A).catch((erro: unknown) => erro);
    await vi.waitFor(() => expect(retomar).toHaveBeenCalled());
    await salas.encerrar(ana, A);
    expect(await retomada).toEqual(new ErroDeAcesso('Sala não encontrada.'));

    const pausar = gerente.pausar.bind(gerente);
    const demora = Promise.withResolvers<void>();
    gerente.pausar = async (id) => { await demora.promise; return pausar(id); };
    const pausa = salas.pausar(B);
    const fim = salas.encerrar(ana, B);
    demora.resolve();
    await Promise.all([pausa, fim]);
    expect(gerente.destruidas).toEqual([A, B]);
    expect(encerradas).toEqual([A, B]);
    await expect(salas.retomar(ana, A)).rejects.toBeInstanceOf(ErroDeAcesso);
  });

  it('encerrar logo depois de pedir a retomada também', async () => {
    const { gerente, salas } = await comSalas({ [A]: 'pausada' });
    const [retomada] = await Promise.allSettled([salas.retomar(ana, A), salas.encerrar(ana, A)]);
    expect(retomada.status === 'fulfilled' || retomada.reason instanceof ErroDeAcesso).toBe(true);
    expect([gerente.destruidas, gerente.salas]).toEqual([[A], []]);
  });

  it('encerrar guarda antes as alterações, e pelo botão a falha não impede', async () => {
    const registro = vi.spyOn(console, 'error').mockImplementation(() => {});
    const { gerente, salas } = await comSalas({ [A]: 'pausada', [B]: 'pronta', [C]: 'falhou' });
    const destruir = gerente.destruir.bind(gerente);
    gerente.destruir = async (id) => { expect(gerente.guardadas.map((g) => g.id)).toContain(A); return destruir(id); };
    await salas.encerrar(ana, A);
    expect(gerente.guardadas).toEqual([{ id: A, destino: `/dados/salas/${A}/alteracoes.patch` }]);
    gerente.guardarAlteracoes = async () => { throw new Error('passou do limite'); };
    await salas.encerrar(ana, B);
    expect(registro.mock.calls.flat().join(' ')).toContain('passou do limite');
    await salas.encerrar(dono, C);
    expect(gerente.destruidas).toEqual([A, B, C]);
  });

  describe('encerrar diz se as alterações foram guardadas', () => {
    const guardadas = async (id: string) => (
      await banco.consultar<{ alteracoes_guardadas: boolean | null }>('SELECT alteracoes_guardadas FROM salas WHERE id = $1', [id])
    )[0]!.alteracoes_guardadas;
    beforeEach(() => void vi.spyOn(console, 'error').mockImplementation(() => {}));

    it.each([
      ['guardadas', async () => true, true],
      ['nenhuma', async () => false, null],
      ['nao-guardadas', async () => { throw new Error('git quebrou'); }, false],
    ])('%s: na resposta, no banco e na lista das encerradas', async (alteracoes, guardar, noBanco) => {
      const { gerente, salas } = await comSalas({ [A]: 'pronta' });
      gerente.guardarAlteracoes = guardar;
      expect(await salas.encerrar(ana, A)).toEqual({ alteracoes });
      expect(await guardadas(A)).toBe(noBanco);
      const [encerrada] = (await salas.encerradas()).salas;
      expect(encerrada!.semCopia).toBe(noBanco === false ? true : undefined);
    });

    it('a que nunca ficou pronta não tinha o que guardar', async () => {
      const { salas } = await comSalas({ [A]: 'falhou' });
      expect(await salas.encerrar(ana, A)).toEqual({ alteracoes: 'nenhuma' });
      expect(await guardadas(A)).toBeNull();
    });

    it('o segundo pedido simultâneo diz o mesmo que o primeiro, sem apagar o que ele gravou', async () => {
      const { gerente, salas } = await comSalas({ [A]: 'pronta' });
      const demora = Promise.withResolvers<void>();
      const deVerdade = gerente.guardarAlteracoes.bind(gerente);
      const guardar = vi.spyOn(gerente, 'guardarAlteracoes').mockImplementationOnce(async () => { await demora.promise; throw new Error('git quebrou'); })
        .mockImplementation(deVerdade);
      const primeiro = salas.encerrar(ana, A);
      await vi.waitFor(() => expect(guardar).toHaveBeenCalled());
      const segundo = salas.encerrar(ana, A);
      await new Promise((resolver) => setTimeout(resolver, 50));
      demora.resolve();
      expect(await Promise.all([primeiro, segundo])).toEqual([{ alteracoes: 'nao-guardadas' }, { alteracoes: 'nao-guardadas' }]);
      expect(await guardadas(A)).toBe(false);
    });

    it('a linha que uma consulta ao Incus fecha antes, com a instância já removida, também o tem', async () => {
      const { gerente, salas } = await comSalas({ [A]: 'pronta' });
      gerente.guardarAlteracoes = async () => { throw new Error('git quebrou'); };
      const destruir = gerente.destruir.bind(gerente);
      gerente.destruir = async (id) => {
        await destruir(id);
        await salas.listar(ana);
        expect(await linhas()).toMatchObject([{ aberta: false }]);
      };
      expect(await salas.encerrar(ana, A)).toEqual({ alteracoes: 'nao-guardadas' });
      expect(await guardadas(A)).toBe(false);
    });

    it('se a remoção falhar e a segunda tentativa guardar, vale a segunda', async () => {
      const { gerente, salas } = await comSalas({ [A]: 'pronta' });
      vi.spyOn(gerente, 'guardarAlteracoes').mockRejectedValueOnce(new Error('git quebrou'));
      vi.spyOn(gerente, 'destruir').mockRejectedValueOnce(new Error('volume ocupado'));
      await expect(salas.encerrar(ana, A)).rejects.toBeInstanceOf(ErroDeEncerramento);
      expect(await salas.encerrar(ana, A)).toEqual({ alteracoes: 'guardadas' });
      expect(await guardadas(A)).toBe(true);
    });

    it('sem conseguir gravar no banco, a sala fica', async () => {
      const { gerente, salas } = await comSalas({ [A]: 'pronta' });
      const consultar = banco.consultar.bind(banco);
      vi.spyOn(banco, 'consultar').mockImplementation(async (sql, parametros) => {
        if (sql.includes('alteracoes_guardadas =')) throw new Error('sem banco');
        return consultar(sql, parametros) as never;
      });
      await expect(salas.encerrar(ana, A)).rejects.toThrow('sem banco');
      expect(gerente.destruidas).toEqual([]);
    });

    it('por prazo, também fica gravado', async () => {
      const { salas } = await comSalas({ [A]: 'pausada' });
      await salas.encerrarPorPrazo(A, async () => true);
      expect(await guardadas(A)).toBe(true);
    });
  });

  describe('a instância que continua no Incus depois de a linha ser encerrada', () => {
    const encerradaHa = (tempo: string) => banco.consultar(`UPDATE salas SET encerrada_em = now() - $1::interval, alteracoes_guardadas = false`, [tempo]);
    const ids = async (salas: Salas) => (await salas.abertas()).salas.map(({ id, donoNome }) => [id, donoNome]);

    it('fica escondida por 1 minuto, em que pode ser só a consulta de antes; depois aparece, como sem dono', async () => {
      const { salas } = await comSalas({ [A]: 'pausada' });
      await encerradaHa('50 seconds');
      expect(await ids(salas)).toEqual([]);
      await encerradaHa('61 seconds');
      expect(await ids(salas)).toEqual([[A, 'sem dono']]);
    });

    it('encerrá-la de novo a remove, sem mudar quando a sala acabou; o aviso só sai se agora houver cópia', async () => {
      const { gerente, salas } = await comSalas({ [A]: 'pausada' });
      await encerradaHa('2 hours');
      const linha = () => banco.consultar('SELECT * FROM salas');
      const [antes] = await linha() as Record<string, unknown>[];
      const guardar = vi.spyOn(gerente, 'guardarAlteracoes').mockResolvedValueOnce(false);
      vi.spyOn(gerente, 'destruir').mockRejectedValueOnce(new Error('volume ocupado'));
      vi.spyOn(console, 'error').mockImplementation(() => {});
      await expect(salas.encerrar(dono, A)).rejects.toBeInstanceOf(ErroDeEncerramento);
      expect(await linha()).toEqual([antes]);
      expect(await salas.encerrar(dono, A)).toEqual({ alteracoes: 'guardadas' });
      expect(guardar).toHaveBeenCalledTimes(2);
      expect(gerente.destruidas).toEqual([A]);
      expect(await linha()).toEqual([{ ...antes, alteracoes_guardadas: true }]);
      expect(await ids(salas)).toEqual([]);
    });
  });

  describe('pelo botão, a tela espera 120 s, e o encerramento inteiro cabe nela', () => {
    // O relógio só anda quando o teste manda: o banco, que é de verdade, não gasta tempo dele.
    beforeEach(() => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance', 'Date'] });
      vi.spyOn(console, 'error').mockImplementation(() => {});
    });
    afterEach(() => { vi.useRealTimers(); });
    const passar = (ms: number) => vi.advanceTimersByTimeAsync(ms);
    async function ate(condicao: () => unknown) {
      while (!condicao()) await new Promise((resolver) => setImmediate(resolver));
    }
    const dormir = (ms: number) => new Promise<void>((resolver) => setTimeout(resolver, ms));
    const PRESA = new Promise<never>(() => {});

    async function preparar() {
      const gerente = new GerenteFalso([novaSala({ id: A, estado: 'desligada' })], DESTINO);
      await inserirSala(A, ana);
      const terminarEspelho = vi.fn(async (_id: string, _prazoMs: number) => {});
      const terminarAnotacoes = vi.fn(async (_id: string, _prazoMs: number) => {});
      const terminarPontos = vi.fn(async (_id: string, _prazoMs: number) => {});
      const { salas } = montar(gerente, {}, undefined, terminarEspelho, terminarAnotacoes, terminarPontos);
      // Com uma consulta ao banco em andamento, adiantar o relógio venceria o limite dela.
      const acesso = vi.spyOn(salas, 'podeAcessar');
      const guardar = vi.spyOn(gerente, 'guardarAlteracoes');
      const destruir = vi.spyOn(gerente, 'destruir');
      const aguardarParada = vi.spyOn(gerente, 'aguardarParada');
      const encerrar = () => {
        const inicio = performance.now();
        const pedido = { fim: undefined as unknown, durouMs: 0 };
        const terminar = (fim: unknown) => Object.assign(pedido, { fim, durouMs: performance.now() - inicio });
        salas.encerrar(ana, A).then(() => terminar('encerrada'), terminar);
        return pedido;
      };
      const listadas = async () => (await salas.listar(ana)).map(({ id }) => id);
      return { gerente, salas, acesso, guardar, destruir, aguardarParada, encerrar, listadas, terminarEspelho, terminarAnotacoes, terminarPontos };
    }

    it('guardar para em 75 s, e a remoção recebe o que falta dos 115', async () => {
      const { guardar, destruir, encerrar } = await preparar();
      guardar.mockReturnValue(PRESA);
      const pedido = encerrar();
      await ate(() => guardar.mock.calls.length);
      await passar(74_999);
      expect([guardar.mock.calls[0]![2]!.aborted, destruir.mock.calls.length]).toEqual([false, 0]);
      await passar(1);
      await ate(() => pedido.fim);
      expect(pedido.fim).toBe('encerrada');
      expect(guardar.mock.calls[0]![2]!.aborted).toBe(true);
      expect(destruir.mock.calls).toEqual([[A, 40_000]]);
    });

    it.each([
      [0, 15_000, 100_000], [70_000, 15_000, 30_000], [75_000, 15_000, 25_000],
    ])('depois de %i ms guardando, o último envio tem %i ms, e a remoção, ao menos %i', async (guardarMs, envioMs, removerMs) => {
      const { guardar, destruir, encerrar, terminarEspelho } = await preparar();
      guardar.mockImplementation(async () => { await dormir(guardarMs); return true; });
      terminarEspelho.mockImplementation(async (_id, prazoMs) => {
        expect(destruir).not.toHaveBeenCalled();
        await dormir(prazoMs);
      });
      const pedido = encerrar();
      await ate(() => guardar.mock.calls.length);
      await passar(guardarMs);
      await ate(() => terminarEspelho.mock.calls.length);
      expect(terminarEspelho.mock.calls).toEqual([[A, envioMs]]);
      await passar(envioMs);
      await ate(() => pedido.fim);
      expect([pedido.fim, destruir.mock.calls]).toEqual(['encerrada', [[A, removerMs]]]);
    });

    it('as anotações e os pontos são buscados junto com o último envio, em até 5 s, sem somar tempo a ele', async () => {
      const { guardar, destruir, encerrar, terminarEspelho, terminarAnotacoes, terminarPontos } = await preparar();
      guardar.mockImplementation(async () => { await dormir(75_000); return true; });
      terminarEspelho.mockImplementation((_id, prazoMs) => dormir(prazoMs));
      for (const terminar of [terminarAnotacoes, terminarPontos]) {
        terminar.mockImplementation(async (_id, prazoMs) => {
          expect(destruir).not.toHaveBeenCalled();
          await dormir(prazoMs);
        });
      }
      const pedido = encerrar();
      await ate(() => guardar.mock.calls.length);
      await passar(75_000);
      await ate(() => terminarAnotacoes.mock.calls.length);
      expect([terminarAnotacoes.mock.calls, terminarPontos.mock.calls]).toEqual([[[A, 5000]], [[A, 5000]]]);
      await passar(15_000);
      await ate(() => pedido.fim);
      expect([pedido.fim, destruir.mock.calls]).toEqual(['encerrada', [[A, 25_000]]]);
    });

    it('com a espera pela VM, o último envio só tem o que sobrar da reserva para remover; sem nada, nem começa', async () => {
      for (const [esperaMs, envioMs] of [[25_000, 5000], [30_000, undefined]] as const) {
        await banco.consultar('TRUNCATE sessoes, salas CASCADE');
        const { aguardarParada, guardar, encerrar, terminarEspelho } = await preparar();
        aguardarParada.mockImplementationOnce(() => dormir(esperaMs));
        guardar.mockImplementation(async () => { await dormir(60_000); return true; });
        const pedido = encerrar();
        await ate(() => aguardarParada.mock.calls.length);
        await passar(esperaMs);
        await ate(() => guardar.mock.calls.length);
        await passar(60_000);
        await ate(() => pedido.fim);
        expect([pedido.fim, terminarEspelho.mock.calls]).toEqual(['encerrada', envioMs ? [[A, envioMs]] : []]);
      }
    });

    /** Um pedido depois de `esperaMs` parado na VM, com um guardar que precisa de `guardarMs`. */
    async function comEspera(esperaMs: number, guardarMs: number) {
      const montado = await preparar();
      const { gerente, aguardarParada, guardar, encerrar } = montado;
      const guardarDeVerdade = GerenteFalso.prototype.guardarAlteracoes.bind(gerente);
      aguardarParada.mockImplementationOnce(() => dormir(esperaMs));
      guardar.mockImplementation(async (id, destino, desistir) => {
        await dormir(guardarMs);
        return desistir!.aborted ? false : guardarDeVerdade(id, destino);
      });
      const pedido = encerrar();
      await ate(() => aguardarParada.mock.calls.length);
      await passar(esperaMs);
      await ate(() => pedido.fim ?? guardar.mock.calls.length);
      return { ...montado, pedido };
    }

    it('com a espera de 60 s não sobra o mínimo para guardar: erro, nada é destruído, e repetir guarda e encerra', async () => {
      const { gerente, pedido, guardar, destruir, encerrar, listadas } = await comEspera(60_000, 35_000);
      await passar(35_000);
      await ate(() => pedido.fim);
      expect(pedido.fim).toEqual(new ErroDeEncerramento());
      expect([destruir.mock.calls.length, await listadas()]).toEqual([0, [A]]);

      const segundo = encerrar();
      const chamadas = guardar.mock.calls.length;
      await ate(() => guardar.mock.calls.length > chamadas);
      await passar(35_000);
      await ate(() => segundo.fim);
      expect([segundo.fim, gerente.guardadas.map(({ id }) => id), await listadas()]).toEqual(['encerrada', [A], []]);
    });

    it('no limite exato do mínimo de 60 s, guarda e encerra; um instante a menos, não', async () => {
      const noLimite = await comEspera(30_000, 59_999);
      await passar(59_999);
      await ate(() => noLimite.pedido.fim);
      expect([noLimite.pedido.fim, noLimite.gerente.guardadas.length, noLimite.destruir.mock.calls]).toEqual(['encerrada', 1, [[A, 25_001]]]);

      await banco.consultar('TRUNCATE sessoes, salas CASCADE');
      const semTempo = await comEspera(30_001, 0);
      await ate(() => semTempo.pedido.fim);
      expect([semTempo.pedido.fim, semTempo.destruir.mock.calls.length]).toEqual([new ErroDeEncerramento(), 0]);
    });

    it.each(['falhou', 'criando'] as const)('a que nunca ficou pronta (%s) não tem o que guardar, e não depende do mínimo', async (estado) => {
      const { gerente, aguardarParada, encerrar, listadas } = await preparar();
      gerente.mudar(A, estado);
      aguardarParada.mockImplementationOnce(() => dormir(95_000));
      const pedido = encerrar();
      await ate(() => aguardarParada.mock.calls.length);
      await passar(95_000);
      await ate(() => pedido.fim);
      expect([pedido.fim, await listadas()]).toEqual(['encerrada', []]);
    });

    it('a que o Incus mostra sem configuração, ainda sendo removida, não conta como encerrada', async () => {
      const { gerente, aguardarParada, encerrar } = await preparar();
      aguardarParada.mockImplementation(() => dormir(35_000));
      const emRemocao = async () => {
        const pedido = encerrar();
        const chamadas = aguardarParada.mock.calls.length;
        await ate(() => aguardarParada.mock.calls.length > chamadas);
        gerente.salas = [];
        await passar(35_000);
        await ate(() => pedido.fim);
        return pedido.fim;
      };
      gerente.ocupantesSemSala = [A];
      expect(await emRemocao()).toEqual(new ErroDeEncerramento());
      expect(await linhas()).toMatchObject([{ id: A, aberta: true }]);
      gerente.ocupantesSemSala = [];
      expect(await emRemocao()).toBe('encerrada');
    });

    it('duas abas: o segundo pedido, que esperou o primeiro encerrar, também dá certo', async () => {
      const { gerente, acesso, guardar, destruir, encerrar } = await preparar();
      guardar.mockImplementation(async () => { await dormir(50_000); return true; });
      const primeiro = encerrar();
      await ate(() => guardar.mock.calls.length);
      const segundo = encerrar();
      await ate(() => acesso.mock.settledResults[1]?.type === 'fulfilled');
      await passar(50_000);
      await ate(() => primeiro.fim && segundo.fim);
      expect([primeiro.fim, segundo.fim]).toEqual(['encerrada', 'encerrada']);
      expect([destruir.mock.calls.length, gerente.salas]).toEqual([1, []]);
    });

    it('vencido o prazo com a sala já encerrada por outra operação, também', async () => {
      const { gerente, salas, acesso, destruir, encerrar } = await preparar();
      const removida = Promise.withResolvers<void>();
      const destruirDeVerdade = GerenteFalso.prototype.destruir.bind(gerente);
      destruir.mockImplementationOnce(async (id) => { await removida.promise; return destruirDeVerdade(id); });
      const porPrazo = salas.encerrarPorPrazo(A, async () => true);
      await ate(() => destruir.mock.calls.length);
      const pedido = encerrar();
      await ate(() => acesso.mock.settledResults[0]?.type === 'fulfilled');
      await passar(100_000);
      vi.spyOn(gerente, 'obter').mockReturnValue(PRESA); // o Incus parou de responder
      removida.resolve();
      await porPrazo;
      await passar(15_000);
      await ate(() => pedido.fim);
      expect(pedido.fim).toBe('encerrada');
    });

    it('a VM que nunca termina de ligar para guardar ainda pode ser encerrada', async () => {
      const incus = incusFalso(([operacao]) => (operacao === 'start' ? PRESA : undefined));
      incus.instancias.set(`sala-demo-${A}`, { status: 'Stopped', config: {
        'user.api.projeto': 'demo', 'user.api.branch': 'main', 'user.api.estado': 'pausada', 'user.api.portao': '1',
        'user.api.criada-em': '2026-12-24T10:00:00.000Z', 'user.api.aplicacao': '{"porta":5000,"caminho":"/","status":200}',
      } });
      await inserirSala(A, ana);
      const gerente = new GerenteIncus({
        incus: incus.cliente, lerReceita: () => expect.unreachable(), obterCodigo: () => expect.unreachable(), verificarProntidao: async () => 200,
        segredosDeTeste: async () => ({}),
        agente: { empacotar: async () => {}, montarAmbiente: async () => '', responde: async () => true }, aoConhecerEndereco: () => {},
      });
      const destruir = vi.spyOn(gerente, 'destruir');
      let fim: unknown;
      montar(gerente).salas.encerrar(ana, A).then(() => (fim = 'encerrada'), (erro: unknown) => (fim = erro));
      await ate(() => incus.chamadas.some(([operacao]) => operacao === 'start'));
      await passar(75_000);
      await ate(() => destruir.mock.calls.length); // adiantar o relógio antes venceria o limite da consulta ao banco
      await passar(15_000);
      await ate(() => fim);
      expect([fim, incus.instancias.size, (await linhas())[0]!.aberta]).toEqual(['encerrada', 0, false]);
    });

    it('se só a espera já gastou o tempo, dá erro sem destruir o que não tentou guardar, e tentar de novo funciona', async () => {
      const { salas, acesso, aguardarParada, guardar, destruir, encerrar, listadas } = await preparar();
      // A operação anterior e a parada, somadas, passavam do teto.
      const presa = Promise.withResolvers<boolean>();
      guardar.mockReturnValueOnce(presa.promise);
      const porPrazo = salas.encerrarPorPrazo(A, () => dormir(55_000).then(() => false));
      await ate(() => guardar.mock.calls.length);
      presa.resolve(true);
      await new Promise((resolver) => setImmediate(resolver));
      aguardarParada.mockImplementationOnce(() => dormir(40_000));
      const pedido = encerrar();
      await ate(() => acesso.mock.settledResults[0]?.type === 'fulfilled');
      await passar(55_000);
      await porPrazo;
      await ate(() => aguardarParada.mock.calls.length);
      await passar(40_000);
      await ate(() => pedido.fim);
      expect(pedido.fim).toEqual(new ErroDeEncerramento());
      expect([guardar.mock.calls.length, destruir.mock.calls.length, await listadas()]).toEqual([1, 0, [A]]);

      const segundo = encerrar();
      await ate(() => segundo.fim);
      expect([segundo.fim, guardar.mock.calls.length, await listadas()]).toEqual(['encerrada', 2, []]);
    });

    it('a operação anterior que não termina: erro em 115 s, e quando ela terminar nada é destruído', async () => {
      const { gerente, salas, acesso, guardar, destruir, encerrar, listadas } = await preparar();
      gerente.mudar(A, 'pronta');
      const congelou = Promise.withResolvers<void>();
      const pausar = vi.spyOn(gerente, 'pausar').mockReturnValue(congelou.promise);
      const pausa = salas.pausar(A);
      await ate(() => pausar.mock.calls.length);
      const pedido = encerrar();
      await ate(() => acesso.mock.settledResults[0]?.type === 'fulfilled');
      await passar(115_000);
      await ate(() => pedido.fim);
      expect([pedido.fim, pedido.durouMs]).toEqual([new ErroDeEncerramento(), 115_000]);
      congelou.resolve();
      await pausa;
      for (let i = 0; i < 20; i++) await new Promise((resolver) => setImmediate(resolver));
      expect([guardar.mock.calls.length, destruir.mock.calls.length, await listadas()]).toEqual([0, 0, [A]]);
    });

    it('a remoção que falha dá erro que a tela mostra, a sala continua listada, e tentar de novo funciona', async () => {
      const { destruir, encerrar, listadas } = await preparar();
      destruir.mockRejectedValueOnce(new Error('detalhe do incus'));
      const pedido = encerrar();
      await ate(() => pedido.fim);
      expect(pedido.fim).toEqual(new ErroDeEncerramento());
      expect(recusaDaSala(pedido.fim)).toEqual({ status: 503, erro: 'Não foi possível encerrar a sala agora. Tente de novo em instantes.' });
      expect(vi.mocked(console.error).mock.calls.flat().join(' ')).toContain('detalhe do incus');
      expect(await listadas()).toEqual([A]);
      const segundo = encerrar();
      await ate(() => segundo.fim);
      expect([segundo.fim, await listadas()]).toEqual(['encerrada', []]);
    });

    it('o encerramento por prazo não ganha limite nenhum daqui', async () => {
      const { salas, guardar, destruir } = await preparar();
      const demora = Promise.withResolvers<boolean>();
      guardar.mockReturnValue(demora.promise);
      const fim = salas.encerrarPorPrazo(A, async () => true);
      await ate(() => guardar.mock.calls.length);
      await passar(400_000);
      expect(guardar.mock.calls[0]![2]!.aborted).toBe(false);
      demora.resolve(true);
      await fim;
      expect(destruir.mock.calls).toEqual([[A]]);
    });
  });

  it('quem usa o botão não espera o encerramento por prazo que está preso na VM', async () => {
    const { gerente, salas } = await comSalas({ [A]: 'pausada' });
    const guardar = vi.spyOn(gerente, 'guardarAlteracoes').mockReturnValueOnce(new Promise(() => {}));
    const porPrazo = salas.encerrarPorPrazo(A, async () => true).catch((erro: unknown) => erro);
    await vi.waitFor(() => expect(guardar).toHaveBeenCalled());
    await salas.encerrar(ana, A);
    expect(await porPrazo).toBeInstanceOf(Error);
    expect(gerente.destruidas).toEqual([A]);
  });

  it('dois cliques em encerrar: o segundo não faz o primeiro desistir de guardar', async () => {
    const { gerente, salas } = await comSalas({ [A]: 'pausada' });
    const guardar = gerente.guardarAlteracoes.bind(gerente);
    const demora = Promise.withResolvers<void>();
    const chamada = vi.spyOn(gerente, 'guardarAlteracoes').mockImplementation(async (id, destino) => { await demora.promise; return guardar(id, destino); });
    const primeiro = salas.encerrar(ana, A);
    await vi.waitFor(() => expect(chamada).toHaveBeenCalled());
    const segundo = salas.encerrar(ana, A);
    await new Promise((resolver) => setTimeout(resolver, 50));
    expect(gerente.destruidas).toEqual([]);
    demora.resolve();
    await Promise.all([primeiro, segundo]);
    expect(gerente.guardadas[0]?.id).toBe(A);
  });

  it('a desligada não volta, não ocupa vaga entre as ativas, e pode ser encerrada', async () => {
    const { gerente, salas } = await comSalas({ [A]: 'desligada' }, { ativas: 1 });
    expect(await salas.situacao(A)).toEqual({ pausada: false, desligada: true });
    const erro = await salas.retomar(ana, A).then(() => expect.unreachable(), (e: unknown) => e);
    expect(erro).toBeInstanceOf(ErroDeSalaDesligada);
    expect((erro as Error).message).toBe('Esta sala não pode mais ser retomada. Encerre-a para abrir outra.');
    await salas.abrir(ana, 'demo');
    await salas.encerrar(ana, A);
    expect([gerente.guardadas.length, gerente.destruidas]).toEqual([1, [A]]);
  });

  it('a falha do Incus não faz a pausada parecer desligada', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const { gerente, salas } = await comSalas({ [A]: 'pausada' });
    await salas.situacao(A);
    vi.spyOn(gerente, 'consultar').mockRejectedValue(new Error('fora do ar'));
    await expect(salas.retomar(ana, A)).rejects.toBeInstanceOf(ErroDeConsulta);
    const situacao = await salas.situacao(A).catch((erro: unknown) => erro);
    expect(situacao).not.toMatchObject({ desligada: true });
  });

  it('a que parou de verdade depois de pausada passa a ser vista como desligada', async () => {
    const { gerente, salas } = await comSalas({ [A]: 'pronta' });
    await salas.pausar(A);
    gerente.mudar(A, 'desligada');
    await salas.listar(ana);
    expect(await salas.situacao(A)).toEqual({ pausada: false, desligada: true });
  });

  it('a pausa que não se sabe se deu certo, com a sala ainda pronta: "Continuar" a devolve ao ar', async () => {
    const { gerente, salas, avisos } = await comSalas({ [A]: 'pronta' });
    gerente.pausar = async () => {};
    await salas.pausar(A);
    expect(await salas.situacao(A)).toMatchObject({ pausada: true });
    await salas.retomar(ana, A);
    expect(await salas.situacao(A)).toMatchObject({ pronta: { endereco: DESTINO } });
    expect(avisos).toEqual([`pausou ${A}`, `retomou ${A} pronta ${DESTINO.host}`]);
  });

  it('o último envio também acontece por prazo, depois de guardar; na que nunca ficou pronta, não', async () => {
    const passos: string[] = [];
    const gerente = new GerenteFalso([novaSala({ id: A, estado: 'pausada' }), novaSala({ id: B, estado: 'falhou' })]);
    for (const id of [A, B]) await inserirSala(id, ana);
    const { salas } = montar(gerente, {}, undefined, async (id, prazoMs) => { passos.push(`enviar ${id} ${prazoMs} ${gerente.guardadas.length}`); });
    const destruir = gerente.destruir.bind(gerente);
    gerente.destruir = async (id) => { passos.push(`destruir ${id}`); return destruir(id); };
    for (const id of [A, B]) await salas.encerrarPorPrazo(id, async () => true);
    expect(passos).toEqual([`enviar ${A} 15000 1`, `destruir ${A}`, `destruir ${B}`]);
  });

  it('por prazo: guarda e destrói; sem conseguir guardar, ou se alguém usou a sala enquanto isso, não', async () => {
    const { gerente, salas, encerradas } = await comSalas({ [A]: 'pausada', [B]: 'pronta' });
    await salas.encerrarPorPrazo(A, async () => false);
    vi.spyOn(gerente, 'guardarAlteracoes').mockRejectedValueOnce(new Error('git quebrou'));
    await expect(salas.encerrarPorPrazo(A, async () => true)).rejects.toThrow('git quebrou');
    expect([gerente.destruidas, encerradas]).toEqual([[], []]);
    await salas.encerrarPorPrazo(A, async () => true);
    expect([gerente.destruidas, encerradas]).toEqual([[A], [A]]);
    expect(await linhas()).toMatchObject([{ aberta: false }, { aberta: true }]);
  });
});
