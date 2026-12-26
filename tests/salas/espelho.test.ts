import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { abrirBanco, type Banco } from '../../src/banco/banco.js';
import type { Permissao } from '../../src/github/acesso.js';
import { ErroDeEnvio, type Envio } from '../../src/github/branch-da-sala.js';
import { Projetos } from '../../src/projetos/projetos.js';
import { Espelho } from '../../src/salas/espelho.js';
import { ErroDeSalaOcupada, type Salas } from '../../src/salas/salas.js';
import { criarCifra } from '../../src/seguranca/cifra.js';
import { criarEsquemaDeTeste, type EsquemaDeTeste } from '../apoio/banco-de-teste.js';
import { CHAVES, criarRaizDeTeste, DADOS } from '../apoio/projeto-de-teste.js';

vi.setConfig({ testTimeout: 30_000, hookTimeout: 30_000 });

const [A, B, C] = ['0000000a', '0000000b', '0000000c'];
const ORIGEM = '0'.repeat(40);
const [UM, DOIS, TRES] = ['1'.repeat(40), '2'.repeat(40), '3'.repeat(40)];
const MINUTO = 60_000;
const passageira = () => new ErroDeEnvio('Não foi possível enviar ao GitHub agora.', false, 'detalhe do git');
const definitiva = () => new ErroDeEnvio('Uma regra do repositório recusou.', true);

let raiz: string;
let dados: string;
let esquema: EsquemaDeTeste | undefined;
let banco: Banco;
let projetos: Projetos;
let pessoa: string;
let espelhos: Espelho[];
let registro: ReturnType<typeof vi.spyOn>;
beforeAll(async () => {
  raiz = criarRaizDeTeste();
  esquema = await criarEsquemaDeTeste();
  banco = await abrirBanco(esquema.url);
  projetos = new Projetos(banco, criarCifra(randomBytes(32)), raiz);
  const [{ id }] = await banco.consultar<{ id: string }>(
    `INSERT INTO usuarios (nome, email, resumo_da_senha, papel) VALUES ('Ana', 'ana@exemplo.com', 'x', 'cliente') RETURNING id`,
  ) as [{ id: string }];
  pessoa = id;
});
afterAll(async () => {
  await banco?.fechar();
  await esquema?.apagar();
  rmSync(raiz, { recursive: true, force: true });
});
beforeEach(async () => {
  await banco.consultar('TRUNCATE projetos CASCADE');
  await projetos.criar({ ...DADOS, ...CHAVES });
  await projetos.conferirPermissao('loja', async () => 'grava');
  dados = mkdtempSync(join(raiz, 'dados-'));
  espelhos = [];
  registro = vi.spyOn(console, 'error').mockImplementation(() => {});
  // O setImmediate continua de verdade: é ele que deixa o banco e o disco trabalharem.
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
});
afterEach(async () => {
  vi.useRealTimers();
  await Promise.all(espelhos.map((espelho) => espelho.parar()));
  vi.restoreAllMocks();
});

async function ate(condicao: () => unknown) {
  while (!(await condicao())) await new Promise((resolver) => setImmediate(resolver));
}
/** Tempo de verdade, para o que não deve acontecer ter chance de acontecer. Com um trabalho em andamento, espera mais, mas ele pode estar preso. */
async function quieto() {
  const inicio = performance.now();
  const trabalhando = () => espelhos.some((espelho) => (
    [...(espelho as unknown as { andamentos: Map<string, { rodando?: unknown }> }).andamentos.values()].some(({ rodando }) => rodando)
  ));
  await ate(() => performance.now() - inicio >= (trabalhando() ? 1000 : 60));
}
const passar = async (ms: number) => { await quieto(); await vi.advanceTimersByTimeAsync(ms); await quieto(); };

async function inserir(id = A, projetoId = 'loja') {
  await banco.consultar(
    `INSERT INTO salas (id, projeto_id, usuario_id, branch, teto_usd, commit, repositorio) VALUES ($1, $2, $3, 'main', 10, $4, $5)`,
    [id, projetoId, pessoa, ORIGEM, DADOS.repositorio],
  );
}
const encerrar = (id = A, ha = '0') => banco.consultar('UPDATE salas SET encerrada_em = now() - $2::interval WHERE id = $1', [id, ha]);
const arquivo = (id = A) => join(dados, 'salas', id, 'commits.bundle');
const bundle = (head: string) => (head === ORIGEM ? '' : `# v2 git bundle\n-${ORIGEM} início\n${head} HEAD\n\nPACK`);

/** As VMs, o GitHub e a plataforma entre eles. `montar` de novo, com os mesmos dados, é um reinício. */
function montar() {
  const heads: Record<string, string> = {}; // o que está publicado em cada VM
  const github = new Map<string, string>(); // as branches das salas
  const buscas: string[] = [];
  const envios: { salaId: string; commit: string; repositorio: string; chave: string; segredos: string[] }[] = [];
  const deps = {
    situacao: vi.fn(async (_id: string): Promise<Awaited<ReturnType<Salas['situacao']>>> => ({ pronta: {} as never, pausada: false })),
    antesDeBuscar: vi.fn(async (_id: string) => {}),
    antesDeEnviar: vi.fn(async (_envio: Envio) => {}),
    conferirAcesso: vi.fn(async (_repositorio: string, _chave: string): Promise<Permissao> => 'grava'),
    branchExiste: vi.fn(async (id: string) => github.has(id)),
  };
  const buscar = async (id: string, destino: string, desistir?: AbortSignal) => {
    buscas.push(id);
    const head = heads[id]; // o de quando a busca começou, que é o caso difícil
    await deps.antesDeBuscar(id);
    desistir?.throwIfAborted();
    if (!head) return undefined;
    mkdirSync(dirname(destino), { recursive: true });
    writeFileSync(destino, bundle(head));
    return head === ORIGEM ? 'nada' as const : 'commits' as const;
  };
  function subir() {
    const espelho = new Espelho({
      banco, projetos, pastaDeDados: dados,
      salas: { guardarCommits: (id, destino) => buscar(id, destino), situacao: deps.situacao },
      gerente: { guardarCommits: buscar },
      github: {
        async enviar(envio, chave) {
          const lido = envio.bundle ? readFileSync(envio.bundle, 'latin1') : '';
          await deps.antesDeEnviar(envio);
          expect(envio).toMatchObject({ origem: ORIGEM });
          const commit = lido ? /^(\w{40}) HEAD$/m.exec(lido)![1]! : ORIGEM;
          envios.push({ salaId: envio.salaId, commit, repositorio: envio.projeto.repositorio, chave, segredos: envio.segredos });
          github.set(envio.salaId, commit);
          return { commit };
        },
        branchExiste: (_projeto, id) => deps.branchExiste(id),
        conferirAcesso: deps.conferirAcesso,
      },
    });
    espelhos.push(espelho);
    return espelho;
  }
  return { ...deps, heads, github, buscas, envios, subir, espelho: subir() };
}
const commits = ({ envios }: Pick<ReturnType<typeof montar>, 'envios'>, id = A) =>
  envios.filter(({ salaId }) => salaId === id).map(({ commit }) => commit);
