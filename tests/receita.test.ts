import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { executarProcesso } from '../src/comando.js';
import { lerReceita } from '../src/receita.js';
import { AJUSTE, DEMONSTRACAO, SEM_RECARGA, TELA_E_API } from './apoio/receitas-de-exemplo.js';

const receita = {
  imagemBase: 'images:ubuntu/24.04',
  preparo: ['apt-get update'],
  variaveis: { AMBIENTE: 'Development' },
  servicos: ['docker compose up -d'],
  comando: 'npm run dev',
  porta: 5133,
  prontidao: { caminho: '/', status: 200, limiteSegundos: 60 },
  aquecimento: ['npm run build'],
  agente: {
    compilar: 'npm run build', reiniciarQuando: '/migracoes/', desfazerBanco: 'voltar-banco', instrucoes: 'Siga o guia.',
    sinais: { percebida: 'mudou', aplicada: 'aplicou', caiu: 'caiu' },
  },
};

const pastas: string[] = [];

function arquivo(conteudo: unknown): string {
  const pasta = mkdtempSync(join(tmpdir(), 'api-receita-'));
  pastas.push(pasta);
  const caminho = join(pasta, 'receita.json');
  writeFileSync(caminho, typeof conteudo === 'string' ? conteudo : JSON.stringify(conteudo));
  return caminho;
}

function recusa(conteudo: unknown, campo: string): void {
  const caminho = arquivo(conteudo);
  expect(() => lerReceita({ arquivo: caminho })).toThrow(`"${campo}"`);
  expect(() => lerReceita({ arquivo: caminho })).toThrow(caminho);
}

afterEach(() => {
  for (const pasta of pastas.splice(0)) rmSync(pasta, { recursive: true, force: true });
});

