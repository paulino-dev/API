import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { carregarConfiguracao } from '../src/config.js';

const ambienteMinimo = { API_USUARIO: 'equipe', API_SENHA: 'segredo', GITHUB_TOKEN: 't', ANTHROPIC_API_KEY: 'chave' };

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
      { ...ambienteMinimo, API_PORTA: '9090', API_DADOS: '/var/api' },
      arquivo(projeto),
    );
    expect(c).toEqual({
      porta: 9090,
      usuario: 'equipe',
      senha: 'segredo',
      tokenDoGitHub: 't',
      pastaDeDados: '/var/api',
      chaveDaAnthropic: 'chave',
      projeto: { ...projeto, modelo: 'claude-opus-5-6', tetoPorSalaUsd: 10 },
    });
  });

  it('usa a porta 8080 e a pasta ./dados quando não informadas', () => {
    const c = carregarConfiguracao(ambienteMinimo, arquivo(projeto));
    expect(c.porta).toBe(8080);
    expect(c.pastaDeDados).toBe('./dados');
  });

  it.each(['API_USUARIO', 'API_SENHA', 'GITHUB_TOKEN', 'ANTHROPIC_API_KEY'])(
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