const linha = async (id = A) => (await banco.consultar<{ commit: string | null; erro: string | null; pendente: boolean }>(
  'SELECT branch_commit AS commit, branch_erro AS erro, branch_pendente AS pendente FROM salas WHERE id = $1', [id],
))[0]!;
const EM_DIA = (commit: string | null) => ({ commit, erro: null, pendente: false });

describe('a cada mudança', () => {
  it('publicar envia, e desfazer leva a branch de volta', async () => {
    await inserir();
    const m = montar();
    m.heads[A] = UM;
    m.espelho.mudou(A);
    await ate(() => m.envios.length === 1);
    await quieto();
    expect(await linha()).toEqual(EM_DIA(UM));
    expect(existsSync(arquivo())).toBe(false); // já está no GitHub
    m.heads[A] = ORIGEM;
    m.espelho.mudou(A);
    await ate(() => m.envios.length === 2);
    await quieto();
    expect(m.github.get(A)).toBe(ORIGEM);
    expect(await m.espelho.situacao(A)).toEqual({ commit: ORIGEM, pendente: false });
    expect(m.branchExiste).not.toHaveBeenCalled();
    expect(m.envios[0]).toMatchObject({ repositorio: DADOS.repositorio, chave: CHAVES.github });
  });

  it('dois seguidos viram um, com o último estado', async () => {
    await inserir();
    const m = montar();
    m.heads[A] = UM;
    m.espelho.mudou(A);
    m.heads[A] = DOIS;
    m.espelho.mudou(A);
    await ate(() => m.envios.length);
    await quieto();
    expect([m.buscas, commits(m)]).toEqual([[A], [DOIS]]);
  });

  it('a mudança que chega durante a busca faz buscar de novo antes de enviar', async () => {
    await inserir();
    const m = montar();
    m.heads[A] = UM;
    m.antesDeBuscar.mockImplementationOnce(async () => {
      m.heads[A] = DOIS;
      m.espelho.mudou(A);
    });
    m.espelho.mudou(A);
    await ate(() => m.envios.length);
    await quieto();
    expect([m.buscas, commits(m), await linha()]).toEqual([[A, A], [DOIS], EM_DIA(DOIS)]);
  });

  it('a mudança durante a busca joga fora a cópia antiga, também se a plataforma parar antes da nova', async () => {
    await inserir();
    const m = montar();
    const presa = Promise.withResolvers<void>();
    m.antesDeBuscar.mockReturnValueOnce(presa.promise);
    m.heads[A] = UM;
    m.espelho.mudou(A);
    await ate(() => m.buscas.length);
    m.heads[A] = ORIGEM;
    m.espelho.mudou(A);
    await quieto();
    const parada = m.espelho.parar();
    presa.resolve();
    await parada;
    expect(readdirSync(dirname(arquivo()))).toEqual([]);

    const espelho = m.subir();
    await espelho.iniciar();
    await ate(async () => !(await linha()).pendente);
    expect([m.buscas.length, commits(m), m.github.size]).toEqual([2, [], 0]);
  });

  it('se a segunda busca falha de vez, a cópia da primeira não vai no lugar dela com uma chave nova', async () => {
    await inserir();
    const m = montar();
    const presa = Promise.withResolvers<void>();
    m.antesDeBuscar.mockReturnValueOnce(presa.promise).mockRejectedValueOnce(definitiva());
    m.heads[A] = UM;
    m.espelho.mudou(A);
    await ate(() => m.buscas.length);
    m.heads[A] = DOIS;
    m.espelho.mudou(A);
    await quieto();
    presa.resolve();
    await ate(async () => (await linha()).erro);
    await quieto();
    await projetos.alterar('loja', { github: 'ghp_nova' });
    await m.espelho.conferirPermissao('loja');
    await ate(() => m.envios.length);
    await quieto();
    expect([commits(m), await linha()]).toEqual([[DOIS], EM_DIA(DOIS)]);
  });

  it('os segredos de teste vão junto, para serem procurados no que sai; sem poder lê-los, nada sai até serem cadastrados de novo', async () => {
    await projetos.alterar('loja', { segredosDeTeste: { SENHA_DO_PACOTE: 'senha-inventada-123', CURTO: 'abc' } });
    await inserir();
    const m = montar();
    m.heads[A] = UM;
    m.espelho.mudou(A);
    await ate(() => m.envios.length);
    await quieto();
    expect(m.envios[0]!.segredos).toEqual(['senha-inventada-123']);

    vi.spyOn(console, 'warn').mockImplementation(() => {});
    await banco.consultar(`UPDATE projetos SET segredos_de_teste = '{"SENHA_DO_PACOTE": "estragado"}'`);
    m.heads[A] = DOIS;
    m.espelho.mudou(A);
    await ate(async () => (await linha()).erro);
    await passar(3_600_000);
    expect([commits(m), (await linha()).erro]).toEqual([[UM], expect.stringContaining('SENHA_DO_PACOTE')]);

    // O valor antigo não pode mais ser procurado: cadastrar outro não solta, por si só, o que estava parado.
    await projetos.alterar('loja', { segredosDeTeste: { SENHA_DO_PACOTE: 'outra-senha-456' } });
    await m.espelho.conferirPermissao('loja');
    await passar(3_600_000);
    expect(commits(m)).toEqual([UM]);
    m.espelho.mudou(A);
    await ate(() => m.envios.length === 2);
    await quieto();
    expect([commits(m), m.envios[1]!.segredos, await linha()]).toEqual([[UM, DOIS], ['outra-senha-456'], EM_DIA(DOIS)]);
  });

  it.each([['trocar', 'outra-senha-456'], ['remover', null]])('o envio barrado por um segredo continua barrado depois de %s esse segredo', async (_como, novo) => {
    const velho = 'senha-inventada-123';
    await projetos.alterar('loja', { segredosDeTeste: { SENHA_DO_PACOTE: velho } });
    await inserir(); // a sala é de antes da mudança, e ainda tem o valor
    const m = montar();
    m.antesDeEnviar.mockImplementation(async ({ segredos }) => {
      if (segredos.includes(velho)) throw new ErroDeEnvio('Traz um segredo.', true);
    });
    m.heads[A] = UM;
    m.espelho.mudou(A);
    await ate(async () => (await linha()).erro);
    await projetos.alterar('loja', { segredosDeTeste: { SENHA_DO_PACOTE: novo } });
    await m.espelho.conferirPermissao('loja');
    m.heads[A] = DOIS;
    m.espelho.mudou(A);
    await quieto();
    const outro = m.subir(); // a plataforma reiniciada
    await outro.iniciar();
    await quieto();
    expect(m.antesDeEnviar.mock.calls.length).toBeGreaterThanOrEqual(3);
    expect([m.envios, (await linha()).erro]).toEqual([[], 'Traz um segredo.']);
  });

  it('a mudança entre a cópia e o envio só faz repetir, sem dizer que falhou', async () => {
    await inserir();
    const m = montar();
    const acesso = projetos.acessoAoGithub.bind(projetos);
    vi.spyOn(projetos, 'acessoAoGithub').mockImplementationOnce(async (id) => {
      const lido = await acesso(id);
      m.heads[A] = DOIS;
      m.espelho.mudou(A);
      await ate(() => !existsSync(arquivo()));
      return lido;
    });
    m.heads[A] = UM;
    m.espelho.mudou(A);
    await ate(() => m.envios.length);
    await quieto();
    expect([commits(m), await linha(), registro.mock.calls]).toEqual([[DOIS], EM_DIA(DOIS), []]);
  });

  it('os envios da mesma sala não se cruzam, e o da outra não espera', async () => {
    for (const id of [A, B]) await inserir(id);
    const m = montar();
    const presa = Promise.withResolvers<void>();
    let emCurso = 0;
    m.antesDeEnviar.mockImplementation(async ({ salaId }) => {
      if (salaId !== A) return;
      expect(++emCurso).toBe(1);
      await presa.promise;
      emCurso--;
    });
    [m.heads[A], m.heads[B]] = [UM, TRES];
    m.espelho.mudou(A);
    await ate(() => m.antesDeEnviar.mock.calls.length);
    m.heads[A] = DOIS;
    m.espelho.mudou(A);
    m.espelho.mudou(B);
    await ate(() => commits(m, B).length);
    await quieto();
    expect(commits(m)).toEqual([]);
    expect(await linha()).toMatchObject({ pendente: true });
    presa.resolve();
    await ate(() => commits(m).length === 2);
    await quieto();
    expect([commits(m), await linha()]).toEqual([[UM, DOIS], EM_DIA(DOIS)]);
  });

  it('no máximo dois envios ao mesmo tempo', async () => {
    const m = montar();
    const presa = Promise.withResolvers<void>();
    m.antesDeEnviar.mockReturnValue(presa.promise);
    for (const id of [A, B, C]) {
      await inserir(id);
      m.heads[id] = UM;
      m.espelho.mudou(id);
    }
    await ate(() => m.buscas.length === 3); // a cópia não espera a vez
    await quieto();
    expect(m.antesDeEnviar).toHaveBeenCalledTimes(2);
    presa.resolve();
    await ate(() => m.envios.length === 3);
  });

  it('publicar e desfazer antes do primeiro envio não cria a branch, a não ser que ela já esteja lá', async () => {
    await inserir();
    const m = montar();
    m.heads[A] = ORIGEM;
    m.espelho.mudou(A);
    await ate(async () => !(await linha()).pendente && m.buscas.length);
    expect([commits(m), await linha()]).toEqual([[], EM_DIA(null)]);

    // O GitHub gravou, mas a resposta se perdeu.
    m.antesDeEnviar.mockImplementationOnce(async ({ salaId }) => { m.github.set(salaId, UM); throw passageira(); });
    m.heads[A] = UM;
    m.espelho.mudou(A);
    await ate(async () => (await linha()).erro);
    m.heads[A] = ORIGEM;
    m.espelho.mudou(A);
    await ate(() => m.envios.length);
    expect(m.github.get(A)).toBe(ORIGEM);
  });
});