describe('lerReceita', () => {
  it('lê a receita do primeiro projeto', () => {
    const r = lerReceita({ arquivo: 'receitas/atividades-juridicas.json' });
    expect(r.porta).toBe(5133);
    expect(r.prontidao).toEqual({ caminho: '/conta/entrar', status: 200, limiteSegundos: 600 });
    expect(r.variaveis.ASPNETCORE_URLS).toBe('http://0.0.0.0:5133');
  });

  it('a espera pelo banco do primeiro projeto desiste em 120 s e mostra o registro dele', async () => {
    const espera = lerReceita({ arquivo: 'receitas/atividades-juridicas.json' }).servicos.find((c) => c.includes('pg_isready'))!;
    const pasta = mkdtempSync(join(tmpdir(), 'api-espera-'));
    pastas.push(pasta);
    // Só estes programas ficam no PATH: o docker de verdade não é alcançado.
    const programa = (nome: string, corpo: string) =>
      writeFileSync(join(pasta, nome), `#!/bin/bash\n${corpo}\n`, { mode: 0o755 });
    for (const nome of ['bash', 'sleep']) symlinkSync(`/bin/${nome}`, join(pasta, nome));
    programa('docker', 'if [[ "$*" == *logs* ]]; then echo "registro: $*"; else echo recusado >&2; exit 2; fi');
    programa('timeout', 'echo "$*" >"${0%/*}/prazo"; while [[ "$1" != bash ]]; do shift; done; exec /usr/bin/timeout 0.3 "$@"');
    const resultado = await executarProcesso('/bin/bash', ['-c', espera], { PATH: pasta });
    expect(resultado.codigo).toBe(1);
    expect(resultado.erro).toBe('O banco não respondeu em 120 s. Fim do registro dele:\nregistro: compose logs --tail 40 banco\n');
    expect(readFileSync(join(pasta, 'prazo'), 'utf8')).toMatch(/ 120 bash /);

    programa('docker', 'exit 0');
    expect(await executarProcesso('/bin/bash', ['-c', espera], { PATH: pasta })).toMatchObject({ codigo: 0, erro: '' });
  }, 10_000);

  it('devolve todos os campos, aceitando listas e variáveis vazias', () => {
    const vazia = { ...receita, preparo: [], servicos: [], variaveis: {}, aquecimento: [] };
    expect(lerReceita({ arquivo: arquivo(receita) })).toEqual(receita);
    expect(lerReceita({ arquivo: arquivo(vazia) })).toEqual(vazia);
  });

  it('as tecnologias são opcionais, com a versão também opcional', () => {
    const tecnologias = [{ nome: '.NET', versao: '10' }, { nome: 'Docker' }];
    expect(lerReceita({ arquivo: arquivo({ ...receita, tecnologias }) }).tecnologias).toEqual(tecnologias);
    expect(lerReceita({ arquivo: arquivo(receita) })).not.toHaveProperty('tecnologias');
    const { tecnologias: doProjeto } = lerReceita({ arquivo: 'receitas/atividades-juridicas.json' });
    expect(doProjeto).toEqual(expect.arrayContaining([{ nome: '.NET', versao: '10' }, { nome: 'PostgreSQL', versao: '17' }]));
  });

  it.each([
    ['tecnologias', '.NET'], ['tecnologias', ['.NET']], ['tecnologias.nome', [{ versao: '10' }]], ['tecnologias.nome', [{ nome: 'x'.repeat(61) }]],
    ['tecnologias.versao', [{ nome: 'x', versao: 10 }]], ['tecnologias.versao', [{ nome: 'x', versao: '1'.repeat(31) }]],
    ['tecnologias', Array(21).fill({ nome: 'x' })],
  ])('recusa %s inválido', (campo, tecnologias) => recusa({ ...receita, tecnologias }, campo));

  it.each(['imagemBase', 'preparo', 'variaveis', 'servicos', 'comando', 'porta', 'prontidao', 'aquecimento', 'agente'])(
    'recusa a falta do campo %s, citando o campo e o caminho',
    (campo) => recusa({ ...receita, [campo]: undefined }, campo),
  );

  it.each([
    ['imagemBase', ''],
    ['comando', 10],
    ['preparo', 'apt-get update'],
    ['preparo', ['apt-get update', 1]],
    ['servicos', {}],
    ['servicos', ['']],
    ['variaveis', ['A=1']],
    ['porta', '5133'],
    ['porta', 0],
    ['porta', 65536],
    ['porta', 80.5],
    ['prontidao', '/'],
    ['aquecimento', 'npm run build'],
    ['aquecimento', ['']],
    ['agente', []],
  ])('recusa o campo %s com o valor %j', (campo, valor) => recusa({ ...receita, [campo]: valor }, campo));

  it('recusa variável que não é texto, citando a variável', () => {
    recusa({ ...receita, variaveis: { PORTA: 5133 } }, 'variaveis.PORTA');
  });

  it.each(['A-B', '1A', 'AÇÃO', 'A B', 'A\nB', ''])('recusa variável de nome %j, que o shell não aceitaria', (nome) => {
    recusa({ ...receita, variaveis: { [nome]: 'x' } }, `variaveis.${nome}`);
  });

  it.each([
    ['caminho', undefined],
    ['caminho', ''],
    ['status', '200'],
    ['status', 99],
    ['status', 600],
    ['limiteSegundos', undefined],
    ['limiteSegundos', 0],
    ['limiteSegundos', 1.5],
  ])('recusa prontidao.%s com o valor %j', (campo, valor) => {
    recusa({ ...receita, prontidao: { ...receita.prontidao, [campo]: valor } }, `prontidao.${campo}`);
  });

  it.each(['reiniciarQuando', 'instrucoes'])('recusa a falta de agente.%s, citando o campo', (campo) => {
    recusa({ ...receita, agente: { ...receita.agente, [campo]: undefined } }, `agente.${campo}`);
  });

  it.each(['compilar', 'reiniciarQuando', 'desfazerBanco', 'instrucoes'])('recusa agente.%s vazio', (campo) => {
    recusa({ ...receita, agente: { ...receita.agente, [campo]: '' } }, `agente.${campo}`);
  });

  it('recusa agente.reiniciarQuando que não é expressão regular', () => {
    recusa({ ...receita, agente: { ...receita.agente, reiniciarQuando: '(' } }, 'agente.reiniciarQuando');
  });

  it('sem compilação, banco nem recarga automática, a parte do agente só tem as instruções', () => {
    expect(lerReceita({ dados: SEM_RECARGA })).toEqual(SEM_RECARGA);
    // Sem os sinais, toda publicação reinicia: não há o que escolher.
    recusa({ ...receita, agente: { ...receita.agente, sinais: undefined } }, 'agente.reiniciarQuando');
    recusa({ ...receita, agente: { ...receita.agente, sinais: null } }, 'agente.sinais');
  });

  it.each(['percebida', 'aplicada', 'caiu'])('recusa agente.sinais.%s ausente ou inválido, citando o campo', (campo) => {
    for (const valor of [undefined, '', 1, '(']) {
      const sinais = { ...receita.agente.sinais, [campo]: valor };
      recusa({ ...receita, agente: { ...receita.agente, sinais } }, `agente.sinais.${campo}`);
    }
  });

  it('o primeiro projeto reinicia com migration e com estilo isolado de componente', () => {
    const reiniciarQuando = new RegExp(lerReceita({ arquivo: 'receitas/atividades-juridicas.json' }).agente.reiniciarQuando!);
    expect(['a/Migrations/1.cs', 'a/Tela.razor.css', 'a/Tela.razor', 'a/app.css'].map((c) => reiniciarQuando.test(c)))
      .toEqual([true, true, false, false]);
  });

  it('o banco do primeiro projeto volta à última migration do commit anterior, com a conexão do arquivo', async () => {
    const { desfazerBanco } = lerReceita({ arquivo: 'receitas/atividades-juridicas.json' }).agente;
    const pasta = mkdtempSync(join(tmpdir(), 'api-banco-'));
    pastas.push(pasta);
    const repositorio = join(pasta, 'repositorio');
    const migrations = join(repositorio, 'src/AtividadesJuridicas.Infrastructure/Persistencia/Migrations');
    const web = join(repositorio, 'src/AtividadesJuridicas.Web');
    for (const criar of [migrations, web, join(pasta, 'bin')]) mkdirSync(criar, { recursive: true });
    const git = async (...argumentos: string[]) => {
      const identidade = ['-c', 'user.name=teste', '-c', 'user.email=teste@exemplo.invalid'];
      const resultado = await executarProcesso('git', ['-C', repositorio, ...identidade, ...argumentos]);
      expect(resultado.erro).toBe('');
      return resultado.saida.trim();
    };
    const gravar = (nome: string) => writeFileSync(join(migrations, nome), '//');
    await git('init', '-q');
    // Com BOM, como o `dotnet new` grava.
    writeFileSync(join(web, 'appsettings.Development.json'), '\uFEFF{"ConnectionStrings":{"Padrao":"Host=x;Password=y z"}}');
    for (const nome of ['20260101000000_Primeira.cs', '20260202000000_Segunda.cs']) gravar(nome);
    for (const nome of ['20260202000000_Segunda.Designer.cs', 'ModeloSnapshot.cs']) gravar(nome);
    await git('add', '.');
    await git('commit', '-qm', 'um');
    const anterior = await git('rev-parse', 'HEAD');
    gravar('20260303000000_Terceira.cs');
    await git('add', '.');
    await git('commit', '-qm', 'dois');

    writeFileSync(join(pasta, 'bin/dotnet'), '#!/bin/bash\nprintf "%s\\n" "$@"\n', { mode: 0o755 });
    const executar = (commit: string) =>
      executarProcesso('/bin/bash', ['-c', `cd "${repositorio}" && ${desfazerBanco}`], {
        PATH: `${join(pasta, 'bin')}:${process.env.PATH}`,
        COMMIT_ANTERIOR: commit,
      });
    const infra = 'src/AtividadesJuridicas.Infrastructure';
    const resultado = await executar(anterior);
    expect(resultado.erro).toBe('');
    expect(resultado.saida.trim().split('\n')).toEqual([
      'ef', 'database', 'update', '20260202000000_Segunda',
      '--project', infra, '--startup-project', infra, '--connection', 'Host=x;Password=y z',
    ]);
    // Sem migration nova desde o commit, o banco não é tocado.
    writeFileSync(join(web, 'Tela.razor.css'), 'a {}');
    await git('add', '.');
    await git('commit', '-qm', 'estilo');
    expect(await executar(await git('rev-parse', 'HEAD^'))).toEqual({ codigo: 0, saida: '', erro: '' });
    expect((await executar(anterior)).saida).toContain('20260202000000_Segunda');
    // Sem achar a migration, nada é executado: sem alvo, o `ef` aplicaria todas.
    const perdido = await executar('0'.repeat(40));
    expect(perdido.codigo).not.toBe(0);
    expect(perdido.saida).toBe('');
  });

  it('recusa arquivo inexistente, JSON inválido e conteúdo que não é objeto, citando o caminho', () => {
    const ausente = join(tmpdir(), 'nao-existe', 'receita.json');
    expect(() => lerReceita({ arquivo: ausente })).toThrow(`Não foi possível ler o arquivo da receita: ${ausente}`);
    const invalida = arquivo('{ "porta": ');
    expect(() => lerReceita({ arquivo: invalida })).toThrow(`O arquivo da receita não é um JSON válido: ${invalida}`);
    const lista = arquivo('[]');
    expect(() => lerReceita({ arquivo: lista })).toThrow(`O arquivo da receita deve conter um objeto JSON: ${lista}`);
  });
});

