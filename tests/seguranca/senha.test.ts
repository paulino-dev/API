import { scryptSync } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import { conferirSenha, resumirSenha } from '../../src/seguranca/senha.js';

vi.setConfig({ testTimeout: 30_000 }); // conferir uma senha custa caro de propósito

describe('senha', () => {
  it('confere a certa e recusa a errada e a vazia', async () => {
    const resumo = await resumirSenha('correta e longa');
    expect(await conferirSenha('correta e longa', resumo)).toBe(true);
    expect(await conferirSenha('Correta e longa', resumo)).toBe(false);
    expect(await conferirSenha('', resumo)).toBe(false);
  });

  it('com acento, confere nas duas formas em que os teclados o escrevem', async () => {
    const resumo = await resumirSenha('coração'.normalize('NFC'));
    expect(await conferirSenha('coração'.normalize('NFD'), resumo)).toBe(true);
    expect(await conferirSenha('coracao', resumo)).toBe(false);
  });

  it('a mesma senha dá resumos diferentes, com os parâmetros e sem a senha', async () => {
    const [um, outro] = await Promise.all([resumirSenha('mesma senha'), resumirSenha('mesma senha')]);
    expect(um).not.toBe(outro);
    expect(um).toMatch(/^scrypt\$32768\$8\$3\$/);
    expect(um).not.toContain('mesma senha');
  });

  it('confere pelos parâmetros do resumo, e não pelos atuais', async () => {
    // scrypt de "antiga", com sal "sal" e custo menor que o de hoje
    const chave = scryptSync('antiga', 'sal', 32, { N: 1024, r: 8, p: 1 });
    const resumo = `scrypt$1024$8$1$${Buffer.from('sal').toString('base64')}$${chave.toString('base64')}`;
    expect(await conferirSenha('antiga', resumo)).toBe(true);
    expect(await conferirSenha('outra', resumo)).toBe(false);
  });

  it.each([
    '', 'texto', 'scrypt$32768$8$3$c2Fs$',
    'scrypt$1024$8$1$c2Fs$A', // a chave decodifica para zero bytes, e duas vazias seriam iguais
    'scrypt$1024$8$1$c2Fs$c2Fs',
  ])('resumo inválido é erro, e não senha errada: "%s"', async (resumo) => {
    await expect(conferirSenha('x', resumo)).rejects.toThrow('O resumo da senha é inválido.');
  });
});