describe('ao conferir, sem aviso de mudança', () => {
  /** Uma sala com `UM` na branch, em dia. */
  async function emDia() {
    await inserir();
    const m = montar();
    m.heads[A] = UM;
    m.espelho.mudou(A);
    await ate(() => m.envios.length);
    await quieto();
    return m;
  }

  it('se nada mudou, não fala com o GitHub; a sala que nunca publicou continua sem branch', async () => {
    const m = await emDia();
    await inserir(B);
    m.heads[B] = ORIGEM;
    for (const id of [A, B]) m.espelho.conferir(id);
    await ate(() => m.buscas.length === 3);
    await quieto();
    expect([m.envios.length, m.branchExiste.mock.calls, m.conferirAcesso.mock.calls]).toEqual([1, [], []]);
    expect([await linha(), await linha(B)]).toEqual([EM_DIA(UM), EM_DIA(null)]);
    expect([A, B].flatMap((id) => readdirSync(dirname(arquivo(id))))).toEqual([]);
  });

  it('depois de desfazer tudo, também não envia de novo, nem ao encerrar; a publicação seguinte vai', async () => {
    const m = await emDia();
    m.heads[A] = ORIGEM;
    m.espelho.mudou(A);
    await ate(() => commits(m).length === 2);
    await quieto();
    m.antesDeEnviar.mockClear();
    for (const vez of [1, 2, 3]) {
      m.espelho.conferir(A);
      await ate(() => m.buscas.length === 2 + vez);
      await quieto();
    }
    await m.espelho.terminar(A, 15_000);
    expect([m.buscas.length, m.antesDeEnviar.mock.calls, await linha()]).toEqual([6, [], EM_DIA(ORIGEM)]);
    m.heads[A] = DOIS;
    m.espelho.conferir(A);
    await ate(() => commits(m).length === 3);
    await quieto();
    expect([commits(m), await linha()]).toEqual([[UM, ORIGEM, DOIS], EM_DIA(DOIS)]);
  });

  it('a publicação que não subiu e ficou, ou um "desfazer" pela metade, vai para a branch', async () => {
    const m = await emDia();
    for (const head of [DOIS, ORIGEM]) {
      m.heads[A] = head;
      m.espelho.conferir(A);
      await ate(() => commits(m).at(-1) === head);
      await quieto();
      expect(await linha()).toEqual(EM_DIA(head));
    }
  });

  it('a busca atrasada pegou um commit que voltou sem aviso: o fim do pedido corrige', async () => {
    const m = await emDia();
    m.heads[A] = DOIS; // ainda não confirmado
    m.espelho.mudou(A);
    await ate(() => commits(m).length === 2);
    m.heads[A] = UM;
    m.espelho.conferir(A);
    await ate(() => commits(m).length === 3);
    await quieto();
    expect([commits(m), await linha()]).toEqual([[UM, DOIS, UM], EM_DIA(UM)]);
  });

  it('o que já espera uma nova tentativa não é antecipado nem perde a vez, mas uma cópia velha é trocada', async () => {
    await inserir();
    const m = montar();
    m.antesDeEnviar.mockImplementationOnce(async () => { throw passageira(); });
    m.heads[A] = UM;
    m.espelho.mudou(A);
    await ate(async () => (await linha()).erro);
    m.espelho.conferir(A);
    await ate(() => m.buscas.length === 2);
    await quieto();
    expect(m.antesDeEnviar).toHaveBeenCalledTimes(1);
    await passar(MINUTO);
    expect([commits(m), await linha()]).toEqual([[UM], EM_DIA(UM)]);

    m.antesDeEnviar.mockImplementationOnce(async () => { throw definitiva(); });
    m.heads[A] = DOIS;
    m.espelho.mudou(A);
    await ate(async () => (await linha()).erro);
    m.espelho.conferir(A);
    await ate(() => m.buscas.length === 4);
    await quieto();
    expect(commits(m)).toEqual([UM]); // a recusa vale para o mesmo conteúdo
    m.heads[A] = TRES;
    m.espelho.conferir(A);
    await ate(() => commits(m).length === 2);
    await quieto();
    expect([commits(m), await linha()]).toEqual([[UM, TRES], EM_DIA(TRES)]);
  });

  it('a conferência que falha é repetida, sem dizer que a branch está atrasada', async () => {
    const m = await emDia();
    m.heads[A] = DOIS;
    m.antesDeBuscar.mockRejectedValueOnce(new ErroDeSalaOcupada()).mockRejectedValueOnce(new Error('incus'));
    m.espelho.conferir(A);
    await ate(() => m.buscas.length === 2);
    await passar(MINUTO);
    expect([m.buscas.length, await linha()]).toEqual([3, EM_DIA(UM)]);
    await passar(MINUTO);
    expect([commits(m), await linha()]).toEqual([[UM, DOIS], EM_DIA(DOIS)]);
  });

  it('a mudança achada fica pendente antes do envio: uma parada nesse ponto não a perde', async () => {
    const m = await emDia();
    m.heads[A] = DOIS;
    const presa = Promise.withResolvers<void>();
    m.antesDeEnviar.mockReturnValueOnce(presa.promise.then(() => { throw passageira(); }));
    m.espelho.conferir(A);
    await ate(() => m.antesDeEnviar.mock.calls.length === 2);
    expect((await linha()).pendente).toBe(true);
    presa.resolve();
    await m.espelho.parar();
    const espelho = m.subir();
    void espelho.iniciar();
    espelho.conferir(A); // a conversa volta junto com a plataforma
    await ate(() => commits(m).length === 2);
    await quieto();
    expect([commits(m), await linha()]).toEqual([[UM, DOIS], EM_DIA(DOIS)]);
  });

  it('com a chave que só lê, não copia nada nem pergunta ao GitHub', async () => {
    await projetos.conferirPermissao('loja', async () => 'so-le');
    await inserir();
    const m = montar();
    m.heads[A] = UM;
    m.espelho.conferir(A);
    await quieto();
    expect([m.buscas, m.conferirAcesso.mock.calls, await linha()]).toEqual([[], [], EM_DIA(null)]);
  });

  it('a encerrada não tem o que conferir', async () => {
    const m = await emDia();
    await encerrar();
    delete m.heads[A];
    m.espelho.conferir(A);
    await quieto();
    expect([m.buscas.length, await linha()]).toEqual([1, EM_DIA(UM)]);
  });
});

