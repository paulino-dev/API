import { randomBytes, randomUUID } from 'node:crypto';
import { mkdirSync, rmSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { abrirBanco, type Banco } from '../../src/banco/banco.js';
import { conferirDadosFicticios, ErroDeProjeto, Projetos, type DadosDoProjeto } from '../../src/projetos/projetos.js';
import { criarCifra } from '../../src/seguranca/cifra.js';
import type { Usuario } from '../../src/usuarios/usuarios.js';
import { criarEsquemaDeTeste, type EsquemaDeTeste } from '../apoio/banco-de-teste.js';
import { AJUSTE, DEMONSTRACAO, TELA_E_API } from '../apoio/receitas-de-exemplo.js';
import { CHAVES, criarRaizDeTeste, DADOS } from '../apoio/projeto-de-teste.js';

let raiz: string;
let esquema: EsquemaDeTeste | undefined;
let banco: Banco;
let projetos: Projetos;
beforeAll(async () => {
  raiz = criarRaizDeTeste();
  symlinkSync(join(raiz, 'fora.sql'), join(raiz, 'config/atalho-para-fora.sql'));
  symlinkSync(join(raiz, 'config/dados.sql'), join(raiz, 'config/atalho-para-dentro.sql'));
  symlinkSync(join(raiz, 'config/dados.sql'), join(raiz, 'receitas/atalho.json'));
  mkdirSync(join(raiz, 'config/pasta'));
  esquema = await criarEsquemaDeTeste();
  banco = await abrirBanco(esquema.url);
  projetos = new Projetos(banco, criarCifra(randomBytes(32)), raiz);
});
afterAll(async () => {
  await banco?.fechar();
  await esquema?.apagar();
  rmSync(raiz, { recursive: true, force: true });
});
beforeEach(() => banco.consultar('TRUNCATE projetos, usuarios CASCADE'));
afterEach(() => vi.restoreAllMocks());

const { dadosFicticios: _d, demonstracao: _m, ...SEM_OPCIONAIS } = DADOS;

/** O campo citado no erro, para a tela mostrá-lo ao lado. */
async function campoRecusado(tarefa: Promise<unknown>): Promise<string | undefined> {
  const erro = await tarefa.then(() => undefined, (e: unknown) => e);
  expect(erro).toBeInstanceOf(ErroDeProjeto);
  expect((erro as Error).message).not.toMatch(/segredo-inventado/);
  return (erro as ErroDeProjeto).campo;
}

async function criarUsuario(papel: Usuario['papel'] = 'cliente'): Promise<Usuario> {
  const [usuario] = await banco.consultar<Usuario>(
    `INSERT INTO usuarios (nome, email, resumo_da_senha, papel) VALUES ('U', $1, 'x', $2)
     RETURNING id, nome, email, papel, ativo`, [`${randomUUID()}@exemplo.com`, papel],
  );
  return usuario!;
}

describe('cadastro', () => {
  it('cria e devolve o projeto, com o teto em número e sem as chaves', async () => {
    const criado = await projetos.criar({ ...DADOS, ...CHAVES });
    expect(criado).toEqual({ ...DADOS, ativo: true });
    expect(await projetos.obter('loja')).toEqual(criado);
    expect(await projetos.obter('outro')).toBeUndefined();
    expect(await projetos.obter('\0')).toBeUndefined();
  });

  it('sem os opcionais, eles não aparecem', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    expect(await projetos.criar({ ...SEM_OPCIONAIS, ativo: false })).toEqual({ ...SEM_OPCIONAIS, ativo: false });
  });

  it('recusa um id que já existe, sem mudar o projeto', async () => {
    await projetos.criar(DADOS);
    expect(await campoRecusado(projetos.criar({ ...DADOS, nome: 'Outra' }))).toBe('id');
    expect((await projetos.obter('loja'))!.nome).toBe('Loja');
  });

  it('altera só o que foi informado', async () => {
    await projetos.criar(DADOS);
    expect(await projetos.alterar('loja', { nome: ' Loja nova ', tetoPorSalaUsd: 4 })).toEqual({
      ...DADOS, nome: 'Loja nova', tetoPorSalaUsd: 4, ativo: true,
    });
    expect(await projetos.alterar('loja', {})).toMatchObject({ nome: 'Loja nova' });
    expect(await projetos.alterar('loja', { id: 'loja', ativo: false })).toMatchObject({ ativo: false });
  });

  it('não muda o id, e recusa alterar o que não existe', async () => {
    await projetos.criar(DADOS);
    expect(await campoRecusado(projetos.alterar('loja', { id: 'outro' }))).toBe('id');
    expect(await campoRecusado(projetos.alterar('outro', { nome: 'X' }))).toBeUndefined();
  });

  it.each([null, ''])('retira os dados fictícios e a demonstração com %j', async (vazio) => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    await projetos.criar(DADOS);
    const alterado = await projetos.alterar('loja', { dadosFicticios: vazio, demonstracao: vazio });
    expect(alterado).toEqual({ ...SEM_OPCIONAIS, ativo: true });
  });

  it('pode ser desativado mesmo que a receita ou os arquivos dele tenham sumido', async () => {
    await projetos.criar(DADOS);
    await banco.consultar(`UPDATE projetos SET receita = 'receitas/sumiu.json', dados_ficticios = 'config/sumiu.sql'`);
    expect(await projetos.alterar('loja', { ativo: false })).toMatchObject({ ativo: false });
    expect(await campoRecusado(projetos.alterar('loja', { dadosFicticios: 'config/dados.sql' }))).toBe('receita');
  });
});

