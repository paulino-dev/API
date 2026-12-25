import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { abrirBanco, type Banco } from '../../src/banco/banco.js';
import { conferirSenha, resumirSenha } from '../../src/seguranca/senha.js';
import { Sessoes } from '../../src/usuarios/sessoes.js';
import { criarPrimeiroAdministrador, Usuarios } from '../../src/usuarios/usuarios.js';
import { criarEsquemaDeTeste, type EsquemaDeTeste } from '../apoio/banco-de-teste.js';

vi.mock('../../src/seguranca/senha.js', { spy: true });
vi.setConfig({ testTimeout: 30_000, hookTimeout: 30_000 }); // cada senha custa caro de propósito, e mais ainda com a máquina ocupada

let esquema: EsquemaDeTeste | undefined;
let banco: Banco;
let sessoes: Sessoes;
let usuarios: Usuarios;
beforeAll(async () => {
  esquema = await criarEsquemaDeTeste();
  banco = await abrirBanco(esquema.url);
  sessoes = new Sessoes(banco);
  usuarios = new Usuarios(banco, sessoes);
});
afterAll(async () => {
  await banco?.fechar();
  await esquema?.apagar();
});
beforeEach(() => banco.consultar('TRUNCATE usuarios CASCADE'));
afterEach(() => vi.restoreAllMocks());

const SENHA = 'senha bem longa';
const ana = { nome: 'Ana', email: 'Ana@Exemplo.com', senha: SENHA, papel: 'cliente' } as const;

describe('Usuarios', () => {
  it('cria, guarda o e-mail em minúsculas e autentica com ele em qualquer caixa', async () => {
    const criada = await usuarios.criar(ana);
    expect(criada).toEqual({ id: expect.any(String), nome: 'Ana', email: 'ana@exemplo.com', papel: 'cliente', ativo: true });
    expect(await usuarios.autenticar(' ANA@exemplo.COM ', SENHA)).toEqual(criada);
    expect(await usuarios.listar()).toEqual([criada]);
    expect(JSON.stringify(await banco.consultar('SELECT * FROM usuarios'))).not.toContain(SENHA);
  });

  it('não autentica com senha errada, e-mail inexistente ou malformado, nem usuário desativado', async () => {
    const { id } = await usuarios.criar(ana);
    for (const [email, senha] of [
      [ana.email, 'outra senha longa'], [ana.email, ''], ['bia@exemplo.com', SENHA], ['', SENHA], ['ana\0@exemplo.com', SENHA],
    ]) {
      expect(await usuarios.autenticar(email!, senha!), email).toBeUndefined();
    }
    await usuarios.alterar(id, { ativo: false });
    expect(await usuarios.autenticar(ana.email, SENHA)).toBeUndefined();
    await usuarios.alterar(id, { ativo: true });
    expect(await usuarios.autenticar(ana.email, SENHA)).toMatchObject({ id });
  });

  // Contar as derivações, e não medir o tempo, que varia com a carga da máquina: as duas custam o mesmo.
  it('e-mail inexistente ou malformado custa o mesmo que uma senha errada', async () => {
    await usuarios.criar(ana);
    for (const email of [ana.email, 'bia@exemplo.com', 'x']) {
      vi.mocked(conferirSenha).mockClear();
      vi.mocked(resumirSenha).mockClear();
      expect(await usuarios.autenticar(email, 'senha errada')).toBeUndefined();
      const derivacoes = [...vi.mocked(conferirSenha).mock.calls, ...vi.mocked(resumirSenha).mock.calls];
      expect(derivacoes.map(([senha]) => senha), email).toEqual(['senha errada']);
    }
  });

  it('recusa e-mail repetido, sem diferenciar maiúsculas', async () => {
    await usuarios.criar(ana);
    await expect(usuarios.criar({ ...ana, email: 'ANA@EXEMPLO.COM' })).rejects.toThrow('Já existe um usuário com este e-mail.');
    expect(await usuarios.listar()).toHaveLength(1);
  });

  it.each([
    [{ nome: ' ' }, /nome/],
    [{ email: 'ana' }, /e-mail/],
    [{ email: 'ana@exemplo' }, /e-mail/],
    [{ email: `${'a'.repeat(250)}@exemplo.com` }, /e-mail/],
    [{ senha: 'só 9 letr' }, /10 a 200/],
    [{ senha: 'x'.repeat(201) }, /10 a 200/],
  ])('recusa %j', async (campos, mensagem) => {
    await expect(usuarios.criar({ ...ana, ...campos })).rejects.toThrow(mensagem);
    expect(await usuarios.listar()).toEqual([]);
  });

  it('a senha tem de 10 a 200 caracteres, contados como a pessoa os vê', async () => {
    await usuarios.criar({ ...ana, senha: 'ç'.normalize('NFD').repeat(200) });
    await usuarios.criar({ ...ana, email: 'bia@exemplo.com', senha: 'x'.repeat(10) });
    await expect(usuarios.criar({ ...ana, email: 'c@exemplo.com', senha: 'ç'.normalize('NFD').repeat(9) })).rejects.toThrow(/10 a 200/);
  });

  it('alterar o nome mantém as sessões; desativar ou trocar a senha as derruba e avisa', async () => {
    const { id } = await usuarios.criar(ana);
    const outra = await usuarios.criar({ ...ana, email: 'bia@exemplo.com' });
    const daOutra = await sessoes.abrir(outra.id);
    const avisoDaOutra = vi.fn();
    sessoes.aoCair(daOutra, avisoDaOutra);
    for (const mudanca of [{ senha: 'uma senha nova' }, { ativo: false }]) {
      const [um, dois] = [await sessoes.abrir(id), await sessoes.abrir(id)];
      const avisos = [vi.fn(), vi.fn(), vi.fn()];
      sessoes.aoCair(um, avisos[0]!);
      sessoes.aoCair(um, avisos[1]!);
      sessoes.aoCair(dois, avisos[2]!);
      await usuarios.alterar(id, { nome: 'Ana Maria', ativo: true });
      expect((await sessoes.obter(um))?.usuario.nome).toBe('Ana Maria');
      for (const aviso of avisos) expect(aviso).not.toHaveBeenCalled();
      await usuarios.alterar(id, mudanca);
      for (const aviso of avisos) expect(aviso).toHaveBeenCalledOnce();
      expect(await sessoes.obter(um)).toBeUndefined();
      expect(await sessoes.obter(dois)).toBeUndefined();
    }
    expect(await sessoes.obter(daOutra)).toBeDefined();
    expect(avisoDaOutra).not.toHaveBeenCalled();
    await usuarios.alterar(id, { ativo: true });
    expect(await usuarios.autenticar(ana.email, SENHA)).toBeUndefined();
    expect(await usuarios.autenticar(ana.email, 'uma senha nova')).toMatchObject({ id });
  });

  it('alteração inválida ou de quem não existe não muda nada', async () => {
    const { id } = await usuarios.criar(ana);
    const token = await sessoes.abrir(id);
    await expect(usuarios.alterar(id, { nome: 'Outra', senha: 'curta' })).rejects.toThrow(/10 a 200/);
    await expect(usuarios.alterar(id, { nome: '' })).rejects.toThrow(/nome/);
    await expect(usuarios.alterar(crypto.randomUUID(), { nome: 'X' })).rejects.toThrow('Usuário não encontrado.');
    expect((await sessoes.obter(token))?.usuario.nome).toBe('Ana');
  });

  it('senha trocada, ou usuário desativado, durante a conferência: o login não vale', async () => {
    const { id } = await usuarios.criar(ana);
    for (const mudanca of [{ senha: 'uma senha nova' }, { senha: SENHA, ativo: false }]) {
      const consultar = banco.consultar.bind(banco);
      const espiao = vi.spyOn(banco, 'consultar').mockImplementationOnce(async (sql, parametros) => {
        const linhas = await consultar(sql, parametros);
        await usuarios.alterar(id, mudanca); // depois de o resumo antigo ter sido lido
        return linhas as never;
      });
      expect(await usuarios.autenticar(ana.email, SENHA)).toBeUndefined();
      espiao.mockRestore();
      await usuarios.alterar(id, { senha: SENHA, ativo: true });
    }
  });
});

