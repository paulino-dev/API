import { describe, expect, it } from 'vitest';
import type { Anotacao } from '../../src/conhecimento/conhecimento.js';
import { motivoDaRecusa } from '../../src/conhecimento/filtro.js';
import { CHAVES_INVENTADAS, TEXTOS_TECNICOS } from '../apoio/chaves-inventadas.js';
import type { Projeto } from '../../src/projetos/projetos.js';

const projeto: Projeto = {
  id: 'pomar-id', nome: 'Pomar Azul', repositorio: 'https://github.com/exemplo/quitanda-web.git', branch: 'main', receita: 'receitas/x.json', modelo: 'm',
  tetoPorSalaUsd: 1, ativo: true,
};
const produto = (campos: object = {}) => ({ n: 1, sobre: 'produto', assunto: 'Tela de pedidos', texto: 'Lista os pedidos.', ...campos }) as Anotacao;
const tecnico = (campos: object = {}) => ({
  n: 1, sobre: 'tecnico', tipo: 'problema', tecnologias: [{ nome: '.NET', versao: '10' }], assunto: 'Recarga', funcionou: 'Reiniciar.', ...campos,
}) as Anotacao;
const recusa = (anotacao: unknown, segredos: string[] = [], outros: Partial<Projeto> = {}) => (
  motivoDaRecusa(anotacao as Anotacao, { projeto: { ...projeto, ...outros }, segredos })
);

describe('o que passa', () => {
  it.each([
    ['produto', produto()], ['técnica', tecnico({ naoFuncionou: 'Esperar.' })], ['texto em linhas', produto({ texto: 'a\r\n\tb\nção' })],
    ['versão ausente', tecnico({ tecnologias: [{ nome: 'Nginx' }] })], ['no limite', produto({ assunto: 'a'.repeat(120), texto: 'b'.repeat(4000) })],
    ['nome do projeto no produto', produto({ texto: 'O Pomar Azul fica em quitanda-web.' })],
    ['palavras que só contêm parte do nome', tecnico({ funcionou: 'O pomar é azulado.' })],
    ['texto todo acentuado', produto({ texto: 'ã'.repeat(4000) })], ['emojis', tecnico({ funcionou: 'Pronto ✔️ 👩‍💻 👩🏽‍💻 🏳️‍🌈 1️⃣' })],
    ['o que lembra uma chave', tecnico({ funcionou: 'A variável API_KEY recebe a chave pública, e GHA_TOKEN, o AKI.' })],
  ])('%s', (_caso, anotacao) => expect(recusa(anotacao)).toBeUndefined());
});