describe('quando não dá certo', () => {
  async function comFalha(falha: () => Error) {
    await inserir();
    const m = montar();
    m.heads[A] = UM;
    m.antesDeEnviar.mockImplementation(async () => { throw falha(); });
    m.espelho.mudou(A);
    await ate(async () => (await linha()).erro);
    return m;
  }

  it('a falha passageira tenta de novo em 1, 5 e 15 minutos e depois a cada hora, sem voltar à VM', async () => {
    const m = await comFalha(passageira);
    let tentativas = 1;
    for (const minutos of [1, 5, 15, 60, 60]) {
      await passar(minutos * MINUTO - 1);
      expect(m.antesDeEnviar, `antes dos ${minutos}`).toHaveBeenCalledTimes(tentativas);
      await passar(1);
      expect(m.antesDeEnviar, `aos ${minutos}`).toHaveBeenCalledTimes(++tentativas);
    }
    expect(await linha()).toEqual({ commit: null, erro: passageira().message, pendente: true });
    expect(await m.espelho.situacao(A)).toEqual({ erro: passageira().message, pendente: true });
    expect(registro.mock.calls.flat().join(' ')).toContain('detalhe do git');
    m.antesDeEnviar.mockReset();
    await passar(60 * MINUTO);
    expect([commits(m), await linha(), m.buscas]).toEqual([[UM], EM_DIA(UM), [A]]);
  });

  it('a definitiva espera a próxima alteração', async () => {
    const m = await comFalha(definitiva);
    await passar(24 * 60 * MINUTO);
    expect(m.antesDeEnviar).toHaveBeenCalledTimes(1);
    expect(await linha()).toEqual({ commit: null, erro: definitiva().message, pendente: true });
    m.antesDeEnviar.mockReset();
    m.heads[A] = DOIS;
    m.espelho.mudou(A);
    await ate(() => m.envios.length);
    await quieto();
    expect([commits(m), await linha()]).toEqual([[DOIS], EM_DIA(DOIS)]);
  });

  it('o que foi desfeito com um envio pendente não vai', async () => {
    const m = await comFalha(passageira);
    m.antesDeEnviar.mockReset();
    m.heads[A] = ORIGEM;
    m.espelho.mudou(A);
    await ate(async () => !(await linha()).pendente);
    await passar(60 * MINUTO);
    expect([commits(m), m.github.size]).toEqual([[], 0]);
  });

  it('a busca que falha também é tentada de novo; com a sala ocupada, sem dizer que está atrasada', async () => {
    await inserir();
    const m = montar();
    m.heads[A] = UM;
    m.antesDeBuscar.mockRejectedValueOnce(new ErroDeSalaOcupada());
    m.espelho.mudou(A);
    await ate(() => m.buscas.length === 1);
    await quieto();
    expect(await linha()).toEqual({ commit: null, erro: null, pendente: true });
    m.antesDeBuscar.mockRejectedValueOnce(new Error('segredo do incus'));
    await passar(MINUTO);
    expect((await linha()).erro).toMatch(/^Não foi possível copiar as alterações da sala/);
    await passar(MINUTO);
    expect([m.buscas.length, commits(m)]).toEqual([3, [UM]]);
  });

  it('com o banco fora do ar por um instante, não se perde', async () => {
    await inserir();
    const m = montar();
    m.heads[A] = UM;
    const consultar = banco.consultar.bind(banco);
    let foraDoAr = true;
    vi.spyOn(banco, 'consultar').mockImplementation(async (sql, parametros) => {
      if (foraDoAr) throw new Error('sem banco');
      return consultar(sql, parametros) as never;
    });
    m.espelho.mudou(A);
    await quieto();
    foraDoAr = false;
    await passar(MINUTO);
    expect([commits(m), await linha()]).toEqual([[UM], EM_DIA(UM)]);
  });
});

