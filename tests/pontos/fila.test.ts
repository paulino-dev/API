import { rmSync } from 'node:fs';
import { format } from 'node:util';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { OperacaoDePonto } from '../../agente/src/protocolo.ts';
import { abrirBanco, type Banco } from '../../src/banco/banco.js';
import { ErroDeIssue, type PermissaoDeIssues } from '../../src/github/issues.js';
import { FilaDeIssues } from '../../src/pontos/fila.js';
import { guardarImagem } from '../../src/pontos/imagens.js';
import { Pontos } from '../../src/pontos/pontos.js';
import type { Projetos } from '../../src/projetos/projetos.js';
import { criarEsquemaDeTeste, type EsquemaDeTeste } from '../apoio/banco-de-teste.js';
import { CHAVES, criarRaizDeTeste, DADOS } from '../apoio/projeto-de-teste.js';
import { commit, criarSala, desfeita, mudanca, registrar, SALA, tela } from '../apoio/sala-com-pontos.js';

vi.setConfig({ testTimeout: 30_000, hookTimeout: 30_000 });

const [SEGUNDO, MINUTO] = [1000, 60_000];
const OUTRA = '0000000f'; // a sala do outro projeto
const PNG = Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), Buffer.from('imagem')]);
const nunca = () => new Promise<never>(() => {});
const passageiro = (esperarMs?: number) => new ErroDeIssue('Sem ligação com o GitHub.', 'passageiro', esperarMs);
const incerto = () => new ErroDeIssue('O GitHub não confirmou.', 'incerto');
const semPermissao = () => new ErroDeIssue('A chave não pode criar issues.', 'depende-de-alguem');

let raiz: string;
let esquema: EsquemaDeTeste | undefined;
let banco: Banco;
let projetos: Projetos;
let pontos: Pontos;
let filas: { fila: FilaDeIssues; vida: { acabou: boolean } }[];
let emAndamento = 0; // consultas
async function contar<T>(tarefa: () => Promise<T>): Promise<T> {
  emAndamento++;
  try {
    return await tarefa();
  } finally {
    emAndamento--;
  }
}
let registro: ReturnType<typeof vi.spyOn>;
beforeAll(async () => {
  raiz = criarRaizDeTeste();
  esquema = await criarEsquemaDeTeste();
  const aberto = await abrirBanco(esquema.url);
  banco = {
    ...aberto,
    consultar: (sql, parametros) => contar(() => aberto.consultar(sql, parametros)),
    transacao: (tarefa) => contar(() => aberto.transacao(tarefa)),
  };
});
afterAll(async () => {
  await banco?.fechar();
  await esquema?.apagar();
  rmSync(raiz, { recursive: true, force: true });
});
beforeEach(async () => {
  projetos = await criarSala(banco, raiz);
  await projetos.alterar('pomar', { github: CHAVES.github });
  await projetos.criar({ ...DADOS, id: 'horta', nome: 'Horta', github: CHAVES.github });
  await banco.consultar(`INSERT INTO salas (id, projeto_id, usuario_id, branch, commit, teto_usd) SELECT $1, 'horta', usuario_id, 'main', 'c1', 10 FROM salas`, [OUTRA]);
  await banco.consultar('UPDATE salas SET repositorio = $1', [DADOS.repositorio]);
  pontos = new Pontos(banco, projetos);
  filas = [];
  registro = vi.spyOn(console, 'error').mockImplementation(() => {});
  // O setImmediate continua de verdade: é ele que deixa o banco trabalhar.
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
});
afterEach(async () => {
  vi.useRealTimers();
  await Promise.all(filas.map(({ fila, vida }) => vida.acabou || fila.parar()));
  vi.restoreAllMocks();
});

async function ate(condicao: () => unknown) {
  while (!(await condicao())) await new Promise((resolver) => setImmediate(resolver));
}
/** Até o banco ficar um tempo, de verdade, sem trabalho. */
async function quieto() {
  let desde = performance.now();
  await ate(() => {
    if (emAndamento > 0) desde = performance.now();
    return performance.now() - desde > 40;
  });
}
/** Numa espera longa, o primeiro segundo à parte: é a pausa depois de cada ponto, e o banco precisa trabalhar no fim dela. */
async function passar(ms: number) {
  for (const parte of ms > SEGUNDO ? [SEGUNDO, ms - SEGUNDO] : [ms]) {
    await quieto();
    await vi.advanceTimersByTimeAsync(parte);
  }
  await quieto();
}

type Criar = (repositorio: string, chave: string, issue: { titulo: string; corpo: string }) => Promise<number>;
/** O GitHub, que continua o mesmo entre uma subida e outra. */
function novoGithub() {
  const issues: { titulo: string; corpo: string; quando: number }[] = [];
  const criarDeVerdade: Criar = async (_repositorio, _chave, issue) => issues.push({ ...issue, quando: Date.now() });
  return {
    issues,
    titulos: () => issues.map(({ titulo }) => titulo),
    criarDeVerdade,
    criar: vi.fn<Criar>(criarDeVerdade),
    procurar: vi.fn(async (_repositorio: string, _chave: string, marca: string, _desde: Date): Promise<number | undefined> => {
      const posicao = issues.findIndex(({ corpo }) => corpo.includes(marca));
      return posicao < 0 ? undefined : posicao + 1;
    }),
    anexar: vi.fn(async (_repositorio: string, _chave: string, _issue: number, _imagens: { arquivo: string; nome: string }[]) => {}),
    conferir: vi.fn(async (): Promise<{ permissao: PermissaoDeIssues; publico?: boolean }> => ({ permissao: 'cria', publico: false })),
  };
}

/** `vida.acabou`: a plataforma caiu, e nada mais do que ela pedir ao banco acontece. */
function montar(github = novoGithub()) {
  const vida = { acabou: false, depoisDe: (_sql: string) => {} };
  const dela: Banco = {
    ...banco,
    consultar: async <T>(sql: string, parametros?: unknown[]) => {
      const linhas = await (vida.acabou ? nunca() : banco.consultar<T>(sql, parametros));
      vida.depoisDe(sql);
      return vida.acabou ? nunca() : linhas;
    },
    transacao: (tarefa) => (vida.acabou ? nunca() : banco.transacao(tarefa)),
  };
  const esperarBranch = vi.fn(async (_salaId: string, _prazoMs: number): Promise<{ commit?: string; pendente: boolean }> => ({ pendente: false }));
  const avisar = vi.fn((_salaId: string) => {});
  const fila = new FilaDeIssues({ banco: dela, projetos, github, esperarBranch, avisar, pastaDeDados: raiz });
  filas.push({ fila, vida });
  return { fila, vida, github, esperarBranch, avisar };
}