describe('validação', () => {
  it.each<[keyof DadosDoProjeto, unknown[]]>([
    ['id', [undefined, '', 'Loja', 'a'.repeat(21), 'com espaço', 'x\n', 4]],
    ['nome', [undefined, '', '  ', 'n'.repeat(101), 'a\0b', 4]],
    ['repositorio', [
      undefined, '', '--upload-pack=x', 'loja', '/tmp/loja', 'http://github.com/exemplo/loja', 'ext::sh -c x',
      'https://github.com/exemplo', 'https://github.com/exemplo/', 'https://github.com/exemplo/loja//', 'https://github.com/exemplo/..', 'https://segredo-inventado@github.com/exemplo/loja',
      'https://exemplo.com/exemplo/loja.git', 'https://github.com/exemplo/loja.git?x=1', 'https://github.com/exemplo/loja\nx',
    ]],
    ['branch', [
      undefined, '', '-b', '--mirror', 'a b', 'a..b', 'a:b', 'a~1', 'a^', 'a?', 'a*', 'a[', 'a\\b', 'a@{1}', '@', '/a', 'a/',
      'a//b', 'b'.repeat(201), '.a', 'a/.b', 'a.', 'a.lock', 'a.lock/b', 'a\0b', 4,
    ]],
    ['receita', [
      '', 'receitas/nao-existe.json', 'receitas/../config/demonstracao.json', '../receitas/loja.json',
      'config/demonstracao.json', 'receitas/incompleta.json', 'receitas/atalho.json', 'receitas/loja', 4,
    ]],
    ['modelo', [undefined, '', 'claude-x', 'constructor', 4]],
    ['tetoPorSalaUsd', [undefined, 0, -1, NaN, Infinity, 1000.01, 1e308, '10', null]],
    ['tetoDoPreparoUsd', [0, -1, NaN, 1000.01, '10']],
    ['dadosFicticios', [
      'config/nao-existe.sql', 'config/../fora.sql', 'fora.sql', '../fora.sql', '/etc/hostname', 'config/atalho-para-fora.sql',
      'config/pasta', 'config', 'config/dados.sql\0', 4,
    ]],
    ['demonstracao', ['config/nao-existe.json', 'config/../fora.sql', 'config/invalida.json', 'config/dados.sql', false]],
    ['ativo', ['sim', null]],
    ['github', ['segredo-inventado com espaço', 'segredo-inventado\nx', 'segredo-inventado-ção', 4]],
    ['anthropic', ['segredo-inventado com espaço', 4]],
  ])('recusa %s inválido, citando o campo, ao criar e ao alterar', async (campo, valores) => {
    for (const valor of valores) {
      const criar = projetos.criar({ ...DADOS, id: 'novo', [campo]: valor });
      expect(await campoRecusado(criar), `criar com ${JSON.stringify(valor)}`).toBe(campo);
    }
    expect(await projetos.listar()).toEqual([]);
    await projetos.criar(DADOS);
    for (const valor of valores) {
      if (valor === undefined) continue; // ao alterar, é o campo omitido
      const alterar = projetos.alterar('loja', { [campo]: valor });
      expect(await campoRecusado(alterar), `alterar com ${JSON.stringify(valor)}`).toBe(campo);
    }
    expect(await projetos.obter('loja')).toEqual({ ...DADOS, ativo: true });
  });

  it('aceita as formas comuns de repositório, branch e caminho', async () => {
    await projetos.criar(DADOS);
    for (const mudanca of [
      { repositorio: 'https://github.com/exemplo-2/Loja.Nova_x' }, { branch: 'feat/tela-de-ação#12' }, { branch: 'v1.2' }, { branch: 'b'.repeat(200) },
      { dadosFicticios: 'config/atalho-para-dentro.sql' }, { modelo: 'claude-haiku-5-5' },
    ]) {
      expect(await projetos.alterar('loja', mudanca)).toMatchObject(mudanca);
    }
    // Copiado da barra de endereços do navegador.
    expect(await projetos.alterar('loja', { repositorio: ' https://github.com/exemplo/loja/ ' }))
      .toMatchObject({ repositorio: 'https://github.com/exemplo/loja' });
    expect((await projetos.alterar('loja', { dadosFicticios: './config/dados.sql' })).dadosFicticios).toBe('config/dados.sql');
  });

  it('recusa dados fictícios com uma receita que não os aplica, venha a mudança de que lado vier', async () => {
    expect(await campoRecusado(projetos.criar({ ...DADOS, receita: 'receitas/sem-dados.json' }))).toBe('dadosFicticios');
    await projetos.criar(DADOS);
    expect(await campoRecusado(projetos.alterar('loja', { receita: 'receitas/sem-dados.json' }))).toBe('dadosFicticios');
    await projetos.alterar('loja', { receita: 'receitas/sem-dados.json', dadosFicticios: null });
    expect(await campoRecusado(projetos.alterar('loja', { dadosFicticios: 'config/dados.sql' }))).toBe('dadosFicticios');
  });

  it('a troca da receita e a dos dados fictícios, ao mesmo tempo, nunca ficam as duas', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    await projetos.criar({ ...DADOS, dadosFicticios: null });
    for (let i = 0; i < 40; i++) {
      await projetos.alterar('loja', { receita: DADOS.receita, dadosFicticios: null });
      const trocas = [{ receita: 'receitas/sem-dados.json' }, { dadosFicticios: DADOS.dadosFicticios }];
      if (i % 2) trocas.reverse();
      const resultados = await Promise.allSettled(trocas.map((troca) => projetos.alterar('loja', troca)));
      expect(resultados.map(({ status }) => status).sort(), `rodada ${i}`).toEqual(['fulfilled', 'rejected']);
      const { receita, dadosFicticios } = (await projetos.obter('loja'))!;
      expect(receita === 'receitas/sem-dados.json' && dadosFicticios !== undefined, `rodada ${i}`).toBe(false);
    }
  });

  it('script sem aplicarDados na receita é recusado; o contrário só avisa, e a etapa fica de fora', () => {
    const aviso = vi.spyOn(console, 'warn').mockImplementation(() => {});
    expect(() => conferirDadosFicticios({ dadosFicticios: 'x.sql', receita: 'r.json' }, {})).toThrow(/aplicarDados.*r\.json/);
    conferirDadosFicticios({ receita: 'r.json' }, {});
    conferirDadosFicticios({ dadosFicticios: 'x.sql', receita: 'r.json' }, { aplicarDados: 'a' });
    expect(aviso).not.toHaveBeenCalled();
    conferirDadosFicticios({ receita: 'r.json' }, { aplicarDados: 'a' });
    expect(aviso).toHaveBeenCalledOnce();
    expect(aviso.mock.calls[0]![0]).toContain('"dadosFicticios"');
  });
});