describe('a chave e o repositório', () => {
  const trocarChave = async (espelho: Espelho, github: string) => {
    await projetos.alterar('loja', { github });
    await espelho.conferirPermissao('loja');
  };

  it('a resposta que é de outra chave ou de outro repositório é ignorada: pergunta de novo, com os de agora', async () => {
    const m = montar();
    m.conferirAcesso.mockResolvedValue('so-le');
    const conferido = { chave: CHAVES.github, repositorio: DADOS.repositorio, permissao: 'grava' as const };
    expect(await m.espelho.conferirPermissao('loja', { ...conferido, chave: 'ghp_de-antes' })).toBe('so-le');
    expect(await m.espelho.conferirPermissao('loja', { ...conferido, repositorio: 'https://github.com/exemplo/outra.git' })).toBe('so-le');
    expect(m.conferirAcesso.mock.calls).toEqual(Array(2).fill([DADOS.repositorio, CHAVES.github]));
    expect(await m.espelho.conferirPermissao('loja', conferido)).toBe('grava');
    expect(m.conferirAcesso).toHaveBeenCalledTimes(2);
  });

  it('com a chave que só lê, não busca nem envia nada; liberada, o que ficou pendente vai', async () => {
    await projetos.conferirPermissao('loja', async () => 'so-le');
    await inserir();
    const m = montar();
    m.conferirAcesso.mockResolvedValue('so-le');
    m.heads[A] = UM;
    m.espelho.mudou(A);
    await ate(() => m.conferirAcesso.mock.calls.length);
    await passar(24 * 60 * MINUTO);
    expect([m.buscas, m.antesDeEnviar.mock.calls, m.github.size]).toEqual([[], [], 0]);
    expect(await linha()).toEqual({ commit: null, erro: null, pendente: true }); // foi escolha: a aba Projetos já diz

    m.conferirAcesso.mockResolvedValue('grava');
    await trocarChave(m.espelho, 'ghp_chave-que-grava');
    await ate(() => m.envios.length);
    await quieto();
    expect([m.envios[0]!.chave, await linha()]).toEqual(['ghp_chave-que-grava', EM_DIA(UM)]);
  });

  it('se a branch já existia, a chave que só lê a deixa atrasada, e isso é dito', async () => {
    await inserir();
    const m = montar();
    m.heads[A] = UM;
    m.espelho.mudou(A);
    await ate(() => m.envios.length);
    await quieto();
    m.conferirAcesso.mockResolvedValue('so-le');
    await trocarChave(m.espelho, 'ghp_so-le');
    m.heads[A] = DOIS;
    m.espelho.mudou(A);
    await ate(async () => (await linha()).erro);
    expect(await linha()).toEqual({ commit: UM, erro: expect.stringContaining('só lê'), pendente: true });
    expect(commits(m)).toEqual([UM]);
  });

  it('a permissão dada no GitHub, sem mexer no cadastro, vale na mudança seguinte, também para as outras salas', async () => {
    await projetos.conferirPermissao('loja', async () => 'so-le');
    for (const id of [A, B]) await inserir(id);
    const m = montar();
    m.conferirAcesso.mockResolvedValue('so-le');
    [m.heads[A], m.heads[B]] = [UM, DOIS];
    m.espelho.mudou(B);
    await ate(() => m.conferirAcesso.mock.calls.length);
    await quieto();
    m.conferirAcesso.mockResolvedValue('grava');
    m.espelho.mudou(A);
    await ate(() => m.envios.length === 2);
    expect([commits(m), commits(m, B)]).toEqual([[UM], [DOIS]]);
  });

  it('a chave trocada durante um envio que ela recusou: tenta logo com a nova', async () => {
    await inserir();
    const m = montar();
    const presa = Promise.withResolvers<void>();
    m.antesDeEnviar.mockImplementationOnce(async () => { await presa.promise; throw definitiva(); });
    m.heads[A] = UM;
    m.espelho.mudou(A);
    await ate(() => m.antesDeEnviar.mock.calls.length);
    await trocarChave(m.espelho, 'ghp_nova');
    presa.resolve();
    await ate(() => m.envios.length);
    expect(m.envios[0]).toMatchObject({ commit: UM, chave: 'ghp_nova' });
  });

  it('a recusa definitiva com a chave gravando não vira um laço', async () => {
    await inserir();
    await banco.consultar('UPDATE projetos SET permissao_do_github = NULL');
    const m = montar();
    m.antesDeEnviar.mockImplementation(async () => { throw definitiva(); });
    m.heads[A] = UM;
    m.espelho.mudou(A);
    await ate(async () => (await linha()).erro);
    await quieto();
    await quieto();
    expect(m.antesDeEnviar.mock.calls.length).toBeLessThanOrEqual(2);
  });

  it('se o repositório do projeto mudou, os commits da sala não vão para o novo; voltando, vão', async () => {
    await inserir();
    const m = montar();
    m.heads[A] = UM;
    await projetos.alterar('loja', { repositorio: 'https://github.com/exemplo/outra.git', github: 'ghp_da-outra' });
    m.espelho.mudou(A);
    await ate(async () => (await linha()).erro);
    await passar(24 * 60 * MINUTO);
    expect([m.antesDeEnviar.mock.calls, m.branchExiste.mock.calls]).toEqual([[], []]);
    expect(await linha()).toMatchObject({ erro: expect.stringContaining('repositório do projeto mudou'), pendente: true });
    await projetos.alterar('loja', { repositorio: DADOS.repositorio.toUpperCase().replace('HTTPS://GITHUB.COM', 'https://github.com'), github: 'ghp_de-volta' });
    await m.espelho.conferirPermissao('loja');
    await ate(() => m.envios.length);
    expect(m.envios[0]).toMatchObject({ commit: UM, repositorio: DADOS.repositorio, chave: 'ghp_de-volta' });
  });

  it('a sala cujo repositório não se sabe não envia nada', async () => {
    await inserir();
    await banco.consultar('UPDATE salas SET repositorio = NULL');
    const m = montar();
    m.heads[A] = UM;
    m.espelho.mudou(A);
    await ate(async () => (await linha()).erro);
    expect(m.antesDeEnviar).not.toHaveBeenCalled();
  });
});