const receber = (...operacoes: OperacaoDePonto[]) => pontos.receber(SALA, operacoes);
const revisao = async (sala = SALA) => (await pontos.daSala(sala)).revisao;
const enviar = async (numeros: number[], sala = SALA) => pontos.enviar(sala, numeros, await revisao(sala));
const situacao = async (numero = 1, sala = SALA) => (await banco.consultar<{ estado: string; issue: number | null; atraso: string | null; tentativas: number; imagens: string }>(
  'SELECT estado, issue, atraso, tentativas, imagens FROM pontos WHERE sala_id = $1 AND numero = $2', [sala, numero]))[0]!;
/** Pontos simples, já na fila. */
async function naFila(...numeros: number[]) {
  await receber(...numeros.map((numero, i) => registrar(i + 1, numero)));
  await enviar(numeros);
}
async function naFilaDaOutra() {
  await pontos.receber(OUTRA, [registrar(1, 1, { titulo: 'Da horta' })]);
  await enviar([1], OUTRA);
}

describe('a ordem', () => {
  it('uma issue por vez, com 1 s entre elas, na ordem do envio', async () => {
    await receber(registrar(1, 1), registrar(2, 2), registrar(3, 3));
    await enviar([3]);
    await enviar([1, 2]);
    const { fila, github, avisar } = montar();
    const antes = await revisao();
    await fila.iniciar();
    await quieto();
    expect(github.titulos()).toEqual(['Ponto 3']);
    await passar(SEGUNDO - 1);
    expect(github.issues).toHaveLength(1);
    await passar(1);
    await passar(SEGUNDO);
    expect(github.titulos()).toEqual(['Ponto 3', 'Ponto 1', 'Ponto 2']);
    expect(await situacao(2)).toEqual({ estado: 'enviado', issue: 3, atraso: null, tentativas: 0, imagens: 'sem' });
    expect(avisar.mock.calls).toEqual([[SALA], [SALA], [SALA]]);
    expect(await revisao()).toBe(antes + 3);
    expect(github.procurar).not.toHaveBeenCalled();
  });

  it('`chegou` só acorda a fila depois de iniciada, e o ponto que chega no meio do trabalho também vai', async () => {
    await naFila(1);
    const { fila, github } = montar();
    fila.chegou();
    await quieto();
    expect(github.criar).not.toHaveBeenCalled();
    const solta = Promise.withResolvers<void>();
    github.criar.mockImplementationOnce(async (...a) => { await solta.promise; return github.criarDeVerdade(...a); });
    await fila.iniciar();
    await ate(() => github.criar.mock.calls.length);
    await receber(registrar(2, 2));
    await enviar([2]);
    fila.chegou();
    fila.chegou();
    solta.resolve();
    await passar(SEGUNDO);
    expect(github.titulos()).toEqual(['Ponto 1', 'Ponto 2']);
    await passar(SEGUNDO);
    await receber(registrar(3, 3));
    await enviar([3]);
    fila.chegou(); // agora ela estava parada, sem nada a fazer
    await quieto();
    expect(github.issues).toHaveLength(3);
  });

  it('sala encerrada não impede nada', async () => {
    await naFila(1);
    await banco.consultar('UPDATE salas SET encerrada_em = now()');
    const { fila, github } = montar();
    await fila.iniciar();
    await quieto();
    expect(github.issues).toHaveLength(1);
  });

  it('`parar` espera a chamada em andamento, guarda o resultado e não começa outra', async () => {
    await naFila(1, 2);
    const { fila, github } = montar();
    const solta = Promise.withResolvers<void>();
    github.criar.mockImplementationOnce(async (...a) => { await solta.promise; return github.criarDeVerdade(...a); });
    await fila.iniciar();
    await ate(() => github.criar.mock.calls.length);
    let parou = false;
    const parada = fila.parar().then(() => { parou = true; });
    await quieto();
    expect(parou).toBe(false);
    solta.resolve();
    await parada;
    expect([(await situacao(1)).estado, (await situacao(2)).estado]).toEqual(['enviado', 'na-fila']);
    fila.chegou();
    fila.retomar('pomar');
    await passar(MINUTO);
    expect(github.criar).toHaveBeenCalledTimes(1);
  });

  it('`parar` não espera a branch nem a pausa, e não deixa relógio', async () => {
    await naFila(1);
    const { fila, github, esperarBranch } = montar();
    esperarBranch.mockImplementation(nunca);
    await fila.iniciar();
    await ate(() => esperarBranch.mock.calls.length);
    await fila.parar();
    expect(github.criar).not.toHaveBeenCalled();
    expect(await situacao()).toMatchObject({ estado: 'na-fila', tentativas: 0, atraso: null });
    const outra = montar();
    await outra.fila.iniciar();
    await quieto(); // na pausa depois da issue
    await outra.fila.parar();
    expect((outra.fila as unknown as { relogio?: unknown }).relogio).toBeUndefined();
  });
});