describe('chaves', () => {
  it('ficam cifradas na tabela e só `chaves` as devolve', async () => {
    await projetos.criar({ ...DADOS, ...CHAVES });
    expect(await projetos.chaves('loja')).toEqual(CHAVES);
    const naTabela = JSON.stringify(await banco.consultar('SELECT * FROM projetos'));
    const naLista = await projetos.listar();
    for (const chave of Object.values(CHAVES)) {
      expect(naTabela).not.toContain(chave);
      expect(JSON.stringify(naLista)).not.toContain(chave);
    }
    expect(naLista).toEqual([{ ...DADOS, ativo: true, chaves: { github: '…ab12', anthropic: '…cd34' }, segredosDeTeste: [] }]);
  });

  it.each([undefined, '', '  '])('omitida, com %j, continua a mesma', async (github) => {
    await projetos.criar({ ...DADOS, ...CHAVES });
    await projetos.alterar('loja', { github, anthropic: ' sk-ant-outra-chave-falsa-ef56\n' });
    expect(await projetos.chaves('loja')).toEqual({ github: CHAVES.github, anthropic: 'sk-ant-outra-chave-falsa-ef56' });
  });

  it('a curta demais não mostra o final', async () => {
    await projetos.criar({ ...DADOS, github: 'abcdefgh' });
    expect((await projetos.listar())[0]!.chaves).toEqual({ github: '…' });
  });

  it('se faltar alguma, o erro diz qual, sem mostrar a outra', async () => {
    await projetos.criar({ ...DADOS, github: CHAVES.github, anthropic: '' });
    const erro: Error = await projetos.chaves('loja').then(() => expect.unreachable(), (e) => e);
    expect(erro.message).toMatch(/"loja".*Anthropic/);
    expect(erro.message).not.toMatch(/GitHub/);
    expect(erro.message).not.toContain(CHAVES.github);
    await expect(projetos.chaves('outro')).rejects.toThrow('não encontrado');
  });

  it('não são entregues para um repositório que já não é o do projeto', async () => {
    await projetos.criar({ ...DADOS, ...CHAVES });
    await projetos.alterar('loja', { repositorio: 'https://github.com/outro/loja', github: 'ghp_outra-chave-falsa-ef56' });
    const erro: Error = await projetos.chaves('loja', DADOS.repositorio).then(() => expect.unreachable(), (e) => e);
    expect(erro.message).toBe('O repositório do projeto "loja" mudou enquanto o código era obtido. Tente de novo.');
    expect(await projetos.chaves('loja', 'https://github.com/outro/loja')).toEqual({ ...CHAVES, github: 'ghp_outra-chave-falsa-ef56' });
  });

  it('o mesmo repositório, escrito com outras maiúsculas ou sem o `.git`, não exige a chave de novo', async () => {
    await projetos.criar({ ...DADOS, ...CHAVES });
    for (const repositorio of ['https://github.com/Exemplo/LOJA.git', 'https://github.com/exemplo/loja', 'https://github.com/exemplo/Loja.GIT']) {
      expect(await projetos.alterar('loja', { repositorio })).toMatchObject({ repositorio });
      expect(await projetos.chaves('loja', DADOS.repositorio)).toEqual(CHAVES);
    }
  });

  it.each(['exemplo/loja2', 'exemplo/loj', 'exemplo/loja-git', 'exemplo/loja.git.git', 'exemplo2/loja.git', 'exemplo/loja.github', 'loja/exemplo'])(
    'um repositório de fato diferente exige a chave: %s', async (outro) => {
      await projetos.criar({ ...DADOS, ...CHAVES });
      const repositorio = `https://github.com/${outro}`;
      expect(await campoRecusado(projetos.alterar('loja', { repositorio }))).toBe('github');
      await expect(projetos.chaves('loja', repositorio)).rejects.toThrow('mudou enquanto o código era obtido');
      expect((await projetos.obter('loja'))!.repositorio).toBe(DADOS.repositorio);
    },
  );

  it('com a chave mestra trocada, a lista ainda abre, para poderem ser cadastradas de novo', async () => {
    await projetos.criar({ ...DADOS, ...CHAVES });
    const outra = new Projetos(banco, criarCifra(randomBytes(32)), raiz);
    expect((await outra.listar())[0]!.chaves).toEqual({ github: '…', anthropic: '…' });
    await expect(outra.chaves('loja')).rejects.toThrow('chave mestra');
    await outra.alterar('loja', CHAVES);
    expect(await outra.chaves('loja')).toEqual(CHAVES);
  });
});

