import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { lerDemonstracao } from '../src/demonstracao.js';

const pastas: string[] = [];

function arquivo(conteudo: unknown): string {
  const pasta = mkdtempSync(join(tmpdir(), 'api-demonstracao-'));
  pastas.push(pasta);
  const caminho = join(pasta, 'demonstracao.json');
  writeFileSync(caminho, typeof conteudo === 'string' ? conteudo : JSON.stringify(conteudo));
  return caminho;
}

afterEach(() => {
  for (const pasta of pastas.splice(0)) rmSync(pasta, { recursive: true, force: true });
});

describe('lerDemonstracao', () => {
  const demonstracao = {
    entrar: { caminho: '/entrar', campoUsuario: '#u', campoSenha: '#s', botao: 'button' },
    usuarios: [{ perfil: 'Perfil Inventado', usuario: 'fulano', senha: 'senha-inventada' }],
  };

  it('lê o conteúdo', () => {
    expect(lerDemonstracao(arquivo(demonstracao))).toEqual(demonstracao);
  });

  it('recusa um arquivo que não existe, citando o caminho', () => {
    const caminho = join(tmpdir(), 'nao-existe', 'x');
    expect(() => lerDemonstracao(caminho)).toThrow(caminho);
  });

  const { entrar, usuarios } = demonstracao;
  it.each([
    ['entrar', { usuarios }],
    ['entrar.caminho', { entrar: { ...entrar, caminho: 'segredo-inventado' }, usuarios }],
    ['entrar.caminho', { entrar: { ...entrar, caminho: '//segredo-inventado' }, usuarios }],
    ['entrar.caminho', { entrar: { ...entrar, caminho: '/\\segredo-inventado' }, usuarios }],
    // A tela preenche os campos e aperta o botão com o acesso de quem a usa: não pode ser numa página da plataforma.
    ...['/_plataforma/segredo-inventado', '/x/../_plataforma/', '/%5Fplataforma/x', '/\t/segredo-inventado', '/%'].map(
      (caminho) => ['entrar.caminho', { entrar: { ...entrar, caminho }, usuarios }] as [string, object]),
    ['entrar.botao', { entrar: { ...entrar, botao: '' }, usuarios }],
    ['usuarios', { entrar, usuarios: [] }],
    ['usuarios', { entrar }],
    ['usuarios[0]', { entrar, usuarios: ['segredo-inventado'] }],
    ['usuarios[0].perfil', { entrar, usuarios: [{ usuario: 'u', senha: 'segredo-inventado' }] }],
    ['usuarios[0].senha', { entrar, usuarios: [{ perfil: 'p', usuario: 'segredo-inventado', senha: 4 }] }],
  ])('recusa "%s" inválido, sem mostrar valores', (campo, conteudo) => {
    const caminho = arquivo(conteudo);
    expect(() => lerDemonstracao(caminho)).toThrow(`"${campo}"`);
    expect(() => lerDemonstracao(caminho)).toThrow(caminho);
    expect(() => lerDemonstracao(caminho)).toThrow(/^(?!.*segredo-inventado)/);
  });

  it('JSON inválido não leva o conteúdo nem para a causa do erro', () => {
    const caminho = arquivo('{"senha": segredo-inventado');
    let erro: Error | undefined;
    try { lerDemonstracao(caminho); } catch (e) { erro = e as Error; }
    expect(erro?.message).toContain('não é um JSON válido');
    expect(erro?.cause).toBeUndefined();
  });

  it('o exemplo versionado é aceito', () => {
    expect(lerDemonstracao('config/demonstracao.exemplo.json').usuarios.length).toBeGreaterThan(0);
  });
});