describe('cancelar e desfazer', () => {
  it('quem cancela antes de a criação começar fica sem issue; depois, recebe 409 e o ponto consta como enviado', async () => {
    await naFila(1, 2);
    const { fila, github, esperarBranch } = montar();
    esperarBranch.mockImplementationOnce(async () => { await pontos.cancelar(SALA, 1); return { pendente: false }; });
    github.criar.mockImplementationOnce(async (...a) => {
      await expect(pontos.cancelar(SALA, 2)).rejects.toMatchObject({ status: 409 });
      return github.criarDeVerdade(...a);
    });
    await fila.iniciar();
    await passar(SEGUNDO);
    expect(github.titulos()).toEqual(['Ponto 2']);
    expect([(await situacao(1)).estado, (await situacao(2)).estado]).toEqual(['rascunho', 'enviado']);
  });

  it('cancelar e a fila no mesmo instante: ou não há issue, ou o ponto está enviado', async () => {
    for (let vez = 1; vez <= 8; vez++) {
      await receber(registrar(vez, vez));
      await enviar([vez]);
      const { fila, github, esperarBranch } = montar();
      let cancelar: Promise<boolean> | undefined;
      esperarBranch.mockImplementation(async () => {
        cancelar = pontos.cancelar(SALA, vez).then(() => true, () => false);
        for (let i = 0; i < vez * 2; i++) await new Promise((resolver) => setImmediate(resolver));
        return { pendente: false };
      });
      await fila.iniciar();
      await ate(() => cancelar !== undefined);
      const cancelou = await cancelar;
      await quieto();
      expect([github.issues.length, (await situacao(vez)).estado]).toEqual(cancelou ? [0, 'rascunho'] : [1, 'enviado']);
      await fila.parar();
    }
  });

  it('o texto da issue é o de quando a criação começou, e não o de antes de cancelar e enviar de novo', async () => {
    await naFila(1);
    const { fila, github, esperarBranch } = montar();
    esperarBranch.mockImplementationOnce(async () => {
      await pontos.cancelar(SALA, 1);
      await pontos.editar(SALA, 1, { titulo: 'Outro título' }, await revisao());
      await enviar([1]);
      return { pendente: false };
    });
    await fila.iniciar();
    await quieto();
    expect(github.titulos()).toEqual(['Outro título']);
  });

  it('desfeito enquanto a branch é esperada, com o ponto já em `criando`: volta a rascunho, sem issue', async () => {
    await receber(mudanca(1, 1), registrar(2, 1, { mudancas: [1] }));
    await enviar([1]);
    await banco.consultar(`UPDATE pontos SET estado = 'criando', tentado_em = now() - interval '2 minutes'`);
    const { fila, github, esperarBranch } = montar();
    esperarBranch.mockImplementationOnce(async () => { await receber(desfeita(3, 1)); return { pendente: false }; });
    await fila.iniciar();
    await passar(SEGUNDO);
    expect((await situacao()).estado).toBe('rascunho');
    expect(github.criar).not.toHaveBeenCalled();
  });

  it.each([
    ['o GitHub recusou', passageiro, false, 'rascunho'],
    ['não se sabe, e a issue não existe', incerto, false, 'rascunho'],
    ['não se sabe, e a issue existe', incerto, true, 'enviado'],
  ])('desfeito durante a criação, e %s', async (_caso, erro, criou, estado) => {
    await receber(mudanca(1, 1), registrar(2, 1, { mudancas: [1] }));
    await enviar([1]);
    const { fila, github } = montar();
    github.criar.mockImplementationOnce(async (...a) => {
      await receber(desfeita(3, 1));
      if (criou) await github.criarDeVerdade(...a);
      throw erro();
    });
    await fila.iniciar();
    await passar(SEGUNDO);
    await passar(MINUTO);
    await passar(MINUTO);
    expect((await situacao()).estado).toBe(estado);
    expect(github.issues).toHaveLength(criou ? 1 : 0);
    expect(github.criar).toHaveBeenCalledTimes(1);
    if (estado === 'rascunho') { // e, enviado assim mesmo, vai
      await enviar([1]);
      fila.chegou();
      await quieto();
      expect(github.issues[0]!.corpo).toContain('foram desfeitas na sala');
    }
  });
});