describe('formato', () => {
  it.each([
    ['nada', undefined], ['texto', 'x'], ['lista', []], ['sem tipo', { n: 1 }], ['outro tipo', produto({ sobre: 'pessoas' })],
    ...[0, -1, 1.5, '1', NaN, 2 ** 31, undefined].map((n) => [`n ${n}`, produto({ n })]),
    ['assunto vazio', produto({ assunto: '  ' })], ['assunto que não é texto', produto({ assunto: { a: 1 } })],
    ['assunto longo', produto({ assunto: 'a'.repeat(121) })], ['assunto em duas linhas', produto({ assunto: 'a\nb' })],
    ['texto longo', produto({ texto: 'a'.repeat(4001) })], ['texto ausente', produto({ texto: undefined })],
    ['caractere nulo', produto({ texto: 'a\0b' })], ['controle do terminal', produto({ texto: '\u001b[31m' })],
    ['caractere invisível', produto({ texto: 'a\u200bb' })], ['junção invisível', produto({ texto: 'a\u034fb' })],
    ['espaço coreano invisível', tecnico({ funcionou: 'Pomar\u3164Azul' })], ['braille vazio', produto({ texto: 'a\u2800b' })],
    ['texto escondido em variações', produto({ texto: `a${String.fromCodePoint(0xe0100, 0xe0141)}` })],
    ['emenda de emoji entre letras', produto({ texto: 'gh\u200dp_' })],
    ['que cresce ao ser conferido', tecnico({ funcionou: '\ufdfa'.repeat(4000) })], ['assunto que cresce', produto({ assunto: '\ufdfa'.repeat(20) })],
    ['longo só depois de normalizado', produto({ texto: '\u0344'.repeat(4000) })], ['texto invertido', produto({ texto: 'a\u202eb' })], ['meio caractere', produto({ texto: 'a\ud800' })],
    ['outro tipo de técnica', tecnico({ tipo: 'receita' })], ['tipo do protótipo', tecnico({ tipo: 'constructor' })],
    ['sem tecnologias', tecnico({ tecnologias: [] })], ['tecnologias em texto', tecnico({ tecnologias: '.NET' })],
    ['tecnologias demais', tecnico({ tecnologias: Array(11).fill({ nome: 'a' }) })], ['tecnologia nula', tecnico({ tecnologias: [null] })],
    ['nome longo', tecnico({ tecnologias: [{ nome: 'a'.repeat(61) }] })], ['versão em número', tecnico({ tecnologias: [{ nome: 'a', versao: 10 }] })],
    ['funcionou longo', tecnico({ funcionou: 'a'.repeat(4001) })], ['não funcionou em lista', tecnico({ naoFuncionou: ['a'] })],
  ] as [string, unknown][])('recusa com motivo: %s', (_caso, anotacao) => expect(recusa(anotacao)).toEqual(expect.stringMatching(/\.$/)));
});

describe('segredos', () => {
  const formatos = [
    'sk-ant-api03-inventada', 'ghp_inventada0123456789', 'gho_inventada0123456789', 'github_pat_11INVENTADA_0123', 'AKIAINVENTADA0123456',
    '-----BEGIN PRIVATE KEY-----', '-----BEGIN RSA PRIVATE KEY-----\nMIIinventada',
  ];
  it.each(formatos)('o formato de chave é recusado em qualquer campo, sem repeti-lo: %s', (chave) => {
    const emLinha = chave.replace('\n', ' ');
    for (const anotacao of [
      produto({ texto: `use ${chave}.` }), produto({ assunto: emLinha }), tecnico({ funcionou: `TOKEN=${chave}` }), tecnico({ naoFuncionou: chave }),
      tecnico({ assunto: emLinha }), tecnico({ tecnologias: [{ nome: emLinha }] }), tecnico({ tecnologias: [{ nome: 'x', versao: emLinha.slice(0, 30) }] }),
    ]) {
      const motivo = recusa(anotacao);
      expect(motivo).toMatch(/chave/);
      expect(motivo).not.toMatch(/inventada|MII/i);
    }
  });

  it('o valor de um segredo é recusado, também quebrado em linhas ou codificado num endereço, sem repeti-lo', () => {
    const segredo = 'Valor/inventado+9';
    for (const texto of [`senha=${segredo};`, 'Valor/inven\n  tado+9', `https://x?s=${encodeURIComponent(segredo)}`]) {
      for (const anotacao of [produto({ texto }), tecnico({ funcionou: texto })]) {
        const motivo = recusa(anotacao, ['', segredo]);
        expect(motivo).toMatch(/segredo/);
        expect(motivo).not.toMatch(/inventado/);
      }
    }
  });

  it.each(CHAVES_INVENTADAS)('a chave de verdade é recusada: %s', (_qual, chave) => expect(recusa(tecnico({ funcionou: `Use ${chave}.` }))).toMatch(/chave/));
  it.each(TEXTOS_TECNICOS)('o texto técnico comum passa: %s', (_de, funcionou) => expect(recusa(tecnico({ funcionou }))).toBeUndefined());

  it('as formas de compatibilidade da mesma chave, ou do mesmo segredo, também são recusadas', () => {
    const larga = (texto: string) => texto.replace(/[!-~]/g, (letra) => String.fromCharCode(letra.charCodeAt(0) + 0xfee0));
    for (const texto of [larga('ghp_inventada0123'), larga('sk-ant-inventada'), 'A\u212aIAINVENTADA0123456', 'sk-\ufe0fant-inventada']) {
      expect(recusa(produto({ texto })), texto).toMatch(/chave/);
    }
    for (const texto of [larga('Valor-inventado'), 'Valor\ufe0f-inventado']) expect(recusa(produto({ texto }), ['Valor-inventado']), texto).toMatch(/segredo/);
    expect(recusa(produto({ texto: 'O\u212a-inventado' }), ['OK-inventado'])).toMatch(/segredo/);
  });

  it('um segredo curto só conta inteiro, e um vazio, nunca', () => {
    expect(recusa(produto({ texto: 'senha abc1.' }), ['abc1'])).toMatch(/segredo/);
    expect(recusa(produto({ texto: 'xabc12' }), ['abc1', '', ' '])).toBeUndefined();
  });
});

