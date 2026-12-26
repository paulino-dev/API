import { describe, expect, it } from 'vitest';
import { conferirResposta } from '../../src/preparo/resposta.js';

describe('a resposta ao agente', () => {
  it.each([
    'Abra a de vendas, em apps/vendas.', 'A senha está em "Segredos de teste", com o nome SENHA_DO_PACOTE.', 'Use a chave: a de testes.',
    `O commit certo é ${'0123456789abcdef'.repeat(2)}01234567.`, 'Veja https://exemplo.invalid/caminho/bem/longo/2026/12/documentacao-da-aplicacao.', 'Token? Não precisa.',
  ])('passa: %s', (texto) => {
    expect(conferirResposta(`  ${texto}\n`, ['valor-cadastrado'])).toBe(texto);
  });

  it.each([
    ['sk_live_', 'abcdefgh1234'], ['eyJhbGciOi.', 'eyJzdWIiOi.abc'], ['postgres://ana:', 'segredinho@banco.invalid/x'], ['senha: ', 'abc12345'],
    ['API_KEY=', 'zz9zz9zz9'], ['', 'aB3'.repeat(12)], ['-----BEGIN RSA ', 'PRIVATE KEY-----'], ['use ', 'valor-cadastrado'],
  ])('recusa, sem citar o que veio: %s…', (inicio, resto) => {
    let mensagem = '';
    try { conferirResposta(inicio + resto, ['valor-cadastrado']); } catch (erro) { mensagem = (erro as Error).message; }
    expect(mensagem).toMatch(/Segredos de teste/);
    expect(mensagem).not.toContain(resto);
  });
});
