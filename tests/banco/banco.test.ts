import { cpSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { abrirBanco, type Banco } from '../../src/banco/banco.js';
import { criarEsquemaDeTeste, type EsquemaDeTeste } from '../apoio/banco-de-teste.js';

let esquema: EsquemaDeTeste | undefined; // sem o banco no ar, nem chega a existir
let pasta: string;
let abertos: Banco[];
beforeEach(async () => {
  abertos = [];
  esquema = undefined;
  pasta = mkdtempSync(join(tmpdir(), 'api-migracoes-'));
  esquema = await criarEsquemaDeTeste();
});
afterEach(async () => {
  rmSync(pasta, { recursive: true, force: true });
  await Promise.all(abertos.map((banco) => banco.fechar()));
  await esquema?.apagar();
});

async function abrir(pastaDeMigracoes?: string): Promise<Banco> {
  const banco = await abrirBanco(esquema!.url, pastaDeMigracoes);
  abertos.push(banco);
  return banco;
}

const migracao = (nome: string, sql: string) => writeFileSync(join(pasta, nome), sql);
const tabelas = async (banco: Banco) =>
  (await banco.consultar<{ nome: string }>(
    'SELECT table_name AS nome FROM information_schema.tables WHERE table_schema = current_schema() ORDER BY 1',
  )).map(({ nome }) => nome);
const aplicadas = async (banco: Banco) =>
  (await banco.consultar<{ nome: string }>('SELECT nome FROM migracoes ORDER BY nome')).map(({ nome }) => nome);

describe('migrações', () => {
  it('a primeira subida cria as tabelas da plataforma; a segunda não repete nada', async () => {
    const primeiro = await abrir();
    expect(await tabelas(primeiro)).toEqual([
      'clientes_do_projeto', 'conhecimento_do_produto', 'conhecimento_tecnico', 'migracoes', 'mudancas', 'pontos', 'preparos', 'projetos', 'salas', 'sessoes', 'usuarios',
    ]);
    const antes = await primeiro.consultar('SELECT * FROM migracoes');
    expect(await (await abrir()).consultar('SELECT * FROM migracoes')).toEqual(antes);
  });

  it('subidas simultâneas aplicam uma só vez', async () => {
    migracao('001-a.sql', 'CREATE TABLE a (n int); INSERT INTO a SELECT 1 FROM pg_sleep(0.2);');
    const [banco] = await Promise.all([abrir(pasta), abrir(pasta), abrir(pasta)]);
    expect(await banco.consultar('SELECT n FROM a')).toEqual([{ n: 1 }]);
    expect(await aplicadas(banco)).toEqual(['001-a.sql']);
  });

  it('aplica em ordem só as que faltam', async () => {
    migracao('001-a.sql', 'CREATE TABLE a (n int)');
    await abrir(pasta);
    migracao('003-c.sql', 'INSERT INTO a SELECT count(*) FROM b');
    migracao('002-b.sql', 'CREATE TABLE b (n int)');
    const banco = await abrir(pasta);
    expect(await aplicadas(banco)).toEqual(['001-a.sql', '002-b.sql', '003-c.sql']);
    expect(await banco.consultar('SELECT n FROM a')).toEqual([{ n: 0 }]);
  });

  it('a que falha não deixa nada pela metade, mantém as anteriores e pode ser repetida', async () => {
    migracao('001-a.sql', 'CREATE TABLE a (n int)');
    migracao('002-b.sql', 'CREATE TABLE b (n int); INSERT INTO inexistente VALUES (1);');
    await expect(abrir(pasta)).rejects.toThrow(/002-b\.sql.*inexistente/);

    rmSync(join(pasta, '002-b.sql'));
    const banco = await abrir(pasta);
    expect(await tabelas(banco)).toEqual(['a', 'migracoes']);
    expect(await aplicadas(banco)).toEqual(['001-a.sql']);

    migracao('002-b.sql', 'CREATE TABLE b (n int)');
    expect(await tabelas(await abrir(pasta))).toEqual(['a', 'b', 'migracoes']);
  });
});

describe('tabelas', () => {
  const novoUsuario = (banco: Banco, email: string) =>
    banco.consultar<{ id: string }>(
      `INSERT INTO usuarios (nome, email, resumo_da_senha, papel) VALUES ('Ana', $1, 'r', 'cliente') RETURNING id`,
      [email],
    );
  const novoProjeto = (banco: Banco, id: string, teto = '10') =>
    banco.consultar(
      `INSERT INTO projetos (id, nome, repositorio, branch, receita, modelo, teto_por_sala_usd)
       VALUES ($1, 'P', 'r', 'main', 'x.json', 'm', $2)`,
      [id, teto],
    );

  it('o e-mail é único sem diferenciar maiúsculas', async () => {
    const banco = await abrir();
    await novoUsuario(banco, 'ana@exemplo.com');
    await expect(novoUsuario(banco, 'Ana@Exemplo.com')).rejects.toMatchObject({ code: '23505' });
  });

  it('recusa id de projeto fora do formato e teto que não limita', async () => {
    const banco = await abrir();
    await novoProjeto(banco, 'a'.repeat(20));
    for (const id of ['', 'a'.repeat(21), 'Projeto', 'a_b', 'a\n']) {
      await expect(novoProjeto(banco, id), id).rejects.toMatchObject({ code: '23514' });
    }
    for (const teto of ['0', '-1', 'NaN', 'Infinity']) {
      await expect(novoProjeto(banco, 'p', teto), teto).rejects.toMatchObject({ code: '23514' });
    }
  });

  it('a sala nasce sem gasto e em uso', async () => {
    const banco = await abrir();
    const [{ id }] = await novoUsuario(banco, 'ana@exemplo.com');
    await novoProjeto(banco, 'p');
    const [sala] = await banco.consultar(
      `INSERT INTO salas (id, projeto_id, usuario_id, branch, teto_usd) VALUES ('s1', 'p', $1, 'main', 10)
       RETURNING gasto_usd::float AS gasto, criada_em = usada_em AS em_uso, encerrada_em`,
      [id],
    );
    expect(sala).toEqual({ gasto: 0, em_uso: true, encerrada_em: null });
  });

  it('a migração da branch: a sala de antes fica com o repositório do projeto, e nada pendente', async () => {
    const daPlataforma = new URL('../../src/banco/migracoes/', import.meta.url);
    for (const nome of readdirSync(daPlataforma).filter((nome) => nome < '004')) cpSync(new URL(nome, daPlataforma), join(pasta, nome));
    const antes = await abrir(pasta);
    const [{ id }] = await novoUsuario(antes, 'ana@exemplo.com');
    await novoProjeto(antes, 'p');
    await antes.consultar(`INSERT INTO salas (id, projeto_id, usuario_id, branch, teto_usd) VALUES ('s1', 'p', $1, 'main', 10)`, [id]);
    const depois = await abrir();
    expect(await depois.consultar(
      `SELECT salas.repositorio = projetos.repositorio AS mesmo, branch_commit, branch_erro, branch_pendente, permissao_do_github
       FROM salas JOIN projetos ON projetos.id = projeto_id`,
    )).toEqual([{ mesmo: true, branch_commit: null, branch_erro: null, branch_pendente: false, permissao_do_github: null }]);
  });

  it('a migração do conhecimento: a sala de antes começa sem nenhuma anotação recebida', async () => {
    const daPlataforma = new URL('../../src/banco/migracoes/', import.meta.url);
    for (const nome of readdirSync(daPlataforma).filter((nome) => nome < '005')) cpSync(new URL(nome, daPlataforma), join(pasta, nome));
    const antes = await abrir(pasta);
    const [{ id }] = await novoUsuario(antes, 'ana@exemplo.com');
    await novoProjeto(antes, 'p');
    await antes.consultar(`INSERT INTO salas (id, projeto_id, usuario_id, branch, teto_usd) VALUES ('s1', 'p', $1, 'main', 10)`, [id]);
    expect(await (await abrir()).consultar('SELECT id, ultima_anotacao FROM salas')).toEqual([{ id: 's1', ultima_anotacao: 0 }]);
  });
});

describe('transacao', () => {
  let banco: Banco;
  beforeEach(async () => {
    migracao('001-a.sql', 'CREATE TABLE a (n int)');
    banco = await abrir(pasta);
  });
  const linhas = () => banco.consultar('SELECT n FROM a');

  it('confirma no fim e devolve o resultado; antes disso, ninguém mais vê', async () => {
    const resultado = await banco.transacao(async (dentro) => {
      await dentro.consultar('INSERT INTO a VALUES ($1)', [1]);
      expect(await linhas()).toEqual([]);
      return 'feito';
    });
    expect(resultado).toBe('feito');
    expect(await linhas()).toEqual([{ n: 1 }]);
  });

  it('desfaz tudo quando a tarefa falha, e repassa o erro', async () => {
    const erro = new Error('desisti');
    await expect(banco.transacao(async (dentro) => {
      await dentro.consultar('INSERT INTO a VALUES (1)');
      throw erro;
    })).rejects.toBe(erro);
    expect(await linhas()).toEqual([]);
  });

  it('não finge sucesso quando a tarefa engole o erro de uma consulta', async () => {
    await expect(banco.transacao(async (dentro) => {
      await dentro.consultar('INSERT INTO a VALUES (1)');
      await dentro.consultar('SELECT * FROM inexistente').catch(() => undefined);
    })).rejects.toThrow(/desfeita/);
    expect(await linhas()).toEqual([]);
  });

  it('uma transação não abre outra', async () => {
    await expect(banco.transacao((dentro) => dentro.transacao(async () => 1))).rejects.toThrow(/dentro de outra/);
  });

  it('a conexão que cai no meio falha só aquela transação', async () => {
    await expect(banco.transacao(async (dentro) => {
      const [{ pid }] = await dentro.consultar<{ pid: number }>('SELECT pg_backend_pid() AS pid');
      await banco.consultar('SELECT pg_terminate_backend($1)', [pid]);
      await new Promise((resolver) => setTimeout(resolver, 100)); // a queda chega sem consulta em andamento
      await dentro.consultar('INSERT INTO a VALUES (1)');
    })).rejects.toThrow();
    expect(await linhas()).toEqual([]);
  });
});

describe('sem banco', () => {
  it('diz o comando que o sobe, sem mostrar a senha', async () => {
    const erro = await abrirBanco('postgres://plataforma:senha-secreta@127.0.0.1:1/x').catch((e: unknown) => e);
    expect(String(erro)).toContain('docker compose -f infra/compose.yaml up -d');
    expect(JSON.stringify(erro, Object.getOwnPropertyNames(erro))).not.toContain('senha-secreta');
  });

  it('URL inválida: cita a variável, sem mostrar a senha', async () => {
    const erro = await abrirBanco('postgres://plataforma:senha-secreta@:porta').catch((e: unknown) => e);
    expect(String(erro)).toContain('API_BANCO');
    expect(JSON.stringify(erro, Object.getOwnPropertyNames(erro))).not.toContain('senha-secreta');
  });
});