describe('clientes do projeto', () => {
  beforeEach(async () => {
    await projetos.criar(DADOS);
    await projetos.criar({ ...DADOS, id: 'agenda', nome: 'agenda' });
    await projetos.criar({ ...DADOS, id: 'antigo', nome: 'Antigo', ativo: false });
  });
  const idsDe = async (usuario: Usuario) => (await projetos.doUsuario(usuario)).map(({ id }) => id);

  it('o cliente vê só os dele, e o administrador, todos; nenhum inativo', async () => {
    const [ana, bia, administrador] = [await criarUsuario(), await criarUsuario(), await criarUsuario('administrador')];
    await projetos.vincular('loja', ana.id);
    await projetos.vincular('antigo', ana.id);
    expect(await projetos.doUsuario(ana)).toEqual([{ ...DADOS, ativo: true }]);
    expect(await idsDe(bia)).toEqual([]);
    expect(await idsDe(administrador)).toEqual(['agenda', 'loja']);
    await projetos.alterar('loja', { ativo: false });
    expect(await idsDe(ana)).toEqual([]);
  });

  it('vincular e desvincular podem ser repetidos', async () => {
    const ana = await criarUsuario();
    await projetos.desvincular('loja', ana.id);
    await projetos.vincular('loja', ana.id);
    await projetos.vincular('loja', ana.id);
    expect(await idsDe(ana)).toEqual(['loja']);
    await projetos.desvincular('loja', ana.id);
    await projetos.desvincular('loja', ana.id);
    await projetos.desvincular('loja', 'nao-e-um-uuid');
    expect(await idsDe(ana)).toEqual([]);
  });

  it('vincular recusa projeto ou usuário inexistente', async () => {
    const ana = await criarUsuario();
    await expect(projetos.vincular('outro', ana.id)).rejects.toThrow('Projeto não encontrado');
    for (const id of [randomUUID(), 'nao-e-um-uuid']) {
      await expect(projetos.vincular('loja', id)).rejects.toThrow('Usuário não encontrado');
    }
  });
});

