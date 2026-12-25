import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { carregarConfiguracao, conferirDadosFicticios } from '../src/config.js';

const ambienteMinimo = {
  GITHUB_TOKEN: 't',
  ANTHROPIC_API_KEY: 'chave',
  API_BANCO: 'postgres://banco',
};

const projeto = {
  id: 'atividades',
  nome: 'Atividades Jurídicas',
  repositorio: 'https://github.com/paulino-dev/SIstemaControleAtividadesJuridicas.git',
  branch: 'main',
  receita: 'receitas/atividades-juridicas.json',
};

const pastas: string[] = [];

function arquivo(conteudo: unknown): string {
  const pasta = mkdtempSync(join(tmpdir(), 'api-config-'));
  pastas.push(pasta);
  const caminho = join(pasta, 'projeto.json');
  writeFileSync(caminho, typeof conteudo === 'string' ? conteudo : JSON.stringify(conteudo));
  return caminho;
}

afterEach(() => {
  for (const pasta of pastas.splice(0)) rmSync(pasta, { recursive: true, force: true });
});

describe('carregarConfiguracao', () => {
  it('lê as variáveis e o arquivo do projeto', () => {
    const c = carregarConfiguracao(
      { ...ambienteMinimo, API_PORTA: '9090', API_DADOS: '/var/api', API_USUARIO: 'dono@exemplo.com', API_SENHA: 'segredo' },
      arquivo(projeto),
    );
    expect(c).toEqual({
      porta: 9090,
      primeiroAdministrador: { email: 'dono@exemplo.com', senha: 'segredo' },
      tokenDoGitHub: 't',
      pastaDeDados: '/var/api',
      chaveDaAnthropic: 'chave',
      banco: 'postgres://banco',
      projeto: { ...projeto, modelo: 'claude-opus-5-6', tetoPorSalaUsd: 10 },
    });
  });

  it('usa a porta 8080 e a pasta ./dados quando não informadas', () => {
    const c = carregarConfiguracao(ambienteMinimo, arquivo(projeto));
    expect(c.porta).toBe(8080);
    expect(c.pastaDeDados).toBe('./dados');
  });

  it('API_USUARIO e API_SENHA podem faltar: só o banco diz se ainda são necessárias', () => {
    expect(carregarConfiguracao(ambienteMinimo, arquivo(projeto)).primeiroAdministrador).toEqual({});
  });

  it.each(['GITHUB_TOKEN', 'ANTHROPIC_API_KEY', 'API_BANCO'])(
    'recusa a falta de %s, citando a variável na mensagem',
    (variavel) => {
      const caminho = arquivo(projeto);
      expect(() => carregarConfiguracao({ ...ambienteMinimo, [variavel]: undefined }, caminho)).toThrow(variavel);
      expect(() => carregarConfiguracao({ ...ambienteMinimo, [variavel]: '' }, caminho)).toThrow(variavel);
    },
  );

  it.each(['abc', '80.5', '0', '65536', '-1', ' '])('recusa a porta inválida "%s", citando API_PORTA', (porta) => {
    expect(() => carregarConfiguracao({ ...ambienteMinimo, API_PORTA: porta }, arquivo(projeto))).toThrow('API_PORTA');
  });

  it.each(['Atividades', 'com_sublinhado', 'a'.repeat(21), '', 'com espaço'])(
    'recusa o id de projeto "%s"',
    (id) => {
      expect(() => carregarConfiguracao(ambienteMinimo, arquivo({ ...projeto, id }))).toThrow('"id"');
    },
  );

  it('recusa arquivo de projeto inexistente, citando o caminho', () => {
    const caminho = join(tmpdir(), 'nao-existe', 'projeto.json');
    expect(() => carregarConfiguracao(ambienteMinimo, caminho)).toThrow(caminho);
  });

  it('recusa JSON inválido, citando o caminho', () => {
    const caminho = arquivo('{ "id": ');
    expect(() => carregarConfiguracao(ambienteMinimo, caminho)).toThrow(`não é um JSON válido: ${caminho}`);
  });

  it.each(['null', '[]', '"texto"'])('recusa o conteúdo %s, que não é um objeto', (conteudo) => {
    const caminho = arquivo(conteudo);
    expect(() => carregarConfiguracao(ambienteMinimo, caminho)).toThrow(`objeto JSON: ${caminho}`);
  });

  it.each(['id', 'nome', 'repositorio', 'branch', 'receita'] as const)(
    'recusa a falta do campo %s, citando o campo',
    (campo) => {
      const caminho = arquivo({ ...projeto, [campo]: undefined });
      expect(() => carregarConfiguracao(ambienteMinimo, caminho)).toThrow(`"${campo}"`);
    },
  );

  it('aceita outro modelo e outro teto', () => {
    const c = carregarConfiguracao(ambienteMinimo, arquivo({ ...projeto, modelo: 'claude-x', tetoPorSalaUsd: 2.5 }));
    expect(c.projeto).toMatchObject({ modelo: 'claude-x', tetoPorSalaUsd: 2.5 });
  });

  it.each([
    ['tetoPorSalaUsd', 0],
    ['tetoPorSalaUsd', -1],
    ['tetoPorSalaUsd', '10'],
    ['modelo', ''],
    ['modelo', 4],
  ])('recusa %s com o valor %j, citando o campo', (campo, valor) => {
    const caminho = arquivo({ ...projeto, [campo]: valor });
    expect(() => carregarConfiguracao(ambienteMinimo, caminho)).toThrow(`"${campo}"`);
  });
});