describe('aplicarDados', () => {
  it('é opcional', () => {
    expect(lerReceita({ arquivo: arquivo(receita) })).not.toHaveProperty('aplicarDados');
    expect(lerReceita({ arquivo: arquivo({ ...receita, aplicarDados: 'aplicar' }) }).aplicarDados).toBe('aplicar');
  });

  it.each(['', 4, null])('recusa %j', (valor) => recusa({ ...receita, aplicarDados: valor }, 'aplicarDados'));

  it('a receita do projeto aplica o script em /srv/dados-ficticios.sql, parando no primeiro erro', () => {
    const { aplicarDados } = lerReceita({ arquivo: 'receitas/atividades-juridicas.json' });
    expect(aplicarDados).toContain('ON_ERROR_STOP=1');
    expect(aplicarDados).toContain('< /srv/dados-ficticios.sql');
  });
});

describe('a receita que veio de um agente', () => {
  const recusar = (dados: unknown, campo: string, motivo: RegExp = /./) => {
    const erro = (() => { try { return lerReceita({ dados }) as never; } catch (e) { return e as Error; } })();
    expect(erro).toBeInstanceOf(Error);
    expect(erro.message).toContain(`"${campo}"`);
    expect(erro.message).toMatch(motivo);
  };
  const comApoio = (...apoio: object[]) => ({ ...TELA_E_API, apoio: apoio.map((item) => ({ ...TELA_E_API.apoio![0], ...item })) });

  it('é lida de dados, com processos de apoio, ajuste e demonstração, e só com os campos conhecidos', () => {
    const completa = { ...TELA_E_API, ajuste: AJUSTE, demonstracao: DEMONSTRACAO };
    expect(lerReceita({ dados: { ...completa, estranho: 1 } })).toEqual(completa);
    expect(() => lerReceita({ dados: [] })).toThrow('A receita deve ser um objeto');
  });

  it.each([5190, 1023, 80])('recusa a porta %d, na entrada e no apoio', (porta) => {
    recusar({ ...TELA_E_API, porta }, 'porta');
    recusar(comApoio({ porta }), 'apoio[0].porta');
  });

  it('recusa portas, nomes e caminhos repetidos', () => {
    recusar(comApoio({ porta: TELA_E_API.porta }), 'apoio[0].porta', /repetida/);
    recusar(comApoio({}, { nome: 'outro', caminhos: [] }), 'apoio[1].porta', /repetida/);
    recusar(comApoio({}, { porta: 4000, caminhos: [] }), 'apoio[1].nome', /repetido/);
    recusar(comApoio({}, { nome: 'outro', porta: 4000 }), 'apoio[1].caminhos[0]', /repetido/);
  });

  it.each(['', 'API', 'a b', 'a/b', 'a.b', 'a\nUser=root', 'a%i', 'a'.repeat(21), 1, undefined])('recusa o nome de apoio %j', (nome) => {
    recusar(comApoio({ nome }), 'apoio[0].nome');
  });

  it.each([
    'api', '', '/', '//', '/api/', '/a//b', '/../x', '/a/..', '/a/./b', '/a?b', '/a#b', '/a b', '/a%2f', '/a\\b', '/a\nb', '/a\r\nHost: x',
    '/_plataforma', '/_plataforma/api', '/_PLATAFORMA/x', `/${'a'.repeat(100)}`, 1,
  ])('recusa o caminho de apoio %j', (caminho) => recusar(comApoio({ caminhos: [caminho] }), 'apoio[0].caminhos[0]'));

  it.each([
    [{ apoio: {} }, 'apoio'], [{ apoio: ['x'] }, 'apoio[0]'], [comApoio({ caminhos: '/api' }), 'apoio[0].caminhos'],
    [comApoio({ comando: '' }), 'apoio[0].comando'], [comApoio(...Array.from({ length: 6 }, (_, i) => ({ nome: `a${i}`, porta: 4000 + i, caminhos: [] }))), 'apoio'],
  ])('recusa %j', (campos, campo) => recusar({ ...TELA_E_API, ...campos }, campo));

  it.each(['reiniciarQuando', 'sinais.percebida', 'sinais.aplicada', 'sinais.caiu'])('recusa agente.%s inválida ou com mais de 500 caracteres', (qual) => {
    const com = (valor: string) => {
      const { agente } = TELA_E_API;
      const [, sinal] = qual.split('.');
      return { ...TELA_E_API, agente: sinal ? { ...agente, sinais: { ...agente.sinais, [sinal]: valor } } : { ...agente, [qual]: valor } };
    };
    recusar(com('('), `agente.${qual}`);
    recusar(com('a'.repeat(501)), `agente.${qual}`, /500/);
    expect(lerReceita({ dados: com('a'.repeat(500)) })).toEqual(com('a'.repeat(500)));
  });

  it('recusa o ajuste grande demais ou que não é um patch, sem repeti-lo', () => {
    const grande = AJUSTE + `+${'segredo-inventado '.repeat(12_000)}\n`;
    for (const [ajuste, motivo] of [
      [grande, /200 KB/], ['segredo-inventado', /patch/], ['', /./], [1, /./], ['diff --git a/x b/x\n', /patch/], [`texto\n${AJUSTE}`, /patch/],
      // Um atalho ou um submódulo levaria o que é gravado depois para fora do projeto.
      ['diff --git a/x b/x\nnew file mode 120000\n--- /dev/null\n+++ b/x\n@@ -0,0 +1 @@\n+/etc\n', /atalho/],
      ['diff --git a/x b/x\nindex 1111111..2222222 120000\n--- a/x\n+++ b/x\n@@ -1 +1 @@\n-/a\n+/b\n', /atalho/],
      ['diff --git a/x b/x\nnew file mode 160000\n--- /dev/null\n+++ b/x\n@@ -0,0 +1 @@\n+Subproject commit 1\n', /atalho/],
      ['diff --git a/x b/x\nnew file mode 0120777\n--- /dev/null\n+++ b/x\n@@ -0,0 +1 @@\n+/etc\n', /atalho/], // o git também o lê como atalho
    ] as const) {
      recusar({ ...TELA_E_API, ajuste }, 'ajuste', motivo);
      expect(() => lerReceita({ dados: { ...TELA_E_API, ajuste } })).toThrow(/^(?!.*segredo-inventado)/);
    }
    const executavel = 'diff --git a/x b/x\nnew file mode 100755\nindex 0000000..1111111\n--- /dev/null\n+++ b/x\n@@ -0,0 +1 @@\n+new file mode 120000\n';
    expect(lerReceita({ dados: { ...TELA_E_API, ajuste: executavel } }).ajuste).toBe(executavel);
    // O fim de linha que o patch exige pode ter se perdido no caminho.
    expect(lerReceita({ dados: { ...TELA_E_API, ajuste: AJUSTE.trimEnd() } }).ajuste).toBe(AJUSTE);
  });

  it('num arquivo, que é versionado, recusa a demonstração, que tem senhas', () => {
    const caminho = arquivo({ ...TELA_E_API, demonstracao: DEMONSTRACAO });
    expect(() => lerReceita({ arquivo: caminho })).toThrow(/"demonstracao".*arquivo à parte/);
  });

  it('recusa a demonstração inválida citando o campo, e nunca a senha', () => {
    const usuarios = [{ perfil: 'P', senha: 'segredo-inventado' }];
    recusar({ ...TELA_E_API, demonstracao: { ...DEMONSTRACAO, usuarios } }, 'demonstracao.usuarios[0].usuario', /^(?!.*segredo-inventado)/);
    recusar({ ...TELA_E_API, demonstracao: 'x' }, 'demonstracao.entrar');
  });

  // A imagem é um argumento do `incus launch`, que roda na workstation.
  it.each(['--config=security.privileged=true', '-c', 'local:api-base-x', 'api-base-x', 'images:', 'images:--x', 'images:ubuntu 24', 'outra:ubuntu/24.04', 'images:ubuntu/24.04\n'])(
    'recusa a imagem base %j', (imagemBase) => recusar({ ...TELA_E_API, imagemBase }, 'imagemBase', /images:/));

  it.each(['entrar', 'http://outro.invalid/', '/a b', '/a\r\nX: 1', `/${'a'.repeat(500)}`])('recusa a prontidão no caminho %j', (caminho) => {
    recusar({ ...TELA_E_API, prontidao: { ...TELA_E_API.prontidao, caminho } }, 'prontidao.caminho');
  });

  it('recusa textos com caractere nulo, ou longos demais, e uma espera de mais de 15 minutos', () => {
    recusar({ ...TELA_E_API, comando: 'a\0b' }, 'comando');
    recusar({ ...TELA_E_API, servicos: ['x'.repeat(10_001)] }, 'servicos');
    recusar({ ...TELA_E_API, variaveis: { A: 'a\0' } }, 'variaveis.A');
    recusar({ ...TELA_E_API, prontidao: { ...TELA_E_API.prontidao, limiteSegundos: 901 } }, 'prontidao.limiteSegundos', /900/);
  });

  it('limita quantos comandos, variáveis e usuários há, e o tamanho deles e do todo', () => {
    const cheia = {
      ...TELA_E_API, preparo: Array(50).fill('a'), servicos: Array(50).fill('a'), aquecimento: Array(50).fill('a'),
      variaveis: Object.fromEntries(Array.from({ length: 100 }, (_, i) => [`V${i}`, 'a'])),
      demonstracao: { ...DEMONSTRACAO, usuarios: Array(100).fill(DEMONSTRACAO.usuarios[0]) },
    };
    expect(lerReceita({ dados: cheia })).toEqual(cheia);
    for (const campo of ['preparo', 'servicos', 'aquecimento']) recusar({ ...cheia, [campo]: Array(51).fill('a') }, campo, /50/);
    recusar({ ...cheia, variaveis: { ...cheia.variaveis, MAIS: 'a' } }, 'variaveis', /100/);
    const comUsuarios = (usuarios: object[]) => ({ ...cheia, demonstracao: { ...DEMONSTRACAO, usuarios } });
    const [usuario] = DEMONSTRACAO.usuarios;
    recusar(comUsuarios(Array(101).fill(usuario)), 'demonstracao.usuarios');
    for (const campo of ['perfil', 'usuario', 'senha']) {
      recusar(comUsuarios([{ ...usuario, [campo]: 'x'.repeat(1001) }]), `demonstracao.usuarios[0].${campo}`);
    }
    recusar(comUsuarios([{ ...usuario, senha: 'a\0' }]), 'demonstracao.usuarios[0].senha');
    recusar({ ...cheia, demonstracao: { ...DEMONSTRACAO, entrar: { ...DEMONSTRACAO.entrar, botao: 'x'.repeat(1001) } } }, 'demonstracao.entrar.botao');
    expect(() => lerReceita({ dados: { ...cheia, preparo: Array(50).fill('x'.repeat(10_000)), servicos: Array(5).fill('x'.repeat(10_000)) } }))
      .toThrow('A receita passa de 500 KB.');
  });

  it('recusa a variável que o shell não deixa mudar, ou que é da plataforma, e o valor que o systemd ignoraria', () => {
    for (const nome of ['UID', 'EUID', 'PPID', 'SHELLOPTS', 'BASHOPTS', 'BASH_VERSINFO', 'COMMIT_ANTERIOR', 'DEMONSTRACAO_SENHA_1']) {
      recusar({ ...TELA_E_API, variaveis: { [nome]: 'x' } }, `variaveis.${nome}`, /outro nome/);
    }
    for (const valor of ['a\nb', 'a\rb', 'a\u0007']) recusar({ ...TELA_E_API, variaveis: { A: valor } }, 'variaveis.A');
    const variaveis = { PATH: '/opt/x/bin:/usr/bin', NODE_OPTIONS: '--max-old-space-size=512', HOME: '/home/sala', A: 'com\ttabulação', MEU_UID: '1' };
    expect(lerReceita({ dados: { ...TELA_E_API, variaveis } }).variaveis).toEqual(variaveis);
  });
});