describe('falhas', () => {
  it('a passageira volta à fila e espera 1, 5, 15 e 60 minutos', async () => {
    await naFila(1);
    const { fila, github } = montar();
    github.criar.mockImplementation(async () => { throw passageiro(); });
    await fila.iniciar();
    await passar(SEGUNDO);
    expect(await situacao()).toMatchObject({ estado: 'na-fila', tentativas: 1, atraso: 'Sem ligação com o GitHub.' });
    let vezes = 1;
    for (const minutos of [1, 5, 15, 60, 60]) {
      await passar(minutos * MINUTO - SEGUNDO - 1);
      expect(github.criar).toHaveBeenCalledTimes(vezes);
      await passar(1);
      expect(github.criar).toHaveBeenCalledTimes(++vezes);
      await passar(SEGUNDO);
    }
    expect(github.procurar).not.toHaveBeenCalled(); // é certo que ela não foi criada
    github.criar.mockImplementation(github.criarDeVerdade);
    await passar(60 * MINUTO);
    expect(await situacao()).toMatchObject({ estado: 'enviado', atraso: null });
  });

  it('a espera que o GitHub pede vale, se for mais, para o projeto todo, e salvá-lo não a encurta', async () => {
    await naFila(1, 2);
    await naFilaDaOutra();
    const { fila, github } = montar();
    github.criar.mockRejectedValueOnce(passageiro(10 * MINUTO));
    await fila.iniciar();
    await passar(SEGUNDO);
    await passar(SEGUNDO);
    expect(github.titulos()).toEqual(['Da horta']);
    expect((await situacao(2)).atraso).toBe('Sem ligação com o GitHub.');
    fila.retomar('pomar');
    await passar(5 * MINUTO);
    expect(github.issues).toHaveLength(1);
    await passar(5 * MINUTO);
    await passar(SEGUNDO);
    expect(github.titulos()).toEqual(['Da horta', 'Ponto 1', 'Ponto 2']);
  });

  it('nenhum relógio passa de 24 h', async () => {
    await naFila(1);
    const { fila, github } = montar();
    github.criar.mockRejectedValue(passageiro(30 * 24 * 60 * MINUTO));
    const relogios = vi.spyOn(globalThis, 'setTimeout');
    await fila.iniciar();
    await passar(SEGUNDO);
    expect(Math.max(...relogios.mock.calls.map(([, ms]) => ms ?? 0))).toBeLessThanOrEqual(24 * 60 * MINUTO);
  });

  it('a incerta fica em `criando`, e a marca é procurada antes de criar', async () => {
    await naFila(1);
    const { fila, github } = montar();
    github.criar.mockImplementationOnce(async (...a) => { await github.criarDeVerdade(...a); throw incerto(); });
    await fila.iniciar();
    await passar(SEGUNDO);
    expect(await situacao()).toMatchObject({ estado: 'criando', atraso: 'O GitHub não confirmou.' });
    await expect(pontos.cancelar(SALA, 1)).rejects.toMatchObject({ status: 409 });
    fila.retomar('pomar'); // nem assim a procura vem antes da hora
    fila.chegou();
    await passar(MINUTO - SEGUNDO - 1);
    expect(github.procurar).not.toHaveBeenCalled();
    await passar(1);
    expect(await situacao()).toMatchObject({ estado: 'enviado', issue: 1, atraso: null });
    const [{ id, enviado }] = await banco.consultar<{ id: string; enviado: Date }>('SELECT id, enviado_em AS enviado FROM pontos') as [{ id: string; enviado: Date }];
    expect(github.procurar.mock.calls).toEqual([[DADOS.repositorio, CHAVES.github, `<!-- api-ponto:${id} -->`, enviado]]);
    expect(github.criar).toHaveBeenCalledTimes(1);
  });

  it('enquanto a procura falha, nada é criado; quando ela não acha, cria, e a espera de 60 s recomeça', async () => {
    await naFila(1);
    const { fila, github } = montar();
    github.criar.mockRejectedValueOnce(incerto()).mockRejectedValueOnce(incerto());
    github.procurar.mockRejectedValueOnce(passageiro()).mockRejectedValueOnce(passageiro());
    await fila.iniciar();
    await passar(SEGUNDO);
    await passar(MINUTO);
    await passar(5 * MINUTO);
    expect([github.procurar.mock.calls.length, github.criar.mock.calls.length]).toEqual([2, 1]);
    expect(await situacao()).toMatchObject({ estado: 'criando', tentativas: 3 });
    await passar(15 * MINUTO);
    expect([github.procurar.mock.calls.length, github.criar.mock.calls.length]).toEqual([3, 2]);
    fila.retomar('pomar');
    await passar(MINUTO - 1);
    expect(github.procurar).toHaveBeenCalledTimes(3);
    await passar(SEGUNDO);
    await passar(SEGUNDO);
    expect(await situacao()).toMatchObject({ estado: 'enviado', issue: 1 });
    expect(github.issues).toHaveLength(1);
  });

  it('a que depende de alguém para o projeto, diz o motivo em todos os pontos dele, não para os outros, e volta com `retomar`', async () => {
    await naFila(1, 2);
    await naFilaDaOutra();
    const { fila, github } = montar();
    github.criar.mockRejectedValueOnce(semPermissao());
    await fila.iniciar();
    await passar(SEGUNDO);
    await passar(SEGUNDO);
    await passar(50 * MINUTO);
    expect(github.titulos()).toEqual(['Da horta']);
    for (const numero of [1, 2]) expect(await situacao(numero)).toMatchObject({ estado: 'na-fila', atraso: 'A chave não pode criar issues.' });
    await projetos.alterar('pomar', { github: 'ghp_nova' });
    fila.retomar('pomar');
    await passar(SEGUNDO);
    expect(github.titulos()).toEqual(['Da horta', 'Ponto 1', 'Ponto 2']);
    expect(github.criar.mock.calls.map(([, chave]) => chave)).toEqual([CHAVES.github, CHAVES.github, 'ghp_nova', 'ghp_nova']);
  });

  it('o projeto parado é tentado de novo de hora em hora, um ponto só, e o cadastro acompanha', async () => {
    await naFila(1, 2);
    const { fila, github } = montar();
    const permissao = async () => (await projetos.listar()).find(({ id }) => id === 'pomar')!.permissaoDeIssues;
    github.criar.mockRejectedValueOnce(semPermissao()).mockRejectedValueOnce(semPermissao());
    github.conferir.mockResolvedValue({ permissao: 'nao-cria' });
    await fila.iniciar();
    await passar(SEGUNDO);
    expect(await permissao()).toBe('nao-cria');
    await passar(60 * MINUTO - SEGUNDO - 1);
    expect(github.criar).toHaveBeenCalledTimes(1);
    await passar(1);
    await passar(SEGUNDO);
    expect(github.criar).toHaveBeenCalledTimes(2);
    github.conferir.mockResolvedValue({ permissao: 'cria' });
    await passar(60 * MINUTO - SEGUNDO);
    await passar(SEGUNDO);
    expect([await situacao(1), await situacao(2)]).toMatchObject([{ estado: 'enviado' }, { estado: 'enviado' }]);
    expect(await permissao()).toBe('cria');
  });

  it('o segredo cadastrado depois de o ponto ser escrito não sai, e só ele para', async () => {
    const segredo = 'valor-secreto-da-horta';
    await receber(registrar(1, 1, { titulo: `Senha ${segredo}` }), registrar(2, 2, { simulado: `usa ${segredo}` }), registrar(3, 3, { descricao: `é ${segredo}`, frase: segredo }), registrar(4, 4));
    await enviar([1, 2, 3, 4]);
    await projetos.alterar('pomar', { segredosDeTeste: { SENHA: segredo } });
    const { fila, github } = montar();
    await fila.iniciar();
    for (let i = 0; i < 5; i++) await passar(SEGUNDO);
    expect(github.titulos()).toEqual(['Ponto 4']);
    for (const numero of [1, 2, 3]) {
      const { estado, atraso } = await situacao(numero);
      expect([estado, atraso]).toEqual(['na-fila', expect.stringMatching(/parece uma chave de acesso ou uma senha\. Tire o ponto da fila/)]);
      await pontos.cancelar(SALA, numero);
    }
    expect(JSON.stringify(registro.mock.calls)).not.toContain(segredo);
  });

  it('a chave do projeto que foi parar num ponto não sai, seja a do GitHub ou a da Anthropic', async () => {
    const [github, anthropic] = ['chave-do-github-sem-formato', 'chave-da-anthropic-sem-formato'];
    await receber(registrar(1, 1, { descricao: `é ${github}` }), registrar(2, 2, { frase: `é ${anthropic}` }), registrar(3, 3));
    await enviar([1, 2, 3]);
    await projetos.alterar('pomar', { github, anthropic });
    const { fila, github: doGithub } = montar();
    await fila.iniciar();
    for (let i = 0; i < 4; i++) await passar(SEGUNDO);
    expect(doGithub.titulos()).toEqual(['Ponto 3']);
    for (const numero of [1, 2]) expect((await situacao(numero)).atraso).toMatch(/parece uma chave de acesso ou uma senha\. Tire o ponto da fila/);
  });

  it('a tentativa com data no futuro conta como agora', async () => {
    await naFila(1);
    await banco.consultar(`UPDATE pontos SET estado = 'criando', tentado_em = now() + interval '1 day'`);
    const { fila, github } = montar();
    await fila.iniciar();
    await passar(30 * SEGUNDO);
    fila.chegou(); // olhar de novo não recomeça a espera
    await passar(29 * SEGUNDO);
    expect(github.procurar).not.toHaveBeenCalled();
    await passar(2 * SEGUNDO);
    expect(github.issues).toHaveLength(1);
  });

  it('a volta à fila não muda a revisão, porque o cliente vê a mesma situação', async () => {
    await naFila(1);
    const { fila, github, avisar } = montar();
    const antes = await revisao();
    github.criar.mockRejectedValueOnce(passageiro());
    await fila.iniciar();
    await quieto();
    expect(await situacao()).toMatchObject({ estado: 'na-fila', tentativas: 1 });
    expect([await revisao(), avisar.mock.calls]).toEqual([antes, []]);
  });

  it('a chave trocada enquanto o GitHub recusava a anterior não deixa a fila parada', async () => {
    await naFila(1);
    const { fila, github } = montar();
    github.criar.mockImplementationOnce(async () => {
      await projetos.alterar('pomar', { github: 'ghp_nova' });
      fila.retomar('pomar');
      throw semPermissao();
    });
    await fila.iniciar();
    await passar(SEGUNDO);
    expect(await situacao()).toMatchObject({ estado: 'enviado' });
  });

  it('o conteúdo recusado só segura o próprio ponto e quem o cita', async () => {
    await receber(registrar(1, 1), registrar(2, 2, { reve: 1 }), registrar(3, 3));
    await enviar([1, 2, 3]);
    const { fila, github } = montar();
    github.criar.mockRejectedValueOnce(new ErroDeIssue('Conteúdo recusado.', 'depende-de-alguem', undefined, true));
    await fila.iniciar();
    await passar(SEGUNDO);
    await passar(SEGUNDO);
    expect(github.titulos()).toEqual(['Ponto 3']);
    expect(await situacao(1)).toMatchObject({ estado: 'na-fila', atraso: 'Conteúdo recusado.' });
    await pontos.cancelar(SALA, 1);
    await pontos.editar(SALA, 1, { titulo: 'Refeito' }, await revisao());
    await enviar([1]);
    fila.chegou(); // enviado de novo, é tentado na hora
    await passar(SEGUNDO);
    await passar(SEGUNDO);
    expect(github.titulos()).toEqual(['Ponto 3', 'Refeito', 'Ponto 2']);
  });

  it.each<[string, () => Promise<unknown>, RegExp]>([
    ['sem chave', () => banco.consultar(`UPDATE projetos SET chave_do_github = NULL WHERE id = 'pomar'`), /Falta cadastrar .*a chave do GitHub/],
    ['com a chave ilegível', () => banco.consultar(`UPDATE projetos SET chave_do_github = 'xxxx' WHERE id = 'pomar'`), /não pôde ser lida\. Cadastre-a de novo/],
  ])('o projeto %s espera alguém agir, sem falar com o GitHub', async (_caso, estragar, motivo) => {
    await naFila(1);
    await estragar();
    const { fila, github } = montar();
    await fila.iniciar();
    await passar(SEGUNDO);
    expect(await situacao()).toMatchObject({ estado: 'na-fila', atraso: expect.stringMatching(motivo) });
    expect(github.criar).not.toHaveBeenCalled();
    await projetos.alterar('pomar', { github: 'ghp_nova' });
    fila.retomar('pomar');
    await quieto();
    expect(github.issues).toHaveLength(1);
  });

  it('o ponto com defeito espera com o atraso registrado, sem laço e sem travar os outros', async () => {
    await naFila(1, 2);
    await banco.consultar(`UPDATE pontos SET enviado_em = 'infinity' WHERE numero = 1`); // não há data que se escreva assim
    await naFilaDaOutra();
    const { fila, github } = montar();
    await fila.iniciar();
    for (let i = 0; i < 4; i++) await passar(SEGUNDO);
    expect(github.titulos().sort()).toEqual(['Da horta', 'Ponto 2']);
    expect(await situacao()).toMatchObject({ estado: 'na-fila', tentativas: 1, atraso: 'A plataforma teve um problema ao preparar esta issue. Ela tenta de novo.' });
    await pontos.cancelar(SALA, 1); // pode sair da fila
  });

  it('sem o banco, tenta de novo depois de 1 minuto', async () => {
    await naFila(1);
    const { fila, github } = montar();
    const consultas = vi.spyOn(banco, 'consultar').mockRejectedValue(new Error('caiu'));
    await fila.iniciar();
    await quieto();
    const antes = consultas.mock.calls.length;
    await passar(MINUTO - 1);
    expect(consultas.mock.calls.length).toBe(antes);
    consultas.mockRestore();
    await passar(1);
    expect(github.issues).toHaveLength(1);
  });

  it('o registro e o atraso não trazem a chave', async () => {
    await naFila(1);
    const { fila, github } = montar();
    github.criar.mockRejectedValue(new TypeError('estranho'));
    await fila.iniciar();
    await passar(SEGUNDO);
    expect(await situacao()).toMatchObject({ estado: 'criando', atraso: expect.not.stringContaining('estranho') });
    expect(JSON.stringify(registro.mock.calls)).not.toContain(CHAVES.github);
    expect(registro).toHaveBeenCalled();
  });
});

