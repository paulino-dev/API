import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { executarProcesso } from '../src/comando.js';
import { lerReceita } from '../src/receita.js';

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
  expect(() => lerReceita(caminho)).toThrow(`"${campo}"`);
  expect(() => lerReceita(caminho)).toThrow(caminho);
}

afterEach(() => {
  for (const pasta of pastas.splice(0)) rmSync(pasta, { recursive: true, force: true });
});

describe('lerReceita', () => {
  it('lê a receita do primeiro projeto', () => {
    const r = lerReceita('receitas/atividades-juridicas.json');
    expect(r.porta).toBe(5133);
    expect(r.prontidao).toEqual({ caminho: '/conta/entrar', status: 200, limiteSegundos: 600 });
    expect(r.variaveis.ASPNETCORE_URLS).toBe('http://0.0.0.0:5133');
  });

  it('a espera pelo banco do primeiro projeto desiste em 120 s e mostra o registro dele', async () => {
    const espera = lerReceita('receitas/atividades-juridicas.json').servicos.find((c) => c.includes('pg_isready'))!;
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
    expect(lerReceita(arquivo(receita))).toEqual(receita);
    expect(lerReceita(arquivo(vazia))).toEqual(vazia);
  });

  it('as tecnologias são opcionais, com a versão também opcional', () => {
    const tecnologias = [{ nome: '.NET', versao: '10' }, { nome: 'Docker' }];
    expect(lerReceita(arquivo({ ...receita, tecnologias })).tecnologias).toEqual(tecnologias);
    expect(lerReceita(arquivo(receita))).not.toHaveProperty('tecnologias');
    const { tecnologias: doProjeto } = lerReceita('receitas/atividades-juridicas.json');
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

  it.each(['compilar', 'reiniciarQuando', 'desfazerBanco', 'instrucoes'])(
    'recusa a falta de agente.%s, citando o campo',
    (campo) => {
      recusa({ ...receita, agente: { ...receita.agente, [campo]: undefined } }, `agente.${campo}`);
      recusa({ ...receita, agente: { ...receita.agente, [campo]: '' } }, `agente.${campo}`);
    },
  );

  it('recusa agente.reiniciarQuando que não é expressão regular', () => {
    recusa({ ...receita, agente: { ...receita.agente, reiniciarQuando: '(' } }, 'agente.reiniciarQuando');
  });

  it('recusa a falta de agente.sinais', () => {
    recusa({ ...receita, agente: { ...receita.agente, sinais: undefined } }, 'agente.sinais');
  });

  it.each(['percebida', 'aplicada', 'caiu'])('recusa agente.sinais.%s ausente ou inválido, citando o campo', (campo) => {
    for (const valor of [undefined, '', 1, '(']) {
      const sinais = { ...receita.agente.sinais, [campo]: valor };
      recusa({ ...receita, agente: { ...receita.agente, sinais } }, `agente.sinais.${campo}`);
    }
  });

  it('o primeiro projeto reinicia com migration e com estilo isolado de componente', () => {
    const reiniciarQuando = new RegExp(lerReceita('receitas/atividades-juridicas.json').agente.reiniciarQuando);
    expect(['a/Migrations/1.cs', 'a/Tela.razor.css', 'a/Tela.razor', 'a/app.css'].map((c) => reiniciarQuando.test(c)))
      .toEqual([true, true, false, false]);
  });

  it('o banco do primeiro projeto volta à última migration do commit anterior, com a conexão do arquivo', async () => {
    const { desfazerBanco } = lerReceita('receitas/atividades-juridicas.json').agente;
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
    expect(() => lerReceita(ausente)).toThrow(`Não foi possível ler o arquivo da receita: ${ausente}`);
    const invalida = arquivo('{ "porta": ');
    expect(() => lerReceita(invalida)).toThrow(`O arquivo da receita não é um JSON válido: ${invalida}`);
    const lista = arquivo('[]');
    expect(() => lerReceita(lista)).toThrow(`O arquivo da receita deve conter um objeto JSON: ${lista}`);
  });
});

describe('aplicarDados', () => {
  it('é opcional', () => {
    expect(lerReceita(arquivo(receita))).not.toHaveProperty('aplicarDados');
    expect(lerReceita(arquivo({ ...receita, aplicarDados: 'aplicar' })).aplicarDados).toBe('aplicar');
  });

  it.each(['', 4, null])('recusa %j', (valor) => recusa({ ...receita, aplicarDados: valor }, 'aplicarDados'));

  it('a receita do projeto aplica o script em /srv/dados-ficticios.sql, parando no primeiro erro', () => {
    const { aplicarDados } = lerReceita('receitas/atividades-juridicas.json');
    expect(aplicarDados).toContain('ON_ERROR_STOP=1');
    expect(aplicarDados).toContain('< /srv/dados-ficticios.sql');
  });
});