describe('ao subir', () => {
  it('confere as chaves, apaga o que uma queda deixou e retoma as pendências, sem voltar à VM se já havia cópia', async () => {
    for (const id of [A, B, C]) await inserir(id);
    const antes = montar();
    antes.antesDeEnviar.mockImplementation(async () => { throw passageira(); });
    antes.heads[A] = UM;
    antes.espelho.mudou(A);
    await ate(async () => (await linha()).erro);
    await antes.espelho.parar();
    await banco.consultar('UPDATE salas SET branch_pendente = true WHERE id = $1', [B]); // caiu antes de copiar
    mkdirSync(join(dados, 'tmp', 'envio-abc123'), { recursive: true });

    const m = montar();
    [m.heads[A], m.heads[B], m.heads[C]] = [TRES, DOIS, TRES];
    await m.espelho.iniciar();
    await ate(() => m.envios.length === 2);
    await quieto();
    expect([m.buscas, commits(m), commits(m, B), commits(m, C)]).toEqual([[B], [UM], [DOIS], []]);
    expect(existsSync(join(dados, 'tmp', 'envio-abc123'))).toBe(false);
    expect(m.conferirAcesso).toHaveBeenCalledWith(DADOS.repositorio, CHAVES.github);
  });

  it('a limpeza vem antes do primeiro envio, e nunca apaga a pasta de um que está em andamento', async () => {
    await inserir();
    const [velha, atual] = ['envio-velho1', 'envio-atual1'].map((nome) => join(dados, 'tmp', nome)) as [string, string];
    mkdirSync(velha, { recursive: true });
    const m = montar();
    const presa = Promise.withResolvers<void>();
    m.antesDeEnviar.mockImplementationOnce(async () => {
      expect(existsSync(velha)).toBe(false);
      mkdirSync(atual, { recursive: true });
      await presa.promise;
    });
    m.heads[A] = UM;
    m.espelho.mudou(A); // chega antes de a subida terminar
    await ate(() => m.antesDeEnviar.mock.calls.length);
    await m.espelho.iniciar();
    expect(existsSync(atual)).toBe(true);
    presa.resolve();
    await ate(() => commits(m).length);
    expect(commits(m)).toEqual([UM]);
  });

  it('com o GitHub ou o banco fora do ar, não rejeita', async () => {
    const m = montar();
    m.conferirAcesso.mockRejectedValue(new Error('quebrou'));
    await m.espelho.iniciar();
    vi.spyOn(banco, 'consultar').mockRejectedValue(new Error('sem banco'));
    await m.espelho.iniciar();
  });

  it('depois de parar, nada mais começa, e a pendência fica gravada', async () => {
    await inserir();
    const m = montar();
    m.heads[A] = UM;
    m.antesDeEnviar.mockRejectedValueOnce(passageira());
    m.espelho.mudou(A);
    await ate(async () => (await linha()).erro);
    await m.espelho.parar();
    await passar(60 * MINUTO);
    m.espelho.mudou(A);
    await quieto();
    expect([m.antesDeEnviar.mock.calls.length, m.buscas.length, (await linha()).pendente]).toEqual([1, 1, true]);
  });
});