describe('primeiro administrador', () => {
  const credenciais = { email: 'Dono@Exemplo.com', senha: 'senha do dono' };

  it('nasce das variáveis quando não há nenhum usuário', async () => {
    await criarPrimeiroAdministrador(usuarios, credenciais);
    expect(await usuarios.autenticar(credenciais.email, credenciais.senha))
      .toMatchObject({ nome: 'Administrador', email: 'dono@exemplo.com', papel: 'administrador' });
  });

  it('havendo usuário, elas são ignoradas, mesmo ausentes ou inválidas', async () => {
    await usuarios.criar(ana);
    for (const outras of [credenciais, {}, { email: 'x', senha: 'y' }]) await criarPrimeiroAdministrador(usuarios, outras);
    expect((await usuarios.listar()).map(({ email }) => email)).toEqual(['ana@exemplo.com']);
  });

  it.each([
    [{}, 'API_USUARIO'],
    [{ senha: 'segredo-inventado' }, 'API_USUARIO'],
    [{ email: 'dono@exemplo.com' }, 'API_SENHA'],
    [{ email: 'segredo-inventado', senha: 'segredo-inventado' }, 'API_USUARIO'],
    [{ email: 'dono@exemplo.com', senha: 'inventado' }, 'API_SENHA'],
    [{ email: 'dono@exemplo.com', senha: 'inventado'.repeat(30) }, 'API_SENHA'],
  ])('%j: erro que cita a variável, sem mostrar o valor', async (campos, variavel) => {
    const erro = await criarPrimeiroAdministrador(usuarios, campos).catch((e: unknown) => e as Error);
    expect(erro).toBeInstanceOf(Error);
    expect(erro!.message).toContain(variavel);
    expect(erro!.message).not.toMatch(/inventado|dono@/);
    expect(await usuarios.listar()).toEqual([]);
  });
});