describe('o acesso ao GitHub', () => {
  const REPOSITORIO_NOVO = 'https://github.com/exemplo/outra.git';
  const permissao = async () => (await projetos.listar())[0]!.permissaoDoGithub;

  it('o projeto e a chave dele, lidos de uma vez; sem a chave, diz o que falta', async () => {
    await projetos.criar({ ...DADOS, github: CHAVES.github });
    expect(await projetos.acessoAoGithub('loja')).toEqual({ projeto: { ...DADOS, ativo: true }, chave: CHAVES.github, segredos: [] });
    await projetos.criar({ ...DADOS, id: 'sem' });
    await expect(projetos.acessoAoGithub('sem')).rejects.toThrow('Falta cadastrar no projeto "sem": a chave do GitHub.');
    await expect(projetos.acessoAoGithub('nada')).rejects.toBeInstanceOf(ErroDeProjeto);
  });

  it('a permissão conferida fica guardada, e uma conferência que não deu certo não apaga o que se sabia', async () => {
    await projetos.criar({ ...DADOS, ...CHAVES });
    expect(await permissao()).toBeUndefined();
    const perguntar = vi.fn(async () => 'desconhecida' as const);
    expect(await projetos.conferirPermissao('loja', perguntar)).toEqual({ agora: 'desconhecida' });
    expect(perguntar).toHaveBeenCalledWith(DADOS.repositorio, CHAVES.github);
    expect(await projetos.conferirPermissao('loja', async () => 'so-le')).toEqual({ antes: 'desconhecida', agora: 'so-le' });
    expect(await projetos.conferirPermissao('loja', perguntar)).toEqual({ antes: 'so-le', agora: 'so-le' });
    expect(await permissao()).toBe('so-le');
  });

  it('chave ou repositório novos: a permissão volta a ser desconhecida, e a resposta sobre a anterior não vale', async () => {
    await projetos.criar({ ...DADOS, ...CHAVES });
    await projetos.conferirPermissao('loja', async () => 'grava');
    await projetos.alterar('loja', { nome: 'Outro nome' });
    expect(await permissao()).toBe('grava');
    for (const mudanca of [{ github: 'ghp_nova' }, { repositorio: REPOSITORIO_NOVO, github: 'ghp_outra' }]) {
      const conferencia = await projetos.conferirPermissao('loja', async () => {
        await projetos.alterar('loja', mudanca); // trocada enquanto o GitHub respondia
        return 'grava';
      });
      expect(conferencia.agora).toBeUndefined();
      expect(await permissao()).toBeUndefined();
      await projetos.conferirPermissao('loja', async () => 'grava');
    }
  });

  it('sem chave, ou sem projeto, não pergunta nada', async () => {
    await projetos.criar(DADOS);
    for (const id of ['loja', 'nada']) {
      expect(await projetos.conferirPermissao(id, () => expect.unreachable())).toEqual({});
      await projetos.conferirIssues(id, () => expect.unreachable());
    }
  });

  it('o que se sabe das issues: a conferência que não deu certo não apaga, e outra chave recomeça', async () => {
    const sabido = async () => {
      const [{ permissaoDeIssues, repositorioPublico }] = await projetos.listar() as [Awaited<ReturnType<Projetos['listar']>>[number]];
      return [permissaoDeIssues, repositorioPublico];
    };
    await projetos.criar({ ...DADOS, ...CHAVES });
    expect(await sabido()).toEqual([undefined, undefined]);
    const perguntar = vi.fn(async () => ({ permissao: 'desconhecida' as const }));
    await projetos.conferirIssues('loja', perguntar);
    expect(perguntar).toHaveBeenCalledWith(DADOS.repositorio, CHAVES.github);
    expect(await sabido()).toEqual(['desconhecida', undefined]);
    await projetos.conferirIssues('loja', async () => ({ permissao: 'cria', publico: true }));
    await projetos.conferirIssues('loja', perguntar);
    expect(await sabido()).toEqual(['cria', true]);
    await projetos.conferirIssues('loja', async () => {
      await projetos.alterar('loja', { github: 'ghp_nova' }); // trocada enquanto o GitHub respondia
      return { permissao: 'nao-cria', publico: false };
    });
    expect(await sabido()).toEqual([undefined, undefined]);
  });
});