describe('a queda da plataforma em cada ponto do envio: uma issue só', () => {
  type Mundo = ReturnType<typeof montar>;
  const cair = ({ vida }: Mundo) => { vida.acabou = true; };
  it.each<[string, (m: Mundo) => void, string, boolean]>([
    ['antes de marcar `criando`', (m) => m.esperarBranch.mockImplementationOnce(async () => { cair(m); return { pendente: false }; }), 'na-fila', false],
    ['logo depois de marcar', (m) => { m.vida.depoisDe = (sql) => { if (/SET estado = 'criando'/.test(sql)) cair(m); }; }, 'criando', false],
    ['com o pedido a caminho, que não chegou', (m) => m.github.criar.mockImplementationOnce(() => { cair(m); return nunca(); }), 'criando', false],
    ['com a issue criada e a resposta a caminho', (m) => m.github.criar.mockImplementationOnce(async (...a) => { cair(m); await m.github.criarDeVerdade(...a); return nunca(); }), 'criando', true],
    ['depois do 201 e antes de gravar o número', (m) => m.github.criar.mockImplementationOnce(async (...a) => { cair(m); return m.github.criarDeVerdade(...a); }), 'criando', true],
    ['durante os anexos', (m) => m.github.anexar.mockImplementationOnce(() => { cair(m); return nunca(); }), 'enviado', true],
  ])('%s', async (_caso, preparar, estado, existe) => {
    await guardarImagem(raiz, SALA, { mudanca: 1, tela: 0, momento: 'antes' }, PNG);
    await receber(mudanca(1, 1, { telas: [tela('/a', true, false)] }), registrar(2, 1, { mudancas: [1] }));
    await enviar([1]);
    const antes = montar();
    preparar(antes);
    await antes.fila.iniciar();
    await quieto();
    if (!antes.vida.acabou) await passar(SEGUNDO); // a pausa entre a issue e os anexos
    expect(antes.vida.acabou).toBe(true);
    expect((await situacao()).estado).toBe(estado);
    expect(antes.github.issues).toHaveLength(existe ? 1 : 0);

    const { fila, github } = montar(antes.github);
    github.criar.mockImplementation(github.criarDeVerdade);
    github.procurar.mockClear();
    await fila.iniciar();
    await quieto();
    if (estado === 'criando') {
      expect(github.procurar).not.toHaveBeenCalled(); // a issue nova pode ainda não aparecer na lista
      expect(github.issues).toHaveLength(existe ? 1 : 0);
    }
    await passar(MINUTO);
    await passar(MINUTO);
    await passar(MINUTO);
    expect(await situacao()).toEqual({ estado: 'enviado', issue: 1, atraso: null, tentativas: expect.any(Number), imagens: 'anexadas' });
    expect(github.issues).toHaveLength(1);
    expect(github.procurar).toHaveBeenCalledTimes(estado === 'criando' ? 1 : 0);
  });

  it('ao subir, os `criando` são procurados antes de os outros serem criados', async () => {
    await naFila(1, 2);
    await banco.consultar(`UPDATE pontos SET estado = 'criando', tentado_em = now() - interval '2 minutes' WHERE numero = 2`);
    const { fila, github } = montar();
    await fila.iniciar();
    await passar(SEGUNDO);
    expect(github.procurar.mock.invocationCallOrder[0]).toBeLessThan(github.criar.mock.invocationCallOrder[0]!);
    expect(github.titulos()).toEqual(['Ponto 2', 'Ponto 1']);
  });

  it('o banco que falha depois do 201: o número não se perde, nem é preciso procurar', async () => {
    await naFila(1);
    const { fila, github } = montar();
    const transacao = vi.spyOn(banco, 'transacao').mockRejectedValueOnce(new Error('caiu'));
    await fila.iniciar();
    await passar(SEGUNDO);
    expect(transacao).toHaveBeenCalled();
    expect((await situacao()).estado).toBe('criando');
    await passar(MINUTO);
    expect(await situacao()).toMatchObject({ estado: 'enviado', issue: 1 });
    expect([github.criar.mock.calls.length, github.procurar.mock.calls.length]).toEqual([1, 0]);
  });
});