describe('dados fictícios e usuários de demonstração', () => {
  const demonstracao = {
    entrar: { caminho: '/entrar', campoUsuario: '#u', campoSenha: '#s', botao: 'button' },
    usuarios: [{ perfil: 'Perfil Inventado', usuario: 'fulano', senha: 'senha-inventada' }],
  };
  const carregar = (extra: object) => carregarConfiguracao(ambienteMinimo, arquivo({ ...projeto, ...extra }));

  it('lê os dois caminhos e o conteúdo da demonstração', () => {
    const dadosFicticios = arquivo('select 1;');
    const caminho = arquivo(demonstracao);
    const c = carregar({ dadosFicticios, demonstracao: caminho });
    expect(c.projeto).toMatchObject({ dadosFicticios, demonstracao: caminho });
    expect(c.demonstracao).toEqual(demonstracao);
  });

  it.each(['dadosFicticios', 'demonstracao'])('recusa %s apontando para um arquivo que não existe', (campo) => {
    const caminho = join(tmpdir(), 'nao-existe', 'x');
    expect(() => carregar({ [campo]: caminho })).toThrow(caminho);
  });

  it.each(['dadosFicticios', 'demonstracao'])('recusa %s vazio, citando o campo', (campo) => {
    expect(() => carregar({ [campo]: '' })).toThrow(`"${campo}"`);
  });

  const { entrar, usuarios } = demonstracao;
  it.each([
    ['entrar', { usuarios }],
    ['entrar.caminho', { entrar: { ...entrar, caminho: 'segredo-inventado' }, usuarios }],
    ['entrar.caminho', { entrar: { ...entrar, caminho: '//segredo-inventado' }, usuarios }],
    ['entrar.caminho', { entrar: { ...entrar, caminho: '/\\segredo-inventado' }, usuarios }],
    ['entrar.botao', { entrar: { ...entrar, botao: '' }, usuarios }],
    ['usuarios', { entrar, usuarios: [] }],
    ['usuarios', { entrar }],
    ['usuarios[0]', { entrar, usuarios: ['segredo-inventado'] }],
    ['usuarios[0].perfil', { entrar, usuarios: [{ usuario: 'u', senha: 'segredo-inventado' }] }],
    ['usuarios[0].senha', { entrar, usuarios: [{ perfil: 'p', usuario: 'segredo-inventado', senha: 4 }] }],
  ])('recusa a demonstração com "%s" inválido, sem mostrar valores', (campo, conteudo) => {
    const caminho = arquivo(conteudo);
    expect(() => carregar({ demonstracao: caminho })).toThrow(`"${campo}"`);
    expect(() => carregar({ demonstracao: caminho })).toThrow(caminho);
    expect(() => carregar({ demonstracao: caminho })).toThrow(/^(?!.*segredo-inventado)/);
  });

  it('JSON inválido na demonstração não leva o conteúdo nem para a causa do erro', () => {
    const caminho = arquivo('{"senha": segredo-inventado');
    let erro: Error | undefined;
    try { carregar({ demonstracao: caminho }); } catch (e) { erro = e as Error; }
    expect(erro?.message).toContain('não é um JSON válido');
    expect(erro?.cause).toBeUndefined();
  });

  it('o exemplo versionado é aceito', () => {
    expect(carregar({ demonstracao: 'config/demonstracao.exemplo.json' }).demonstracao?.usuarios.length).toBeGreaterThan(0);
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
    aviso.mockRestore();
  });
});