describe('tecnologias', () => {
  it('as da receita ficam guardadas no projeto; sem elas, valem as que já estavam', async () => {
    await projetos.criar({ ...DADOS, ...CHAVES });
    expect(await projetos.tecnologias('loja')).toEqual([]);
    expect(await projetos.tecnologias('loja', [{ nome: 'Node', versao: '24' }])).toEqual([{ nome: 'Node', versao: '24' }]);
    expect(await projetos.tecnologias('loja')).toEqual([{ nome: 'Node', versao: '24' }]);
    expect(await projetos.tecnologias('loja', [{ nome: 'Ruby' }])).toEqual([{ nome: 'Ruby' }]);
    expect(await projetos.tecnologias('outro', [{ nome: 'Ruby' }])).toEqual([]);
  });
});

describe('comSegredos', () => {
  it('devolve as chaves que existem, e a que não pode ser lida não impede', async () => {
    await projetos.criar({ ...DADOS, github: CHAVES.github });
    expect(await projetos.comSegredos('loja')).toMatchObject({ projeto: { id: 'loja' }, segredos: [CHAVES.github] });
    const comOutraChaveMestra = new Projetos(banco, criarCifra(randomBytes(32)), raiz);
    const avisar = vi.spyOn(console, 'warn').mockImplementation(() => {});
    expect((await comOutraChaveMestra.comSegredos('loja')).segredos).toEqual([]);
    expect(avisar).toHaveBeenCalledExactlyOnceWith(expect.stringMatching(/GitHub do projeto "loja"/));
    expect(JSON.stringify(avisar.mock.calls)).not.toContain(CHAVES.github);
    await expect(projetos.comSegredos('nenhum')).rejects.toThrow(ErroDeProjeto);
  });
});