describe('o ponto que revê outro', () => {
  it('espera a issue dele e a cita', async () => {
    await receber(registrar(1, 1), registrar(2, 2, { reve: 1 }));
    await enviar([2]);
    await enviar([1]);
    const { fila, github } = montar();
    await fila.iniciar();
    await passar(SEGUNDO);
    expect(github.titulos()).toEqual(['Ponto 1', 'Ponto 2']);
    expect(github.issues[1]!.corpo).toContain('Revê a solicitação #1.');
  });

  it('segue sem citação se o envio dele foi cancelado, assim que a fila é avisada', async () => {
    await receber(registrar(1, 1), registrar(2, 2, { reve: 1 }));
    await enviar([1, 2]);
    const { fila, github } = montar();
    github.criar.mockRejectedValueOnce(passageiro());
    await fila.iniciar();
    await passar(SEGUNDO);
    expect(github.issues).toHaveLength(0);
    expect((await situacao(2)).atraso).toBe('Espera a issue do ponto 1.');
    await pontos.cancelar(SALA, 1);
    fila.chegou();
    await quieto();
    expect(github.titulos()).toEqual(['Ponto 2']);
    expect(github.issues[0]!.corpo).not.toContain('Revê');
  });
});

describe('o repositório', () => {
  it.each<[string, () => Promise<unknown>]>([
    ['o do projeto mudou', () => projetos.alterar('pomar', { repositorio: 'https://github.com/exemplo/outra.git', github: 'ghp_nova' })],
    ['não se sabe o da sala', () => banco.consultar('UPDATE salas SET repositorio = NULL')],
  ])('%s: não é possível enviar, e nada vai', async (_caso, mudar) => {
    await naFila(1);
    await mudar();
    const { fila, github, avisar } = montar();
    await fila.iniciar();
    await quieto();
    expect(await situacao()).toMatchObject({ estado: 'impossivel', atraso: expect.stringContaining('repositório') });
    expect(registro.mock.calls.map((partes: unknown[]) => format(...partes))).toContainEqual(expect.stringMatching(`^O ponto 1 da sala ${SALA} não pôde ser enviado: O repositório do projeto mudou`));
    expect(avisar).toHaveBeenCalledWith(SALA);
    expect(github.criar).not.toHaveBeenCalled();
  });

  it('o que talvez já tenha issue no anterior não é criado no novo, e o motivo diz isso', async () => {
    await naFila(1);
    await banco.consultar(`UPDATE pontos SET estado = 'criando', tentado_em = now() - interval '1 hour'`);
    await projetos.alterar('pomar', { repositorio: 'https://github.com/exemplo/outra.git', github: 'ghp_nova' });
    const { fila, github } = montar();
    await fila.iniciar();
    await quieto();
    expect(await situacao()).toMatchObject({ estado: 'impossivel', atraso: expect.stringContaining('pode ter sido criada no anterior') });
    expect([github.criar.mock.calls.length, github.procurar.mock.calls.length]).toEqual([0, 0]);
  });
});

describe('o endereço trocado e destrocado', () => {
  const NOVO = 'https://github.com/exemplo/outra.git';
  const trocar = (repositorio: string) => projetos.alterar('pomar', { repositorio, github: 'ghp_nova' });

  it.each<[string, boolean, string | null]>([
    ['na fila', false, null],
    ['talvez criada, e foi', true, 'criou'],
    ['talvez criada, e não foi', true, null],
  ])('%s: uma issue só, no repositório da sala', async (_caso, talvez, criou) => {
    await naFila(1);
    const antes = montar();
    if (talvez) {
      antes.github.criar.mockImplementationOnce(async (...a) => { antes.vida.acabou = true; if (criou) await antes.github.criarDeVerdade(...a); return nunca(); });
      await antes.fila.iniciar();
      await quieto();
    }
    await trocar(NOVO);
    antes.vida.acabou = true;
    const { fila, github } = montar(antes.github);
    github.criar.mockClear();
    await fila.iniciar();
    await passar(MINUTO);
    expect((await situacao()).estado).toBe('impossivel');
    fila.retomar('pomar'); // salvo de novo, ainda com o outro endereço
    await passar(MINUTO);
    expect((await situacao()).estado).toBe('impossivel');
    if (talvez) await expect(pontos.cancelar(SALA, 1)).rejects.toMatchObject({ status: 409 });
    await trocar(DADOS.repositorio);
    fila.retomar('pomar');
    await quieto();
    await passar(MINUTO);
    expect(await situacao()).toMatchObject({ estado: 'enviado', issue: 1, atraso: null });
    expect(github.issues).toHaveLength(1);
    expect(github.criar.mock.calls.map(([repositorio]) => repositorio)).toEqual(criou ? [] : [DADOS.repositorio]);
    expect(github.procurar).toHaveBeenCalledTimes(talvez ? 1 : 0);
  });

  it.each([false, true])('desfeito enquanto era impossível: volta a rascunho (talvez criada: %s)', async (talvez) => {
    await receber(mudanca(1, 1), registrar(2, 1, { mudancas: [1] }));
    await enviar([1]);
    if (talvez) await banco.consultar(`UPDATE pontos SET estado = 'criando', tentado_em = now() - interval '2 minutes'`);
    await trocar(NOVO);
    const { fila, github } = montar();
    await fila.iniciar();
    await quieto();
    await receber(desfeita(3, 1));
    await trocar(DADOS.repositorio);
    fila.retomar('pomar');
    await passar(SEGUNDO);
    await passar(SEGUNDO);
    expect((await situacao()).estado).toBe('rascunho');
    expect(github.criar).not.toHaveBeenCalled();
  });

  it('destrocado com a plataforma parada, volta na subida; e o cancelado não volta', async () => {
    await naFila(1, 2);
    await trocar(NOVO);
    const { fila, github } = montar();
    await fila.iniciar();
    await passar(SEGUNDO);
    await passar(SEGUNDO);
    await fila.parar();
    await pontos.cancelar(SALA, 2);
    await trocar(DADOS.repositorio);
    const outra = montar(github);
    await outra.fila.iniciar();
    await passar(SEGUNDO);
    expect(github.titulos()).toEqual(['Ponto 1']);
    expect((await situacao(2)).estado).toBe('rascunho');
  });
});