describe('nome do projeto, só na técnica', () => {
  const citar = (texto: string, outros: Partial<Projeto> = {}) => recusa(tecnico({ funcionou: `Abra ${texto} e rode.` }), [], outros);
  const repositorio = (qual: string) => ({ repositorio: `https://github.com/${qual}.git` });

  it.each([
    'Pomar Azul', 'POMAR-AZUL', 'pomar_azul', 'PomarAzul.Api', 'pomarazul', 'Pomar  Ázul', 'quitanda-web', 'QuitandaWeb', 'exemplo/quitanda-web.git',
    'pomar-id', '/srv/Pomar_ID', 'api-pomar-id', 'api-base-pomar-id', 'sala-pomar-id-0a1b2c3d', 'preparo-pomar-id-0a1b2c3d', 'https://github.com/exemplo', 'git@github.com:exemplo/outro',
  ])('%s', (nome) => {
    for (const campos of [{ assunto: nome }, { funcionou: `Abra ${nome} e rode.` }, { naoFuncionou: nome }, { tecnologias: [{ nome }] }]) {
      expect(recusa(tecnico(campos))).toMatch(/projeto/);
    }
  });

  it('só palavras inteiras contam, mas o nome pode ter sido escrito junto', () => {
    const gestao = { nome: 'Gestao de' };
    expect(['digestaode', 'a digestão de', 'gestão demais', 'DigestaoDe', 'gestaodemais'].map((texto) => citar(texto, gestao))).toEqual(Array(5).fill(undefined));
    for (const texto of ['Gestão de', 'gestaode', 'GESTAO-DE']) expect(citar(texto, gestao), texto).toMatch(/projeto/);
    for (const texto of ['pomar azul', 'PomarAzul']) expect(citar(texto, { nome: 'PomarAzul' }), texto).toMatch(/projeto/);
    expect(citar('github.com/exemplo-de-outro/x')).toBeUndefined();
  });

  it.each([
    'QuitandaWebContext', 'quitandaWebDb', 'QUITANDA_WEB_URL', 'QUITANDAWebContext', 'HTTPQuitandaWeb', 'HTTPQuitandaWebURL', 'QUITANDAwebContext', 'IQuitandaWebService',
    'minha-quitanda-web-db', 'src/QuitandaWeb.Api/Program.cs', 'QuitândaWebContext',
  ])('dentro de um identificador, nos limites das palavras dele: %s', (texto) => expect(citar(texto)).toMatch(/projeto/));

  it('um nome de uma palavra também é achado no identificador; sem limite entre as palavras, não', () => {
    const pomar = { id: 'x9', nome: 'Pomar' };
    for (const texto of ['PomarController', 'IPomarService', 'POMAR_URL', 'dbPomar', 'POMARController', 'POMARcontroller']) expect(citar(texto, pomar), texto).toMatch(/projeto/);
    for (const texto of ['pomares', 'Pomares', 'POMARES', 'PomaresController', 'empomarado']) expect(citar(texto, pomar), texto).toBeUndefined();
  });

  it.each([
    ['repositório', repositorio('exemplo/api'), ['OpenAPI', '/api/saude', 'a API', 'ApiController', 'API_URL'], ['exemplo/api', 'https://github.com/Exemplo/API.git']],
    ['repositório', repositorio('exemplo/front-end'), ['o frontend', 'front-end', 'Front End'], ['exemplo/front-end']],
    ['nome', { nome: 'Web App' }, ['um webapp', 'web-app'], ['github.com/exemplo']],
    ['id', { id: 'app-web' }, ['o app web'], ['api-app-web', 'sala-app-web-0a1b2c3d', 'preparo-app-web-1']],
  ] as [string, Partial<Projeto>, string[], string[]][])('%s genérico (%j): passa como palavra, e não quando identifica', (_caso, outros, passam, recusadas) => {
    for (const texto of passam) expect(citar(texto, outros), texto).toBeUndefined();
    for (const texto of recusadas) expect(citar(texto, outros), texto).toMatch(/projeto/);
  });

  it('sem as palavras genéricas das pontas, o que distingue o projeto também conta', () => {
    for (const texto of ['Quitanda.Api', 'QuitandaDbContext', 'quitanda_db', 'a quitanda']) expect(citar(texto), texto).toMatch(/projeto/);
    for (const nome of ['Sistema Pomar', 'Sistema de Pomar', 'Pomar - Front End', 'pomar-web-app', 'WebPomarApi']) {
      for (const texto of ['Pomar', 'PomarContext']) expect(citar(texto, { id: 'x9', nome }), `${nome}: ${texto}`).toMatch(/projeto/);
      expect(citar('os pomares e o sistema web', { id: 'x9', nome }), nome).toBeUndefined();
    }
    // O que sobra é curto demais, ou só um número.
    expect(citar('ir ao banco em 2025', { id: 'x9', nome: 'App Ao' })).toBeUndefined();
    expect(citar('ir ao banco em 2025', { id: 'x9', nome: 'App 2025' })).toBeUndefined();
  });

  it('um nome de uma palavra não é montado com pedaços de várias', () => {
    expect(citar('leia a nota antes', { nome: 'Anota' })).toBeUndefined();
    expect(citar('foi do na', { nome: 'Dona' })).toBeUndefined();
    for (const texto of ['Anota', 'AnotaContext', 'o ANOTA_URL']) expect(citar(texto, { nome: 'Anota' }), texto).toMatch(/projeto/);
  });

  it('o nome ou o id com menos de 3 caracteres só conta nas formas que identificam', () => {
    const curto = { id: 'x9', nome: 'Oi', ...repositorio('exemplo/go') };
    for (const texto of ['diga oi', 'go build', 'x9']) expect(citar(texto, curto), texto).toBeUndefined();
    for (const texto of ['exemplo/go', 'api-base-x9']) expect(citar(texto, curto), texto).toMatch(/projeto/);
  });

  it('um número depois do nome é um limite', () => {
    for (const texto of ['pomar2', 'Pomar2Controller', 'pomar-2', 'POMAR2_URL']) expect(citar(texto, { id: 'x9', nome: 'Pomar' }), texto).toMatch(/projeto/);
  });

  it.each([
    'ghcr.io/exemplo/x', 'github.com/orgs/exemplo', 'https://raw.githubusercontent.com/exemplo/x/main/a', 'exemplo.github.io', 'https://api.github.com/repos/exemplo/x',
    'https%3A%2F%2Fgithub.com%2Fexemplo', '%2Fpomar-id', '\\npomar-id', '\\tQuitandaWeb', 'C:\\quitanda',
  ])('o dono do repositório e o texto com escapes: %s', (texto) => expect(citar(texto)).toMatch(/projeto/));

  it.each(['ghcr.io/outro/x', 'outro-exemplo.github.io', 'github.com/orgs/exemplo-b', '100% de uso', 'um exemplo'])('o que é de outro dono passa: %s', (texto) => {
    expect(citar(texto)).toBeUndefined();
  });

  it('o escape não esconde um nome que começa pela letra dele', () => {
    expect(citar('C:\\nectar', { nome: 'Nectar' })).toMatch(/projeto/);
  });

  it.each([
    ['vue-app', ['Rode com Vue 3 e Vite.', 'O app em Vue não sobe.', 'Reinicie o Vue. App pronto.'], ['vue-app', 'VueApp', 'vue_app', 'VueAppContext', '/srv/vue-app', 'VUE_APP_URL', 'o Vue App']],
    ['node-api', ['Use Node 24 na API.', 'node server.js', 'Node.js: a API reinicia.'], ['node-api', 'NodeApi', 'node_api']],
    ['dotnet-api', ['Rode dotnet watch na API.', 'A API em .NET 10 pede dotnet restore.'], ['dotnet-api', 'DotnetApi.csproj']],
    ['net-api', ['Rode a API com .NET 10.', 'O .NET 10 recarrega a API.', 'dotnet run', 'ASP.NET Core'], ['net-api', 'NetApi']],
    ['react-app', ['React com Vite num app.'], ['react-app', 'ReactApp']],
    ['docker-web', ['docker compose up, e a web responde'], ['docker-web']],
    ['mvc-dashboard', ['No MVC, o dashboard é uma view Razor.'], ['mvc-dashboard', 'MvcDashboard']],
    ['terraform-infra', ['A infra sobe com Terraform.'], ['terraform-infra']],
  ] as [string, string[], string[]][])('tecnologia com palavra genérica, %s: a nota comum passa, e o nome inteiro, não', (qual, passam, recusadas) => {
    for (const outros of [repositorio(`exemplo/${qual}`), { nome: qual }, { id: qual }]) {
      for (const texto of passam) expect(citar(texto, { nome: 'Pomar', ...outros }), texto).toBeUndefined();
      for (const texto of recusadas) expect(citar(texto, { nome: 'Pomar', ...outros }), texto).toMatch(/projeto/);
    }
    expect(citar(`api-base-${qual}`, { id: qual })).toMatch(/projeto/);
    expect(citar(`exemplo/${qual}`, repositorio(`exemplo/${qual}`))).toMatch(/projeto/);
  });

  it('o nome que é uma tecnologia só, com ou sem versão, conta apenas nas formas que identificam', () => {
    for (const [qual, texto] of [['vue', 'Vue 3'], ['node.js', 'Node.js 24'], ['dotnet10', 'dotnet 10'], ['sql-server', 'SQL Server'], ['PostgreSQL', 'PostgreSQL 17'],
      ['docker-compose', 'docker compose up'], ['terraform', 'Terraform'], ['signalr', 'SignalR']] as const) {
      expect(citar(texto, repositorio(`exemplo/${qual}`)), qual).toBeUndefined();
      expect(citar(`exemplo/${qual}`, repositorio(`exemplo/${qual}`)), qual).toMatch(/projeto/);
    }
  });

  it('com a tecnologia e uma palavra própria, a própria continua sendo procurada', () => {
    for (const qual of ['vue-pomelo', 'pomelo-dotnet-api', 'node-pomelo-2']) {
      expect(citar('PomeloContext', repositorio(`exemplo/${qual}`)), qual).toMatch(/projeto/);
      expect(citar('Rode com Vue, Node ou dotnet, versão 2.', repositorio(`exemplo/${qual}`)), qual).toBeUndefined();
    }
  });

  it('um nome longo de palavras repetidas não prende a plataforma', () => {
    const inicio = performance.now();
    citar('x', repositorio(`exemplo/${'reactjs'.repeat(200)}x`));
    expect(performance.now() - inicio).toBeLessThan(1000);
  });

  it('uma palavra a mais já deixa de ser genérico', () => {
    expect(citar('a api de pomos', repositorio('exemplo/api-pomares'))).toBeUndefined();
    expect(citar('api pomares', repositorio('exemplo/api-pomares'))).toMatch(/projeto/);
  });
});
