import { randomBytes } from 'node:crypto';
import { rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { abrirBanco, type Banco } from '../../src/banco/banco.js';
import { Projetos } from '../../src/projetos/projetos.js';
import { lerReceita } from '../../src/receita.js';
import { GerenteIncus } from '../../src/salas/gerente-incus.js';
import type { GerenteDeSalas, Panorama } from '../../src/salas/gerente.js';
import { ErroDeAcesso, ErroDeCapacidade, ErroDeConsulta, ErroDeImagemBase, Salas, type Limites } from '../../src/salas/salas.js';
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
  await banco.consultar('TRUNCATE sessoes, salas, clientes_do_projeto');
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

function montar(gerente: GerenteDeSalas = new GerenteFalso(), limites: Partial<Limites> = {}, prazoDaConsultaMs?: number) {
  const salas = new Salas({ banco, projetos, gerente, limites: { ativas: 3, total: 8, ...limites }, prazoDaConsultaMs });
  const encerradas: string[] = [];
  salas.aoEncerrar((id) => encerradas.push(id));
  return { salas, encerradas };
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
    gerente.destruir = async () => { throw new Error('volume ocupado'); };
    await expect(salas.encerrar(ana, ID)).rejects.toThrow('volume ocupado');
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
      lerReceita: ({ receita }) => lerReceita(join(raiz, receita)),
      obterCodigo: obterCodigo ?? (async () => {
        const arquivoTar = join(raiz, `${randomBytes(4).toString('hex')}.tar.gz`);
        writeFileSync(arquivoTar, 'pacote');
        return { arquivoTar, commit: COMMIT };
      }),
      verificarProntidao: async () => 200,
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