describe('o código', () => {
  const linhaDoCodigo = async (mudancas: number[], branch: { commit?: string; pendente: boolean }) => {
    await receber(registrar(20, 1, { mudancas }));
    await enviar([1]);
    const { fila, github, esperarBranch } = montar();
    esperarBranch.mockResolvedValue(branch);
    await fila.iniciar();
    await quieto();
    return /\*\*No código:\*\* (.*)/.exec(github.issues[0]!.corpo)![1]!;
  };
  beforeEach(() => receber(mudanca(1, 1), mudanca(2, 2), mudanca(3, 3), mudanca(4, 4), desfeita(5, 4)));
  const curto = (numero: number) => `[${commit(numero).slice(0, 7)}](https://github.com/exemplo/loja/commit/${commit(numero)})`;
  const BRANCH = `na branch [sala/${SALA}](https://github.com/exemplo/loja/tree/sala/${SALA}).`;

  it('com a branch em dia, todos os commits que valem', async () => {
    expect(await linhaDoCodigo([1, 3, 4], { commit: commit(3), pendente: false })).toBe(`commits ${curto(1)} e ${curto(3)}, ${BRANCH}`);
  });
  it('com a branch atrasada, só os que já estão nela', async () => {
    expect(await linhaDoCodigo([1, 3], { commit: commit(2), pendente: true })).toBe(`commit ${curto(1)}, ${BRANCH}`);
  });
  it('sem saber até onde a branch vai, só o link dela', async () => {
    expect(await linhaDoCodigo([1], { commit: 'f'.repeat(40), pendente: true })).toBe(BRANCH);
  });
  it('sem branch ainda', async () => {
    expect(await linhaDoCodigo([1], { pendente: true })).toContain('ainda não estava no GitHub');
  });
  it('sem branch, porque a chave só lê', async () => {
    await projetos.conferirPermissao('pomar', async () => 'so-le');
    expect(await linhaDoCodigo([1], { pendente: true })).toContain('só permite ler');
  });
  it('a mudança que a plataforma não conhece não é "nada foi alterado", nem desfeita', async () => {
    expect(await linhaDoCodigo([4, 9], { commit: commit(3), pendente: false })).toBe(BRANCH);
  });
  it('tudo desfeito, e sem mudança nenhuma', async () => {
    expect(await linhaDoCodigo([4], { commit: commit(3), pendente: false })).toContain('foram desfeitas');
  });
  it('sem mudança nenhuma', async () => {
    expect(await linhaDoCodigo([], { commit: commit(3), pendente: false })).toContain('nada foi alterado');
  });

  it('a sala que volta a ter pontos, no mesmo trabalho contínuo, espera a branch de novo', async () => {
    await receber(registrar(20, 1));
    await enviar([1]);
    await naFilaDaOutra();
    const { fila, github, esperarBranch } = montar();
    github.criar.mockImplementationOnce(github.criarDeVerdade).mockImplementationOnce(async (...a) => {
      await receber(registrar(30, 5));
      await enviar([5]);
      return github.criarDeVerdade(...a);
    });
    await fila.iniciar();
    await passar(SEGUNDO);
    await passar(SEGUNDO);
    expect(esperarBranch.mock.calls).toEqual([[SALA, 15_000], [OUTRA, 15_000], [SALA, 15_000]]);
  });

  it('espera até 15 s pela branch, uma vez só por sala', async () => {
    await receber(registrar(20, 1, { mudancas: [1] }), registrar(21, 2, { mudancas: [2] }));
    await enviar([1, 2]);
    const { fila, github, esperarBranch } = montar();
    esperarBranch.mockResolvedValue({ pendente: true });
    await fila.iniciar();
    await passar(SEGUNDO);
    expect(esperarBranch.mock.calls).toEqual([[SALA, 15_000], [SALA, 0]]);
    expect(github.issues).toHaveLength(2);
  });
});