describe('a receita que um preparo escreveu', () => {
  const comDemonstracao = { ...TELA_E_API, demonstracao: DEMONSTRACAO };
  const { dadosFicticios: _semDados, ...SEM_DADOS } = DADOS;
  const guardado = async () => (await banco.consultar<Record<string, unknown>>('SELECT * FROM projetos'))[0]!;

  it('sem ela, vale a do arquivo; com ela, ela vale mais', async () => {
    await projetos.criar({ ...SEM_DADOS, receita: 'receitas/sem-dados.json' });
    expect(await projetos.receita('loja')).toMatchObject({ porta: 5000, comando: 'subir' });
    await projetos.guardarReceita('loja', { ...comDemonstracao, estranho: 1 });
    expect(await projetos.receita('loja')).toEqual(comDemonstracao);
    await projetos.guardarReceita('loja', TELA_E_API); // sem usuários, os de antes saem
    expect(await projetos.receita('loja')).toEqual(TELA_E_API);
    await expect(projetos.receita('nenhum')).rejects.toThrow('Projeto não encontrado');
    await expect(projetos.guardarReceita('nenhum', TELA_E_API)).rejects.toThrow('Projeto não encontrado');
  });

  it('as senhas da demonstração ficam cifradas, à parte, e não aparecem para o administrador', async () => {
    await projetos.criar(SEM_DADOS);
    await projetos.guardarReceita('loja', { ...comDemonstracao, aplicarDados: 'x' });
    const linha = await guardado();
    expect(linha.receita_aprendida).toEqual({ ...TELA_E_API, aplicarDados: 'x' });
    expect(linha.demonstracao_aprendida).toEqual(expect.any(String));
    for (const visto of [linha, await projetos.listar(), await projetos.obter('loja')]) expect(JSON.stringify(visto)).not.toMatch(/senha-de-mentira|gerente@/);
    expect(JSON.stringify(await projetos.listar())).not.toMatch(/aprendida/);
  });

  it('diz de cada projeto de onde vem a receita em uso, e se ela muda o código', async () => {
    await projetos.criar({ ...DADOS, id: 'arquivo' });
    await projetos.criar({ ...SEM_DADOS, id: 'aprendida', receita: 'receitas/sem-dados.json' });
    await projetos.guardarReceita('aprendida', { ...TELA_E_API, ajuste: AJUSTE });
    await projetos.criar({ ...SEM_DADOS, id: 'nenhuma', receita: undefined });
    await projetos.criar({ ...DADOS, id: 'sumiu' });
    await banco.consultar(`UPDATE projetos SET receita = 'receitas/sumiu.json' WHERE id = 'sumiu'`); // não impede de mostrar os outros
    expect([...await projetos.receitasEmUso()].sort()).toEqual([
      ['aprendida', { origem: 'preparo', comAjuste: true }], ['arquivo', { origem: 'arquivo', comAjuste: false }], ['sumiu', { origem: 'arquivo', comAjuste: false }],
    ]);
  });

  it('o arquivo da receita só é lido de novo quando muda', async () => {
    const arquivo = join(raiz, 'receitas/muda.json');
    const gravar = (receita: object, segundos: number) => {
      writeFileSync(arquivo, JSON.stringify(receita));
      utimesSync(arquivo, segundos, segundos);
    };
    gravar(TELA_E_API, 1000);
    await projetos.criar({ ...SEM_DADOS, receita: 'receitas/muda.json' });
    const comAjuste = async () => (await projetos.receitasEmUso()).get('loja')!.comAjuste;
    expect(await comAjuste()).toBe(false);
    const ler = vi.spyOn(projetos as unknown as { lerReceita: () => unknown }, 'lerReceita');
    expect([await comAjuste(), ler.mock.calls.length]).toEqual([false, 0]);
    gravar({ ...TELA_E_API, ajuste: AJUSTE }, 2000);
    expect([await comAjuste(), await comAjuste(), ler.mock.calls.length]).toEqual([true, true, 1]);
    rmSync(arquivo);
    expect(await comAjuste()).toBe(false);
  });

  it('se elas não puderem ser lidas, a receita vale sem elas', async () => {
    const aviso = vi.spyOn(console, 'warn').mockImplementation(() => {});
    await projetos.criar(SEM_DADOS);
    await projetos.guardarReceita('loja', { ...comDemonstracao, aplicarDados: 'x' });
    const outra = new Projetos(banco, criarCifra(randomBytes(32)), raiz);
    expect(await outra.receita('loja')).toEqual({ ...TELA_E_API, aplicarDados: 'x' });
    expect(aviso).toHaveBeenCalledWith(expect.stringContaining('demonstração'));
  });

  it('a inválida é recusada, e a que valia continua', async () => {
    await projetos.criar({ ...SEM_DADOS, receita: 'receitas/sem-dados.json' });
    await projetos.guardarReceita('loja', TELA_E_API);
    for (const ruim of [null, {}, { ...TELA_E_API, porta: 5190 }, { ...TELA_E_API, instrucoes: 1, agente: {} }]) {
      expect(await campoRecusado(projetos.guardarReceita('loja', ruim))).toBe('receita');
    }
    expect(await projetos.receita('loja')).toEqual(TELA_E_API);
  });

  it('nem a chave nem um segredo de teste do projeto podem ficar nela, em nenhuma parte', async () => {
    await projetos.criar({ ...SEM_DADOS, ...CHAVES, receita: 'receitas/sem-dados.json', segredosDeTeste: { SENHA: 'segredo-inventado "x"' } });
    for (const valor of [CHAVES.github, CHAVES.anthropic, 'segredo-inventado "x"']) {
      const usuarios = [{ ...DEMONSTRACAO.usuarios[0], senha: valor }];
      for (const receita of [
        { ...TELA_E_API, comando: `SENHA='${valor}' subir` }, { ...TELA_E_API, variaveis: { A: valor } }, { ...TELA_E_API, demonstracao: { ...DEMONSTRACAO, usuarios } },
      ]) {
        const erro = await projetos.guardarReceita('loja', receita).then(() => expect.unreachable(), (motivo: Error) => motivo);
        expect(erro.message).toMatch(/chave ou um segredo de teste/);
        expect(erro.message).not.toContain(valor);
      }
    }
    expect((await guardado()).receita_aprendida).toBeNull();
  });

  it('a versão da imagem é guardada junto com a receita dela, ou nenhuma das duas', async () => {
    await projetos.criar({ ...SEM_DADOS, receita: 'receitas/sem-dados.json' });
    expect(await projetos.imagemEmUso('loja')).toBeNull();
    expect(await projetos.imagemEmUso('nenhum')).toBeUndefined();
    await projetos.guardarReceita('loja', TELA_E_API, 'v1');
    expect(await projetos.imagemEmUso('loja')).toBe('v1');
    expect(await campoRecusado(projetos.guardarReceita('loja', { ...TELA_E_API, porta: 5190 }, 'v2'))).toBe('receita');
    expect(await projetos.imagemEmUso('loja')).toBe('v1');
    await projetos.guardarReceita('loja', comDemonstracao); // sem imagem nova, vale a que já havia
    expect(await projetos.imagemEmUso('loja')).toBe('v1');
  });

  it('só a imagem muda se a receita com que foi construída ainda vale', async () => {
    await projetos.criar({ ...SEM_DADOS, receita: 'receitas/sem-dados.json' });
    const doArquivo = await projetos.receita('loja');
    await projetos.guardarImagem('loja', doArquivo, 'v1');
    expect(await projetos.imagemEmUso('loja')).toBe('v1');
    expect((await guardado()).receita_aprendida).toBeNull(); // a do arquivo não vira aprendida
    await projetos.guardarReceita('loja', comDemonstracao, 'v2');
    await expect(projetos.guardarImagem('loja', doArquivo, 'v3')).rejects.toThrow('mudou enquanto a imagem era construída');
    expect(await projetos.imagemEmUso('loja')).toBe('v2');
    await projetos.guardarImagem('loja', await projetos.receita('loja'), 'v4');
    expect(await projetos.imagemEmUso('loja')).toBe('v4');
    await expect(projetos.guardarImagem('nenhum', doArquivo, 'v1')).rejects.toThrow('Projeto não encontrado');
  });

  it('o projeto pode nascer sem receita: só depois de preparado ele tem uma', async () => {
    const { receita: _, ...semReceita } = DADOS;
    const criado = await projetos.criar(semReceita);
    expect(criado).not.toHaveProperty('receita');
    await expect(projetos.receita('loja')).rejects.toThrow(/não foi preparado/);
    await projetos.alterar('loja', { nome: 'Outra', dadosFicticios: DADOS.dadosFicticios });
    await projetos.guardarReceita('loja', { ...TELA_E_API, aplicarDados: 'x' }, 'v1');
    expect(await projetos.receita('loja')).toEqual({ ...TELA_E_API, aplicarDados: 'x' });
  });

  it('o teto do preparo é do projeto, e pode voltar ao padrão', async () => {
    expect(await projetos.criar({ ...DADOS, tetoDoPreparoUsd: 25.5 })).toMatchObject({ tetoDoPreparoUsd: 25.5 });
    expect(await projetos.alterar('loja', { tetoDoPreparoUsd: null })).not.toHaveProperty('tetoDoPreparoUsd');
  });

  it('a senha dos usuários que o administrador cadastrou em arquivo também não pode estar num comando', async () => {
    await projetos.criar(DADOS);
    const erro = await projetos.conferirReceita('loja', { ...TELA_E_API, aplicarDados: 'x', servicos: ['criar fulano senha-inventada'] }).catch((e: unknown) => e) as Error;
    expect(erro.message).toMatch(/usuário de demonstração 1/);
    expect(erro.message).not.toContain('senha-inventada');
  });

  it('a receita pode ser conferida antes, sem ser guardada', async () => {
    await projetos.criar({ ...SEM_DADOS, ...CHAVES, receita: 'receitas/sem-dados.json' });
    await projetos.conferirReceita('loja', comDemonstracao);
    expect((await guardado()).receita_aprendida).toBeNull();
    expect(await campoRecusado(projetos.conferirReceita('loja', { ...TELA_E_API, porta: 5190 }))).toBe('receita');
    expect(await campoRecusado(projetos.conferirReceita('loja', { ...TELA_E_API, variaveis: { A: CHAVES.github } }))).toBe('receita');
  });

  it('uma senha da demonstração não pode aparecer no resto dela: a mensagem diz onde está e o que usar', async () => {
    await projetos.criar({ ...SEM_DADOS, receita: 'receitas/sem-dados.json' });
    const usuarios = [{ perfil: 'A', usuario: 'a', senha: 'admin' }, { perfil: 'B', usuario: 'b', senha: 'Demo#"123' }];
    const base = { ...TELA_E_API, demonstracao: { ...DEMONSTRACAO, usuarios } };
    for (const [campo, resto] of [
      ['servicos', { servicos: ['criar', `criar --senha 'Demo#"123'`] }], ['aquecimento', { aquecimento: ['a\nDemo#"123'] }],
      ['variaveis', { variaveis: { X: encodeURIComponent('Demo#"123') } }], ['agente', { agente: { instrucoes: 'Entre com Demo#"123.' } }],
      ['apoio', { apoio: [{ nome: 'api', comando: 'x Demo#"123', porta: 4000 }] }],
    ] as const) {
      const erro = await projetos.guardarReceita('loja', { ...base, ...resto }).then(() => expect.unreachable(), (motivo: Error) => motivo);
      expect(erro).toMatchObject({ campo: 'receita', message: expect.stringContaining(`"${campo}"`) });
      expect(erro.message).toContain('$DEMONSTRACAO_SENHA_2');
      expect(erro.message).not.toContain('Demo#');
      expect(erro.message).toContain('diferente do nome do usuário e não pode ter só números');
    }
    // "admin" é uma palavra comum: recusá-la impediria receitas boas.
    await projetos.guardarReceita('loja', { ...base, servicos: ['criar --usuario admin --senha "$DEMONSTRACAO_SENHA_2"', 'x Demo#"1234'] });
  });

  it('os dados fictícios são conferidos com a que vale', async () => {
    await projetos.criar(DADOS); // a do arquivo sabe aplicá-los
    expect(await campoRecusado(projetos.guardarReceita('loja', TELA_E_API))).toBe('dadosFicticios');
    await projetos.alterar('loja', { dadosFicticios: null });
    await projetos.guardarReceita('loja', TELA_E_API);
    expect(await campoRecusado(projetos.alterar('loja', { dadosFicticios: DADOS.dadosFicticios }))).toBe('dadosFicticios');
  });
});
