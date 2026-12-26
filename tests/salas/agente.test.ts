import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { lerConfiguracao } from '../../agente/src/configuracao.ts';
import { executarProcesso } from '../../src/comando.js';
import type { Projeto } from '../../src/projetos/projetos.js';
import type { Receita } from '../../src/receita.js';
import { AJUSTE, DEMONSTRACAO, TELA_E_API } from '../apoio/receitas-de-exemplo.js';
import {
  empacotarAgente, escaparParaEnvironmentFile, INSTALACAO_DO_AGENTE, montarAmbienteDoAgente, montarAmbienteDoPreparo,
} from '../../src/salas/agente.js';

let pasta: string;
beforeEach(() => { pasta = mkdtempSync(join(tmpdir(), 'api-agente-')); });
afterEach(() => rmSync(pasta, { recursive: true, force: true }));

// Entre aspas duplas, o systemd segue as regras do shell POSIX, sem expandir nada: serve o shell para conferir.
async function lerComoShell(conteudo: string): Promise<NodeJS.ProcessEnv> {
  const arquivo = join(pasta, 'x.env');
  writeFileSync(arquivo, conteudo);
  const { saida, erro } = await executarProcesso('env', ['-i', 'sh', '-c', `set -a; . '${arquivo}'; exec /usr/bin/env -0`]);
  expect(erro).toBe('');
  return Object.fromEntries(saida.split('\0').filter(Boolean).map((par) => {
    const igual = par.indexOf('=');
    return [par.slice(0, igual), par.slice(igual + 1)];
  }));
}

describe('escaparParaEnvironmentFile', () => {
  it.each([
    ['', '""'],
    ['simples', '"simples"'],
    ['a "b" c', '"a \\"b\\" c"'],
    ['\\.css$', '"\\\\.css\\$"'],
    ['`x` \'y\' #z;', '"\\`x\\` \'y\' #z;"'],
  ])('%j vira %s', (valor, esperado) => {
    expect(escaparParaEnvironmentFile(valor)).toBe(esperado);
  });

  it('o valor volta igual, com aspas, barras, $, crases, espaços nas pontas e quebras de linha', async () => {
    const valores = {
      A: '  \\"$HOME" `id` $(id) \\\\ \\$ \\n \'aspas\' ',
      B: 'fim com barra\\',
      C: 'linha um\\\n  linha dois\n',
      D: JSON.stringify({ expressao: '\\.razor\\.css$|"x"', comando: `m=$(ls | sed 's#^\\(.*\\)$#\\1#')`, nome: 'ação' }),
    };
    const conteudo = Object.entries(valores).map(([nome, v]) => `${nome}=${escaparParaEnvironmentFile(v)}\n`).join('');
    expect(await lerComoShell(conteudo)).toMatchObject(valores);
  });

  it('recusa o caractere nulo sem mostrar o valor', () => {
    expect(() => escaparParaEnvironmentFile('segredo\0')).toThrow(/^(?!.*segredo)/);
  });
});

describe('montarAmbienteDoAgente', () => {
  it('o serviço lê o que a plataforma escreveu', async () => {
    const projeto = { modelo: 'claude-opus-5-6' } as Projeto;
    const receita = {
      variaveis: { DOTNET_NOLOGO: '1', ASPNETCORE_URLS: 'http://0.0.0.0:5133' },
      porta: 5133,
      prontidao: { caminho: '/entrar', status: 200, limiteSegundos: 600 },
      agente: {
        compilar: 'dotnet build "x"', reiniciarQuando: '\\.css$', desfazerBanco: 'm=$(ls) && echo "$m"', instrucoes: 'Use `ef`.',
        sinais: { percebida: 'p', aplicada: 'a', caiu: 'c' },
      },
    } as unknown as Receita;
    const ambiente = await lerComoShell(montarAmbienteDoAgente({ token: 'ab$1', projeto, receita }));
    expect(ambiente).toMatchObject({ PLAYWRIGHT_BROWSERS_PATH: '/srv/navegadores', HOME: '/home/sala', LANG: 'C.UTF-8' });
    expect(ambiente.PATH!.split(':')).toContain('/usr/local/bin');
    // A chave da Anthropic e o teto ficam na plataforma.
    for (const nome of ['ASPNETCORE_URLS', 'ANTHROPIC_API_KEY', 'API_AGENTE_TETO_USD']) expect(ambiente).not.toHaveProperty(nome);
    expect(lerConfiguracao(ambiente)).toMatchObject({
      token: 'ab$1', modelo: 'claude-opus-5-6', pastaDeDados: '/srv/agente-dados',
      receita: { ...receita.agente, porta: 5133, prontidao: { caminho: '/entrar', status: 200, limiteSegundos: 600 } },
      ambienteDoAgente: { DOTNET_NOLOGO: '1', HOME: '/home/sala', LANG: 'C.UTF-8' },
    });
  });
});

it('o modo de prova só vai para a VM quando pedido', () => {
  const dados = { token: 't', projeto: { modelo: 'm' }, receita: TELA_E_API };
  expect(montarAmbienteDoAgente(dados)).not.toContain('API_AGENTE_MODO');
  expect(montarAmbienteDoAgente({ ...dados, modo: 'prova' })).toContain('API_AGENTE_MODO="prova"\n');
});