describe('ao encerrar', () => {
  /** Como `Salas`: o último envio, a VM destruída e a linha fechada. */
  async function terminar(m: ReturnType<typeof montar>, prazoMs = 15_000) {
    await m.espelho.terminar(A, prazoMs);
    delete m.heads[A];
    await encerrar();
  }

  it('a sala que não mudou nada não fala com o GitHub', async () => {
    await inserir();
    const m = montar();
    m.heads[A] = ORIGEM;
    await terminar(m);
    expect([m.envios, m.branchExiste.mock.calls, m.conferirAcesso.mock.calls, await linha()]).toEqual([[], [], [], EM_DIA(null)]);
  });

  it('com a branch em dia, não envia de novo; com o que ficou sem aviso, envia', async () => {
    await inserir();
    const m = montar();
    m.heads[A] = UM;
    m.espelho.mudou(A);
    await ate(() => m.envios.length);
    await quieto();
    await m.espelho.terminar(A, 15_000);
    expect(commits(m)).toEqual([UM]);
    m.heads[A] = DOIS;
    await terminar(m);
    expect([commits(m), await linha(), existsSync(arquivo())]).toEqual([[UM, DOIS], EM_DIA(DOIS), false]);
  });

  it('a pausada também é olhada: a volta sem aviso chega à branch', async () => {
    await inserir();
    const m = montar();
    m.heads[A] = DOIS; // não confirmado
    m.espelho.mudou(A);
    await ate(() => m.envios.length);
    await quieto();
    m.heads[A] = UM;
    m.situacao.mockResolvedValue({ pausada: true });
    await terminar(m);
    expect([commits(m), await linha()]).toEqual([[DOIS, UM], EM_DIA(UM)]);
  });

  it('a desligada em dia não é ligada só para isso; com pendência já copiada, só envia', async () => {
    await inserir();
    const m = montar();
    m.situacao.mockResolvedValue({ pausada: false, desligada: true });
    m.heads[A] = UM;
    await m.espelho.terminar(A, 15_000);
    expect(m.buscas).toEqual([]);
    m.antesDeEnviar.mockRejectedValueOnce(passageira());
    m.espelho.mudou(A);
    await ate(async () => (await linha()).erro);
    await terminar(m);
    expect([m.buscas, commits(m)]).toEqual([[A], [UM]]);
  });

  it('com a VM ou o GitHub presos, volta no prazo, e o que foi copiado vai depois', async () => {
    await inserir();
    const m = montar();
    const presa = Promise.withResolvers<void>();
    m.antesDeEnviar.mockReturnValueOnce(presa.promise.then(() => { throw passageira(); }));
    m.heads[A] = UM;
    let terminou = false;
    const fim = terminar(m).then(() => (terminou = true));
    await ate(() => m.antesDeEnviar.mock.calls.length);
    await passar(14_999);
    expect(terminou).toBe(false);
    await passar(1);
    await fim;
    expect([(await linha()).pendente, readFileSync(arquivo(), 'utf8')]).toEqual([true, bundle(UM)]);
    presa.resolve();
    await ate(async () => (await linha()).erro);
    await passar(MINUTO);
    expect([commits(m), await linha()]).toEqual([[UM], EM_DIA(UM)]);
  });

  it('um envio antigo em andamento não apaga a cópia nova, nem dá a sala por enviada', async () => {
    await inserir();
    const m = montar();
    const presa = Promise.withResolvers<void>();
    m.antesDeEnviar.mockReturnValueOnce(presa.promise);
    m.heads[A] = UM;
    m.espelho.mudou(A);
    await ate(() => m.antesDeEnviar.mock.calls.length);
    m.heads[A] = DOIS;
    const fim = terminar(m);
    await ate(() => m.buscas.length === 2);
    await quieto();
    presa.resolve();
    await fim;
    await quieto();
    expect([commits(m), await linha()]).toEqual([[UM, DOIS], EM_DIA(DOIS)]);
  });

  it('a busca que falha não impede o encerramento nem o envio da cópia que já havia', async () => {
    await inserir();
    const m = montar();
    m.antesDeEnviar.mockRejectedValueOnce(passageira());
    m.heads[A] = UM;
    m.espelho.mudou(A);
    await ate(async () => (await linha()).erro);
    m.antesDeBuscar.mockRejectedValue(new Error('vm presa'));
    await terminar(m);
    expect([commits(m), await linha()]).toEqual([[UM], EM_DIA(UM)]);
  });

  it('a mudança que não chegou a ser copiada é dada como perdida, e o que é antigo não vai no lugar dela', async () => {
    await inserir();
    const m = montar();
    m.antesDeBuscar.mockRejectedValue(new Error('vm presa'));
    m.heads[A] = UM;
    m.espelho.mudou(A);
    await ate(async () => (await linha()).erro);
    await terminar(m);
    await passar(MINUTO);
    expect([m.antesDeEnviar.mock.calls, await linha()]).toEqual([
      [], { commit: null, erro: expect.stringContaining('antes de a plataforma copiar'), pendente: false },
    ]);
  });

  it('com a chave que só lê, não busca nem deixa pendência', async () => {
    await projetos.conferirPermissao('loja', async () => 'so-le');
    await inserir();
    const m = montar();
    m.conferirAcesso.mockResolvedValue('so-le');
    m.heads[A] = UM;
    m.espelho.mudou(A);
    await ate(() => m.conferirAcesso.mock.calls.length);
    await quieto();
    await terminar(m);
    expect([m.buscas, m.antesDeEnviar.mock.calls, await linha()]).toEqual([[], [], EM_DIA(null)]);
  });

  it('com a chave que só lê e o GitHub sem responder a tempo, a pendência também acaba', async () => {
    await projetos.conferirPermissao('loja', async () => 'so-le');
    await inserir();
    await banco.consultar('UPDATE salas SET branch_pendente = true');
    const m = montar();
    m.conferirAcesso.mockReturnValueOnce(new Promise(() => {})).mockResolvedValue('so-le');
    const fim = terminar(m);
    await ate(() => m.conferirAcesso.mock.calls.length);
    await passar(15_000);
    await fim;
    await passar(MINUTO);
    expect([m.buscas, await linha()]).toEqual([[], EM_DIA(null)]);
  });

  it('a sem dono, que não tem linha, não faz nada', async () => {
    const m = montar();
    await m.espelho.terminar('ffffffff', 15_000);
    expect(m.buscas).toEqual([]);
  });

  it('a recusa definitiva numa encerrada também acaba aos 7 dias, com a plataforma no ar, e leva todas as cópias', async () => {
    await inserir();
    const m = montar();
    m.antesDeEnviar.mockImplementation(async () => { throw definitiva(); });
    m.heads[A] = UM;
    await terminar(m);
    await encerrar(A, '6 days 23 hours');
    await passar(MINUTO);
    const tentativas = m.antesDeEnviar.mock.calls.length;
    expect((await linha()).pendente).toBe(true);
    await passar(30 * MINUTO);
    writeFileSync(join(dirname(arquivo()), 'commits.enviando'), 'de uma queda');
    writeFileSync(join(dirname(arquivo()), 'commits.nova'), 'de uma queda');
    await encerrar(A, '7 days 1 second');
    await passar(31 * MINUTO);
    expect(m.antesDeEnviar).toHaveBeenCalledTimes(tentativas);
    expect(await linha()).toEqual({ commit: null, erro: expect.stringContaining('parou de tentar'), pendente: false });
    expect(readdirSync(dirname(arquivo()))).toEqual([]);
  });

  describe('os restos de uma busca interrompida por uma queda', () => {
    const UUID = '0f8fad5b-d9cb-469f-a165-70867728950e';
    const RESTOS = [`commits.nova.${UUID}.tmp`, `commits.bundle.${UUID}.tmp`];
    const DE_OUTROS = ['alteracoes.patch', `alteracoes.patch.${UUID}.tmp`, 'commits.nova.outro.tmp', 'eventos.jsonl'];
    const naPasta = () => readdirSync(dirname(arquivo())).sort();
    async function comRestos() {
      await inserir();
      mkdirSync(dirname(arquivo()), { recursive: true });
      for (const nome of [...RESTOS, ...DE_OUTROS]) writeFileSync(join(dirname(arquivo()), nome), 'x');
      return montar();
    }

    it('saem com o último envio, e só eles', async () => {
      const m = await comRestos();
      m.heads[A] = UM;
      await terminar(m);
      expect([commits(m), naPasta()]).toEqual([[UM], DE_OUTROS]);
    });

    it('saem também quando não há o que enviar, com a sala no ar ou desligada', async () => {
      for (const desligada of [false, true]) {
        await banco.consultar('TRUNCATE salas CASCADE');
        const m = await comRestos();
        if (desligada) m.situacao.mockResolvedValue({ pausada: false, desligada: true });
        m.heads[A] = ORIGEM;
        await terminar(m);
        expect([m.envios, naPasta()], String(desligada)).toEqual([[], DE_OUTROS]);
      }
    });

    it('saem no envio pendente de uma encerrada, e quando a plataforma desiste dela', async () => {
      for (const ha of ['1 day', '8 days']) {
        await banco.consultar('TRUNCATE salas CASCADE');
        const m = await comRestos();
        writeFileSync(arquivo(), bundle(UM));
        await banco.consultar('UPDATE salas SET branch_pendente = true');
        await encerrar(A, ha);
        await m.espelho.iniciar();
        await ate(async () => !(await linha()).pendente);
        await quieto();
        expect([commits(m), naPasta()], ha).toEqual([ha === '1 day' ? [UM] : [], DE_OUTROS]);
      }
    });
  });

  it('a encerrada continua sendo tentada por 7 dias; depois disso, desiste e apaga a cópia', async () => {
    await inserir();
    const m = montar();
    m.antesDeEnviar.mockImplementation(async () => { throw passageira(); });
    m.heads[A] = UM;
    await terminar(m);
    await encerrar(A, '6 days 23 hours');
    await passar(MINUTO);
    expect([m.antesDeEnviar.mock.calls.length, (await linha()).pendente]).toEqual([2, true]);
    await encerrar(A, '7 days 1 minute');
    await passar(5 * MINUTO);
    expect(await linha()).toEqual({ commit: null, erro: expect.stringMatching(/parou de tentar.*7 dias.*Não foi possível enviar ao GitHub agora\./), pendente: false });
    expect(existsSync(arquivo())).toBe(false);
    await passar(24 * 60 * MINUTO);
    expect(m.antesDeEnviar).toHaveBeenCalledTimes(2);
  });
});

