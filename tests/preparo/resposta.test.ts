import { describe, expect, it } from 'vitest';
import { conferirResposta } from '../../src/preparo/resposta.js';
import { CHAVES_INVENTADAS, TEXTOS_TECNICOS } from '../apoio/chaves-inventadas.js';

/** Inventadas, e montadas aqui: escritas inteiras, um varredor de segredos as tomaria por de verdade. */
const longa = (quantos: number, alfabeto = 'aB3dE6gH9kL2mN5pQ8rS1tU4vW7xY0z') => Array.from({ length: quantos }, (_, i) => alfabeto[(i * 7) % alfabeto.length]).join('');
const comBarras = (texto: string, cada: number) => texto.replace(new RegExp(`(.{${cada}}).`, 'g'), '$1/');

describe('a resposta ao agente', () => {
  it.each([
    'Abra a de vendas, em apps/vendas.', 'A senha está em "Segredos de teste", com o nome SENHA_DO_PACOTE.', 'Use a chave: a de testes.',
    `O commit certo é ${'0123456789abcdef'.repeat(2)}01234567.`, `Veja o commit ${'ab12cd34'.repeat(5)}, na main.`, 'Pode ser o commit f8f529e.',
    'Veja https://exemplo.invalid/caminho/bem/longo/2026/12/documentacao-da-aplicacao.', 'https://exemplo.invalid/projetos/Loja2026/telas?aba=Vendas3&filtro=UltimosTrintaDias2026',
    'Token? Não precisa.', 'src/componentes/Checkout2/FormularioDePagamentoComCartaoDeCredito.tsx',
    'A branch é feature/ABC-1234-ajusta-a-tela-de-login-do-cliente-v2.', 'relatorio-de-vendas-consolidado-2026-12-26-versao-final-2',
    'Use a versão 8.3.12-alpha.1+build.20261226.exemplo.linux.x64.', 'node_modules/@exemplo/pacote-de-componentes/dist/index.d.ts, na versão 18.2.0',
    'packages/web/src/app/(loja)/produtos/[id]/page.tsx', 'senha: SENHA_DO_PACOTE', 'A senha é SENHA_DO_PACOTE.', 'A senha é a mesma do outro sistema.',
    'A senha é obrigatória.', 'A senha é pedida no login.', 'O token é opcional.', 'senha: qualquer uma serve', 'Token: não precisa', 'A chave: primária, na tabela de pedidos.',
    'MinhaClasseDeConfiguracaoDoBancoDeDados2 é a certa.', 'mcr.exemplo.invalid/dotnet/sdk:10.0.100-noble-amd64',
  ])('passa: %s', (texto) => {
    expect(conferirResposta(`  ${texto}\n`, ['valor-cadastrado'])).toBe(texto);
  });

  it.each(TEXTOS_TECNICOS)('passa o texto técnico comum: %s', (_de, texto) => expect(conferirResposta(texto, [])).toBe(texto));
  it.each(CHAVES_INVENTADAS)('recusa a chave de verdade: %s', (_qual, chave) => expect(() => conferirResposta(`use ${chave}`, [])).toThrow(/Segredos de teste/));

  it.each([
    'A tela de senha é /conta/senha', 'a tela de senha é TrocarSenha.tsx', 'A tela de senha é src/telas/conta/TrocarSenha2.tsx.', 'O token é renovado.',
    'A aplicação de recuperação de senha é separada', 'A senha é configurável.', 'password: string', 'password: string | null', 'senha: varchar(255)', 'password: string[]', 'password: string?', 'password: string|null, no modelo', '{ token: string; }',
    `Use a imagem php@sha256:${'0123456789abcdef'.repeat(4)}`, `token: sha256:${'0123456789abcdef'.repeat(4)}`, 'senha: /conta/senha',
  ])('passa, mesmo falando de senha: %s', (texto) => {
    expect(conferirResposta(texto, [])).toBe(texto);
  });

  it.each<[string, string, string]>([
    ['da Stripe', 'sk_live_', 'abcdefgh1234'], ['um JWT', 'eyJhbGciOi.', 'eyJzdWIiOi.abc'], ['num endereço', 'postgres://ana:', 'segredinho@banco.invalid/x'],
    ['senha com número', 'senha: ', 'abc12345'], ['atribuída', 'API_KEY=', 'zz9zz9zz9'], ['longa', '', 'aB3'.repeat(12)],
    ['chave privada', '-----BEGIN RSA ', 'PRIVATE KEY-----'], ['a cadastrada', 'use ', 'valor-cadastrado'],
    ['da AWS, com barras', 'use ', comBarras(longa(40), 12)], ['do Azure', 'a conta usa ', `${comBarras(longa(86), 20)}==`],
    ['do Google', 'GOCS' + 'PX-', longa(28)], ['do SendGrid', 'S' + 'G.', `${longa(22)}.${longa(43)}`], ['de webhook', 'whs' + 'ec_', longa(32)],
    ['um UUID', 'a chave dele: ', ['1b4e28ba', '2fa1', '41d2', '883f', '0016d3cca427'].join('-')],
    ['só com letras', 'senha: ', 'segredoforte'], ['em inglês', 'password=', 'segredoforte'], ['em JSON', '{"password": ', '"segredoforte"}'],
    ['em prosa', 'a senha é ', 'Abc12345!'], ['em prosa, com mais palavras', 'A senha do usuário admin é ', 'Abc12345!'], ['em prosa, só letras', 'a senha é ', 'segredoforte'],
    ['em prosa, entre aspas', 'A senha é "', 'girassol"'], ['com hífens', '', longa(40).replace(/(.{9})./g, '$1-')], ['hexadecimal', '', '9f8e7d6c'.repeat(4)],
    ['entre aspas, como particípio', 'A senha é "', 'renovado"'], ['com cara de arquivo', 'a senha é ', 'Abc123.x9!'], ['um tipo com mais', 'password: ', 'string2026'],
    ['um tipo com símbolo e número', 'senha: ', 'Password@123'], ['um tipo com símbolo', 'password: ', 'password!'], ['outro', 'senha: ', 'Hidden#2024'],
    ['palavra comum com número', 'senha: ', 'padrao123'], ['outra', 'senha: ', 'mesmo2024'],
    ['um resumo falso', 'token: sha256:', 'segredo123'], ['com barra', 'a senha é ', 'Ab3/xY9!q'],
    ['numa consulta', 'https://exemplo.invalid/x?token=', 'abcdefgh'],
  ])('recusa, sem citar o que veio: %s', (_qual, inicio, resto) => {
    let mensagem = '';
    try { conferirResposta(inicio + resto, ['valor-cadastrado']); } catch (erro) { mensagem = (erro as Error).message; }
    expect(mensagem).toMatch(/Segredos de teste/);
    expect(mensagem).not.toContain(resto);
  });
});