it('o ambiente do preparo leva os segredos de teste e o que o projeto tem, sem receita; uma sala não pode pedi-lo', async () => {
  const texto = montarAmbienteDoPreparo({
    token: 't', projeto: { modelo: 'm', dadosFicticios: '/x/dados.sql' }, segredos: { SENHA_DO_PACOTE: 'valor "inventado" $1' },
  });
  const ambiente = await lerComoShell(texto);
  for (const nome of Object.keys(ambiente)) expect(nome).not.toMatch(/ANTHROPIC|GITHUB|RECEITA/);
  expect(texto).not.toContain('/x/dados.sql');
  expect(lerConfiguracao(ambiente)).toMatchObject({
    token: 't', modo: 'preparo', modelo: 'm', pastaDeDados: '/srv/agente-dados', preparo: { dadosFicticios: true, demonstracao: false },
    segredos: { SENHA_DO_PACOTE: 'valor "inventado" $1' },
  });
  const comUsuarios = montarAmbienteDoPreparo({ token: 't', projeto: { modelo: 'm' }, segredos: {}, demonstracao: true });
  expect(lerConfiguracao(await lerComoShell(comUsuarios))).toMatchObject({ preparo: { dadosFicticios: false, demonstracao: true } });
  // @ts-expect-error o modo de preparo não é um dos que uma sala pode ter
  montarAmbienteDoAgente({ token: 't', projeto: { modelo: 'm' }, receita: TELA_E_API, modo: 'preparo' });
});

it('o agente recebe os processos de apoio, e nunca o ajuste nem as senhas da demonstração', async () => {
  const receita = { ...TELA_E_API, ajuste: AJUSTE, demonstracao: DEMONSTRACAO };
  const texto = montarAmbienteDoAgente({ token: 't', projeto: { modelo: 'm' }, receita });
  expect(lerConfiguracao(await lerComoShell(texto))).toHaveProperty('receita', {
    ...TELA_E_API.agente, porta: 5173, prontidao: { caminho: '/', status: 200, limiteSegundos: 120 },
    apoio: [{ nome: 'api', porta: 3001, caminhos: ['/api', '/imagens'] }, { nome: 'fila', porta: 3002 }],
  });
  expect(texto).not.toMatch(/senha-de-mentira|diff --git/);
});

describe('instalação do agente', () => {
  it('o pacote leva só o código e as dependências declaradas', async () => {
    const pacote = join(pasta, 'agente.tar.gz');
    await empacotarAgente(executarProcesso, pacote);
    const { saida } = await executarProcesso('tar', ['-tzf', pacote]);
    const nomes = saida.trim().split('\n');
    expect(nomes).toEqual(expect.arrayContaining(['package.json', 'package-lock.json', 'src/principal.ts']));
    expect(nomes.filter((nome) => !/^(package(-lock)?\.json|src\/.*)$/.test(nome))).toEqual([]);
  });

  it('falha ao empacotar é dita', async () => {
    await expect(empacotarAgente(executarProcesso, join(pasta, 'nao/existe.tar.gz'))).rejects.toThrow('empacotar');
  });

  // Executa de verdade o que iria para a VM, com as pastas trocadas e sem mudar de dono.
  async function instalar(lockDaImagem: string) {
    const [srv, etc] = [join(pasta, 'srv'), join(pasta, 'etc')];
    const envio = join(srv, 'envio-do-agente');
    mkdirSync(join(srv, 'agente/src'), { recursive: true });
    mkdirSync(etc);
    mkdirSync(envio, { mode: 0o700 });
    writeFileSync(join(srv, 'agente/src/antigo.ts'), '');
    writeFileSync(join(srv, 'agente/package-lock.json'), lockDaImagem);
    const pacote = join(envio, 'agente.tar.gz');
    await empacotarAgente(executarProcesso, pacote);
    writeFileSync(join(envio, 'api-agente.env'), 'A="1"\n');
    chmodSync(join(envio, 'api-agente.env'), 0o644);
    const comando = INSTALACAO_DO_AGENTE
      .replaceAll('/srv/', `${srv}/`).replaceAll('/etc/', `${etc}/`).replaceAll('-o root -g root ', '');
    const resultado = await executarProcesso('bash', ['-c', comando]);
    expect(resultado).toMatchObject({ codigo: 0, erro: '' });
    expect(existsSync(join(srv, 'agente/src/antigo.ts'))).toBe(false);
    expect(statSync(join(srv, 'agente/src/principal.ts')).mode & 0o777).toBe(0o644);
    expect(readFileSync(join(etc, 'api-agente.env'), 'utf8')).toBe('A="1"\n');
    expect(statSync(join(etc, 'api-agente.env')).mode & 0o777).toBe(0o600);
    expect(existsSync(envio)).toBe(false);
    return resultado.saida;
  }

  it('troca a pasta inteira do serviço, protege o ambiente e não deixa sobras', async () => {
    expect(await instalar(readFileSync('agente/package-lock.json', 'utf8'))).toBe('');
  });

  it('diz quando as dependências da imagem são outras', async () => {
    expect(await instalar('{}')).toBe('dependencias-diferentes\n');
  });
});