describe('esperar o envio', () => {
  it('sem nada em andamento, responde na hora', async () => {
    await inserir();
    const m = montar();
    expect(await m.espelho.esperarEnvio(A, 15_000)).toEqual({ pendente: false });
    await banco.consultar('UPDATE salas SET branch_pendente = true, branch_commit = $1', [UM]);
    expect(await m.espelho.esperarEnvio(A, 15_000)).toEqual({ commit: UM, pendente: true }); // só outra tentativa, minutos depois, resolveria
  });

  it('espera o que está indo, inclusive a mudança que acabou de chegar', async () => {
    await inserir();
    const m = montar();
    m.heads[A] = UM;
    const solto = Promise.withResolvers<void>();
    m.antesDeEnviar.mockImplementationOnce(() => solto.promise);
    m.espelho.mudou(A);
    let resposta: unknown;
    const espera = m.espelho.esperarEnvio(A, 15_000).then((dada) => { resposta = dada; });
    await ate(() => m.antesDeEnviar.mock.calls.length);
    await quieto();
    expect(resposta).toBeUndefined();
    solto.resolve();
    await espera;
    expect(resposta).toEqual({ commit: UM, pendente: false });
  });

  it('volta no prazo, e com 0 nem espera', async () => {
    await inserir();
    const m = montar();
    m.heads[A] = UM;
    const solto = Promise.withResolvers<void>();
    m.antesDeEnviar.mockImplementationOnce(() => solto.promise);
    m.espelho.mudou(A);
    await ate(() => m.antesDeEnviar.mock.calls.length);
    expect(await m.espelho.esperarEnvio(A, 0)).toEqual({ pendente: true });
    const espera = m.espelho.esperarEnvio(A, 15_000);
    await passar(15_000);
    expect(await espera).toEqual({ pendente: true });
    solto.resolve();
  });
});