describe('as imagens', () => {
  const comImagens = async () => {
    for (const momento of ['antes', 'depois'] as const) await guardarImagem(raiz, SALA, { mudanca: 1, tela: 0, momento }, PNG);
    await receber(mudanca(1, 1, { telas: [tela('/a')] }), registrar(2, 1, { mudancas: [1] }), registrar(3, 2));
    await enviar([1, 2]);
  };
  const motivo = async () => (await banco.consultar<{ motivo: string | null }>('SELECT motivo_das_imagens AS motivo FROM pontos WHERE numero = 1'))[0]!.motivo;
  const arquivo = (momento: string) => expect.stringMatching(new RegExp(`/salas/${SALA}/pontos/1-0-${momento}\\.png$`));

  it('são anexadas depois das issues, as de quando a issue foi escrita, mesmo que a mudança tenha sido desfeita', async () => {
    await comImagens();
    const { fila, github } = montar();
    await fila.iniciar();
    await quieto();
    await receber(desfeita(4, 1));
    await passar(SEGUNDO);
    expect(github.issues).toHaveLength(2);
    expect(github.anexar).not.toHaveBeenCalled();
    await passar(SEGUNDO);
    expect(github.anexar.mock.calls).toEqual([
      [DADOS.repositorio, CHAVES.github, 1, [{ arquivo: arquivo('antes'), nome: 'Antes' }, { arquivo: arquivo('depois'), nome: 'Depois' }]],
    ]);
    expect([(await situacao(1)).imagens, (await situacao(2)).imagens]).toEqual(['anexadas', 'sem']);
  });

  it.each([['passageira', passageiro], ['que depende de alguém', semPermissao]])('a falha %s é tentada 3 vezes, não recria a issue nem para o projeto', async (_caso, erro) => {
    await comImagens();
    const { fila, github } = montar();
    github.anexar.mockImplementation(async () => { throw erro(); });
    await fila.iniciar();
    await passar(SEGUNDO);
    await passar(SEGUNDO);
    expect(github.anexar).toHaveBeenCalledTimes(1);
    await receber(registrar(4, 3));
    await enviar([3]);
    fila.chegou();
    await passar(SEGUNDO);
    expect(github.issues).toHaveLength(3);
    await passar(MINUTO);
    expect(await situacao()).toMatchObject({ estado: 'enviado', imagens: 'pendentes', tentativas: 2 });
    await passar(5 * MINUTO);
    await passar(60 * MINUTO);
    expect(github.anexar).toHaveBeenCalledTimes(3);
    expect(await situacao()).toMatchObject({ estado: 'enviado', issue: 1, imagens: 'sem' });
    expect(await motivo()).toBe(erro().message);
    expect(github.issues).toHaveLength(3);
  });

  it('uma queda em cada tentativa não zera a contagem', async () => {
    await comImagens();
    const github = novoGithub();
    for (let vez = 1; vez <= 4; vez++) {
      const { fila, vida } = montar(github);
      github.anexar.mockImplementation(() => { vida.acabou = true; return nunca(); });
      await fila.iniciar();
      await quieto();
      for (let i = 0; i < 2 && !vida.acabou; i++) await passar(SEGUNDO);
    }
    expect(github.anexar).toHaveBeenCalledTimes(3);
    expect(await situacao()).toMatchObject({ estado: 'enviado', imagens: 'sem' });
    expect(await motivo()).toBe('A plataforma foi interrompida enquanto anexava as imagens.');
    expect(github.issues).toHaveLength(2);
  });

  it('a que não está mais no disco não impede a outra; sem nenhuma, fica sem', async () => {
    await comImagens();
    rmSync(`${raiz}/salas/${SALA}/pontos/1-0-antes.png`);
    const { fila, github } = montar();
    github.anexar.mockRejectedValueOnce(passageiro());
    await fila.iniciar();
    await passar(SEGUNDO);
    await passar(SEGUNDO);
    expect(github.anexar.mock.calls[0]![3]).toEqual([{ arquivo: arquivo('depois'), nome: 'Depois' }]);
    rmSync(`${raiz}/salas/${SALA}/pontos/1-0-depois.png`);
    await passar(MINUTO);
    await passar(MINUTO);
    expect(github.anexar).toHaveBeenCalledTimes(1);
    expect((await situacao()).imagens).toBe('sem');
    expect(await motivo()).toBe('As imagens não estão mais na plataforma.');
  });

  it('a promessa de tentar de novo sai do motivo na última vez, e o motivo some quando elas entram', async () => {
    await comImagens();
    const { fila, github } = montar();
    const falha = () => new ErroDeIssue('Não deu. A plataforma tenta de novo.', 'passageiro');
    github.anexar.mockRejectedValueOnce(falha());
    await fila.iniciar();
    await passar(SEGUNDO);
    await passar(SEGUNDO);
    expect(await motivo()).toBe('Não deu. A plataforma tenta de novo.');
    await passar(MINUTO);
    expect([(await situacao()).imagens, await motivo()]).toEqual(['anexadas', null]);
    await banco.consultar(`UPDATE pontos SET imagens = 'pendentes', tentativas = 2 WHERE numero = 1`);
    github.anexar.mockRejectedValueOnce(falha());
    fila.chegou();
    await passar(SEGUNDO);
    expect([(await situacao()).imagens, await motivo()]).toEqual(['sem', 'Não deu.']);
  });

  it('a leitura dos arquivos que falha também conta como tentativa', async () => {
    await comImagens();
    await banco.consultar(`UPDATE pontos SET imagens_da_issue = '[{"nome": "Antes", "mudanca": -1, "tela": 0}]', estado = 'enviado', issue = 1 WHERE numero = 1`);
    const { fila, github } = montar();
    await fila.iniciar();
    for (const espera of [SEGUNDO, MINUTO, 5 * MINUTO, MINUTO]) await passar(espera);
    expect(await situacao()).toMatchObject({ imagens: 'sem', tentativas: 3 });
    expect(await motivo()).toBe('A plataforma teve um problema ao anexar as imagens.');
    expect(github.anexar).not.toHaveBeenCalled();
  });
});

describe('a permissão', () => {
  it('a subida confere todos os projetos antes de começar, e um que falha não impede os outros', async () => {
    await naFila(1);
    const { fila, github } = montar();
    github.conferir.mockResolvedValueOnce({ permissao: 'nao-cria', publico: true });
    github.criar.mockImplementationOnce(async (...a) => { expect(github.conferir).toHaveBeenCalledTimes(2); return github.criarDeVerdade(...a); });
    await fila.iniciar();
    await quieto();
    expect((await projetos.listar()).map(({ permissaoDeIssues, repositorioPublico }) => [permissaoDeIssues, repositorioPublico]))
      .toEqual([['nao-cria', true], ['cria', false]]);
    expect(github.issues).toHaveLength(1);
  });

  it('se os projetos não puderem ser lidos na subida, o que não pôde ir volta no próximo trabalho da fila', async () => {
    await naFila(1);
    await banco.consultar(`UPDATE pontos SET estado = 'impossivel', atraso = 'O repositório mudou.'`);
    const { fila, github } = montar();
    vi.spyOn(projetos, 'listar').mockRejectedValueOnce(new Error('sem banco')).mockRejectedValueOnce(new Error('sem banco'));
    await fila.iniciar();
    await passar(0);
    expect(github.issues).toHaveLength(0);
    await passar(MINUTO); // o próprio trabalho que falhou marca o seguinte
    expect(github.titulos()).toEqual(['Ponto 1']);
    expect(github.conferir).toHaveBeenCalled();
  });

  it('conferir a de um projeto retoma os pontos dele, mesmo que a conferência falhe', async () => {
    await naFila(1);
    const { fila, github } = montar();
    github.criar.mockRejectedValueOnce(semPermissao());
    await fila.iniciar();
    await passar(SEGUNDO);
    github.conferir.mockRejectedValueOnce(new Error('estranho'));
    await fila.conferirPermissao('pomar');
    await quieto();
    expect(github.issues).toHaveLength(1);
  });
});
