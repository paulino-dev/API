import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { executar as executarNoShell } from '../../agente/src/aplicacao.ts';
import { Publicador } from '../../agente/src/publicacao.ts';
import { executarProcesso } from '../../src/comando.js';
import type { Resultado } from '../../src/comando.js';
import type { Receita } from '../../src/receita.js';
import {
  COMANDO_DE_ATUALIZACAO,
  COMANDO_DO_AJUSTE,
  construirImagemBase,
  nomeDaImagemBase,
  PREPARO_COMUM,
  projetoDaImagemPronta,
  SNAPSHOT_PRONTO,
} from '../../src/salas/imagem-base.js';
import { montarAmbienteDaAplicacao } from '../../src/salas/ambiente-da-aplicacao.js';
import { ClienteIncus, ErroDoIncus } from '../../src/salas/incus.js';
import { AJUSTE } from '../apoio/receitas-de-exemplo.js';
import { CONSULTA, executorFalso, listagem, sucesso } from '../apoio/executor-falso.js';

const receita: Receita = {
  imagemBase: 'images:ubuntu/24.04',
  preparo: ['apt-get update', 'instalar-sdk', 'baixar-banco'],
  variaveis: {},
  servicos: [],
  comando: 'subir',
  porta: 5133,
  prontidao: { caminho: '/', status: 200, limiteSegundos: 60 },
  aquecimento: ['compilar', 'restaurar'],
  agente: {
    compilar: 'compilar', reiniciarQuando: 'x', desfazerBanco: 'voltar', instrucoes: 'siga',
    sinais: { percebida: 'p', aplicada: 'a', caiu: 'c' },
  },
};

const LIMPEZA = 'apt-get clean && truncate -s 0 /etc/machine-id && rm -f /var/lib/dbus/machine-id';
const REGISTRO_EM_MEMORIA =
  'mkdir -p /etc/systemd/journald.conf.d && ' +
  "printf '%s\\n' '[Journal]' 'Storage=volatile' 'RuntimeMaxUse=64M' 'RateLimitIntervalSec=0' " +
  '> /etc/systemd/journald.conf.d/sala.conf';
const semInstancias = listagem([]);
// A em uso e o que sobrou de uma construção interrompida.
const comSobra = listagem([
  { name: 'api-base-x', status: 'Stopped', config: {}, state: null },
  { name: 'api-nova-x', status: 'Stopped', config: { 'user.api.imagem': 'antiga' }, state: null },
]);

function comoRoot(comando: string): string[] {
  return ['exec', 'api-nova-x', '--', 'bash', '-lc', comando];
}

const ATE_O_AGENTE = [
  ['launch', 'images:ubuntu/24.04', 'api-nova-x', '--vm', '--profile', 'api-sala', '--config', expect.stringMatching(/^user\.api\.imagem=[0-9a-f]{16}$/),
    ...['type=nic', 'network=apibr0', 'name=eth0', 'security.port_isolation=true', 'security.mac_filtering=true', 'security.ipv4_filtering=true']
    .flatMap((chave) => ['--device', `eth0,${chave}`])],
  ['exec', 'api-nova-x', '--', 'true'],
];

const comAmbiente = (comando: string) => `set -a; . /etc/api-app.env || exit 1; set +a\n${comando}`;
const AMBIENTE_ENVIADO = '<ambiente>'; // o caminho, temporário, muda a cada vez

// O pacote local só existe durante o teste.
let pasta: string;
let pacote: string;
const obterCodigo = async () => ({ arquivoTar: pacote, commit: 'abc' });
let pacoteDoAgente: string;
const empacotarAgente = async (destino: string) => {
  pacoteDoAgente = destino;
  writeFileSync(destino, 'agente');
};

beforeEach(() => {
  pasta = mkdtempSync(join(tmpdir(), 'api-imagem-'));
  pacote = join(pasta, 'x.tar.gz');
  writeFileSync(pacote, 'pacote');
});
afterEach(() => rmSync(pasta, { recursive: true, force: true }));

const sequencia = () => [
  CONSULTA,
  ...ATE_O_AGENTE,
  ...PREPARO_COMUM.map(comoRoot),
  comoRoot('apt-get update'),
  comoRoot('instalar-sdk'),
  comoRoot('baixar-banco'),
  comoRoot('install -d -o sala -g sala /srv/projeto /srv/rascunho'),
  ['file', 'push', pacote, 'api-nova-x/tmp/projeto.tar.gz'],
  comoRoot('tar -xzf /tmp/projeto.tar.gz -C /srv && chown -R sala:sala /srv/projeto && rm /tmp/projeto.tar.gz'),
  comoSala('git -C /srv/projeto worktree add -q -b rascunho /srv/rascunho'),
  comoRoot('rm -rf /srv/envio-do-ambiente && install -d -m 700 -o root -g root /srv/envio-do-ambiente'),
  ['file', 'push', AMBIENTE_ENVIADO, 'api-nova-x/srv/envio-do-ambiente/api-app.env'],
  comoRoot('install -m 600 -o sala -g sala /srv/envio-do-ambiente/api-app.env /etc/api-app.env && rm -rf /srv/envio-do-ambiente'),
  comoSala(comAmbiente('compilar')),
  comoSala(comAmbiente('restaurar')),
  comoRoot('rm -f /etc/api-app.env'),
  comoRoot('rm -rf /srv/agente && install -d -m 755 -o root -g root /srv/agente'),
  ['file', 'push', pacoteDoAgente, 'api-nova-x/srv/agente/agente.tar.gz'],
  noAgente('tar -xzf agente.tar.gz --no-same-owner && rm agente.tar.gz'),
  noAgente('PATH=/usr/local/node/bin:$PATH npm ci --omit=dev'),
  noAgente(
    'PATH=/usr/local/node/bin:$PATH PLAYWRIGHT_BROWSERS_PATH=/srv/navegadores node node_modules/playwright-core/cli.js install --with-deps --only-shell chromium',
  ),
  comoRoot('chmod -R u=rwX,go=rX /srv/agente /srv/navegadores && install -d -m 700 -o sala -g sala /srv/agente-dados'),
  comoRoot(REGISTRO_EM_MEMORIA),
  comoRoot(LIMPEZA),
  ['stop', 'api-nova-x', '--timeout', '60'],
  ['config', 'device', 'remove', 'api-nova-x', 'eth0'],
  ['snapshot', 'create', 'api-nova-x', 'pronta'],
];

const noAgente = (comando: string) => ['exec', 'api-nova-x', '--cwd', '/srv/agente', '--', 'bash', '-lc', comando];
const comoSala = (comando: string) => [
  'exec', 'api-nova-x', '--cwd', '/srv/projeto', '--env', 'HOME=/home/sala', '--',
  'setpriv', '--reuid', '1500', '--regid', '1500', '--init-groups', 'bash', '-lc', comando,
];

function argumentosDe(chamadas: { argumentos: string[] }[]): string[][] {
  return chamadas.map(({ argumentos }) => (
    argumentos[3]?.endsWith('/api-app.env') ? argumentos.with(2, AMBIENTE_ENVIADO) : argumentos
  ));
}

// Sucesso até a chamada de `posicao` (a partir de 0), que devolve `falha`.
function falhandoEm(posicao: number, falha: Resultado) {
  return executorFalso(semInstancias, ...Array<Resultado>(posicao - 1).fill(sucesso), falha);
}

async function erroDe(promessa: Promise<unknown>): Promise<ErroDoIncus> {
  const erro = await promessa.then(
    () => undefined,
    (motivo: unknown) => motivo,
  );
  expect(erro).toBeInstanceOf(ErroDoIncus);
  return erro as ErroDoIncus;
}

describe('imagem base', () => {
  it('tem o nome e o snapshot que as salas clonam', () => {
    expect(nomeDaImagemBase('x')).toBe('api-base-x');
    expect(SNAPSHOT_PRONTO).toBe('pronta');
  });

  it('executa a sequência completa, nesta ordem', async () => {
    const { cliente, chamadas } = executorFalso(semInstancias, sucesso);
    await construirImagemBase(cliente, 'x', receita, obterCodigo, empacotarAgente);
    expect(argumentosDe(chamadas)).toEqual(sequencia());
  });

  it('os segredos de teste chegam ao aquecimento por arquivo, que não fica na imagem', async () => {
    const enviados: string[] = [];
    const cliente = new ClienteIncus(async (_programa, argumentos) => {
      if (argumentos[3]?.endsWith('/api-app.env')) enviados.push(readFileSync(argumentos[2]!, 'utf8'));
      expect(argumentos.join(' ')).not.toContain('inventada');
      return argumentos[0] === 'query' ? semInstancias : sucesso;
    });
    await construirImagemBase(cliente, 'x', receita, obterCodigo, empacotarAgente, undefined, { SENHA: 'senha-inventada' });
    expect(enviados).toEqual([montarAmbienteDaAplicacao(receita, { SENHA: 'senha-inventada' })]);
  });

  it('as senhas da demonstração chegam só ao aquecimento, por outro arquivo, que também não fica', async () => {
    const enviados: Record<string, string> = {};
    const comandos: string[] = [];
    const cliente = new ClienteIncus(async (_programa, argumentos) => {
      if (argumentos[0] === 'file') enviados[argumentos[3]!] = argumentos[3]!.includes('ambiente') ? readFileSync(argumentos[2]!, 'utf8') : '';
      comandos.push(argumentos.at(-1)!);
      return argumentos[0] === 'query' ? semInstancias : sucesso;
    });
    await construirImagemBase(cliente, 'x', receita, obterCodigo, empacotarAgente, undefined, {}, ['Senha#1', 'outra']);
    expect(enviados['api-nova-x/srv/envio-do-ambiente/api-montagem.env']).toMatch(/DEMONSTRACAO_SENHA_1="Senha#1"\nDEMONSTRACAO_SENHA_2="outra"\n$/);
    expect(enviados['api-nova-x/srv/envio-do-ambiente/api-app.env']).not.toContain('Senha#1');
    expect(comandos).toContain('set -a; . /etc/api-montagem.env || exit 1; set +a\ncompilar');
    expect(comandos).toContain('rm -f /etc/api-app.env /etc/api-montagem.env');
    expect(comandos.join('\n')).not.toContain('Senha#1');
  });

  it('remove antes a candidata que sobrou, e não toca na imagem em uso', async () => {
    const { cliente, chamadas } = executorFalso(comSobra, sucesso);
    await construirImagemBase(cliente, 'x', receita, obterCodigo, empacotarAgente);
    const [listar, ...resto] = sequencia();
    expect(argumentosDe(chamadas)).toEqual([listar, ['delete', 'api-nova-x', '--force'], ...resto]);
  });

  it('não toca numa VM com o nome da candidata que não seja da plataforma', async () => {
    const { cliente, chamadas } = executorFalso(listagem([{ name: 'api-nova-x', status: 'Stopped', config: {}, state: null }]), sucesso);
    await expect(construirImagemBase(cliente, 'x', receita, obterCodigo, empacotarAgente)).rejects.toThrow(/api-nova-x.*não foi criada pela plataforma/);
    expect(chamadas).toHaveLength(1);
  });

  it('devolve a versão com que a candidata foi marcada, diferente a cada construção', async () => {
    const versoes = [];
    for (let vez = 0; vez < 2; vez++) {
      const { cliente, chamadas } = executorFalso(semInstancias, sucesso);
      versoes.push(await construirImagemBase(cliente, 'x', receita, obterCodigo, empacotarAgente));
      expect(chamadas[1]!.argumentos).toContain(`user.api.imagem=${versoes[vez]}`);
    }
    expect(versoes[0]).not.toBe(versoes[1]);
  });

  it('ao desistir, não espera o comando que está rodando nem começa outro, e o pacote do código não sobra', async () => {
    const desistencia = new AbortController();
    const feitas: string[][] = [];
    const cliente = new ClienteIncus(async (_programa, argumentos) => {
      feitas.push(argumentos);
      if (argumentos[0] === 'query') return semInstancias;
      if (argumentos.at(-1) === 'instalar-sdk') return new Promise(() => {});
      return sucesso;
    });
    const construcao = construirImagemBase(cliente, 'x', receita, obterCodigo, empacotarAgente, undefined, {}, [], desistencia.signal);
    await vi.waitFor(() => expect(feitas.at(-1)!.at(-1)).toBe('instalar-sdk'));
    desistencia.abort(new Error('parou'));
    await expect(construcao).rejects.toThrow('parou');
    expect(feitas.at(-1)!.at(-1)).toBe('instalar-sdk');
  });

  it('ao desistir enquanto obtém o código, apaga o pacote que chegar depois', async () => {
    const desistencia = new AbortController();
    const codigo = Promise.withResolvers<{ arquivoTar: string; commit: string }>();
    const pedido = vi.fn(() => codigo.promise);
    const { cliente } = executorFalso(semInstancias, sucesso);
    const construcao = construirImagemBase(cliente, 'x', receita, pedido, empacotarAgente, undefined, {}, [], desistencia.signal);
    await vi.waitFor(() => expect(pedido).toHaveBeenCalled());
    desistencia.abort(new Error('parou'));
    await expect(construcao).rejects.toThrow('parou');
    codigo.resolve({ arquivoTar: pacote, commit: 'abc' });
    await vi.waitFor(() => expect(existsSync(pacote)).toBe(false));
  });

  it('o serviço que segura o desligamento não prende a construção: a VM é parada à força', async () => {
    const presa = (parada: boolean) => listagem([{ name: 'api-nova-x', status: parada ? 'Stopped' : 'Running', config: { 'user.api.imagem': 'v' }, state: null }]);
    let forcada = false;
    const paradas: string[][] = [];
    const executor = async (_programa: string, argumentos: string[]): Promise<Resultado> => {
      if (argumentos[0] === 'query') return paradas.length === 0 ? semInstancias : presa(forcada);
      if (argumentos[0] !== 'stop') return sucesso;
      paradas.push(argumentos);
      if (!argumentos.includes('--force')) return { codigo: 1, saida: '', erro: 'Error: Failed shutting down instance' };
      forcada = obedece;
      return sucesso;
    };
    let obedece = true;
    const construir = () => construirImagemBase(new ClienteIncus(executor), 'x', receita, async () => ({ arquivoTar: '/nao/existe', commit: 'c' }), async () => {});
    await construir();
    expect(paradas).toEqual([['stop', 'api-nova-x', '--timeout', '60'], ['stop', 'api-nova-x', '--force']]);
    [obedece, forcada] = [false, false];
    paradas.length = 0;
    await expect(construir()).rejects.toThrow(/Failed shutting down/);
  });

  it('a imagem é listada como pronta também durante os segundos da troca', () => {
    const ler = (nome: string, status = 'Stopped', config: Record<string, string> | null = {}) => projetoDaImagemPronta({ nome, status, config });
    expect(ler('api-base-x')).toBe('x');
    expect(ler('api-velha-x')).toBe('x');
    for (const fora of [ler('api-nova-x'), ler('api-base-x', 'Running'), ler('api-base-x', 'Stopped', null)]) expect(fora).toBeUndefined();
  });

  it('para no primeiro comando de preparo que falha e lança com o comando e a saída de erro', async () => {
    const falha: Resultado = { codigo: 100, saida: 'Lendo listas', erro: 'E: pacote não encontrado\n' };
    const { cliente, chamadas } = falhandoEm(10, falha);
    const erro = await erroDe(construirImagemBase(cliente, 'x', receita, obterCodigo, empacotarAgente));
    expect(erro.message).toContain('instalar-sdk');
    expect(erro.message).toContain('E: pacote não encontrado');
    expect(erro.message).not.toContain('Lendo listas');
    expect(erro.resultado).toBe(falha);
    expect(argumentosDe(chamadas)).toEqual(sequencia().slice(0, 11));
  });

  it('usa o fim da saída padrão quando a saída de erro está vazia', async () => {
    const linhas = Array.from({ length: 100 }, (_, i) => `linha ${i + 1}`);
    const { cliente } = falhandoEm(10, { codigo: 1, saida: `${linhas.join('\n')}\n`, erro: ' \n' });
    const erro = await erroDe(construirImagemBase(cliente, 'x', receita, obterCodigo, empacotarAgente));
    expect(erro.message).toContain('linha 81\n');
    expect(erro.message).toContain('linha 100');
    expect(erro.message).not.toContain('linha 80\n');
  });

  it('informa o código quando o comando não escreve nada', async () => {
    const { cliente } = falhandoEm(10, { codigo: 9, saida: '', erro: '' });
    const erro = await erroDe(construirImagemBase(cliente, 'x', receita, obterCodigo, empacotarAgente));
    expect(erro.message).toContain('código 9');
  });

  it.each([
    ['o useradd', 3, 'useradd'],
    ['o Node do agente', 5, 'nodejs.org'],
    ['o preparo', 10, 'instalar-sdk'],
    ['a extração', 14, 'tar -xzf'],
    ['o worktree', 15, 'worktree add'],
    ['o aquecimento', 19, 'compilar'],
    ['o npm ci do agente', 25, 'npm ci'],
    ['o navegador', 26, 'install --with-deps'],
    ['a configuração do registro', 28, 'journald'],
    ['a limpeza', 29, LIMPEZA],
  ])('não cria o snapshot quando %s falha', async (_caso, posicao, comando) => {
    const { cliente, chamadas } = falhandoEm(posicao, { codigo: 1, saida: '', erro: 'quebrou' });
    const erro = await erroDe(construirImagemBase(cliente, 'x', receita, obterCodigo, empacotarAgente));
    expect(erro.message).toContain(comando);
    expect(argumentosDe(chamadas)).toEqual(sequencia().slice(0, posicao + 1));
  });

  it('avisa antes de cada etapa e ao terminar', async () => {
    const { cliente, chamadas } = executorFalso(comSobra, sucesso);
    const avisos: [number, string][] = [];
    await construirImagemBase(cliente, 'x', receita, obterCodigo, empacotarAgente, (mensagem) => avisos.push([chamadas.length, mensagem]));
    // O número é o de chamadas ao Incus já feitas quando o aviso chega.
    expect(avisos).toEqual([
      [1, 'removendo o que sobrou de uma construção interrompida'],
      [2, 'criando a máquina de teste'],
      [3, 'esperando a máquina de teste ligar'],
      ...PREPARO_COMUM.map((_, i) => [4 + i, `preparando a máquina de teste, ${i + 1} de 6`]),
      [10, 'instalando o que a aplicação precisa, 1 de 3'],
      [11, 'instalando o que a aplicação precisa, 2 de 3'],
      [12, 'instalando o que a aplicação precisa, 3 de 3'],
      [13, 'preparando as pastas do código'],
      [14, 'obtendo o código'],
      [14, 'enviando o código'],
      [16, 'guardando o ponto de partida do código'],
      [17, 'enviando as configurações da aplicação'],
      [20, 'adiantando o que a aplicação faz ao ligar, 1 de 2'],
      [21, 'adiantando o que a aplicação faz ao ligar, 2 de 2'],
      [23, 'instalando o serviço do agente'],
      [26, 'instalando as dependências do agente'],
      [27, 'instalando o navegador do agente'],
      [29, 'configurando o registro da máquina de teste'],
      [30, 'limpando a máquina de teste'],
      [31, 'desligando a máquina de teste'],
      [33, 'guardando a versão nova'],
      [34, 'versão nova montada'],
    ]);
  });

  it.each([
    ['o envio', 13],
    ['a extração', 14],
    ['o aquecimento', 19],
  ])('apaga o pacote local quando %s falha', async (_caso, posicao) => {
    const { cliente } = falhandoEm(posicao, { codigo: 1, saida: '', erro: 'quebrou' });
    await erroDe(construirImagemBase(cliente, 'x', receita, obterCodigo, empacotarAgente));
    expect(existsSync(pacote)).toBe(false);
  });

  it('o ajuste entra antes do rascunho e do aquecimento, e o arquivo dele não fica na imagem', async () => {
    const { cliente, chamadas } = executorFalso(semInstancias, sucesso);
    await construirImagemBase(cliente, 'x', { ...receita, ajuste: AJUSTE }, obterCodigo, empacotarAgente);
    const feitas = argumentosDe(chamadas);
    const onde = feitas.findIndex((argumentos) => argumentos[3] === 'api-nova-x/srv/ajuste.patch');
    expect(feitas.slice(onde - 1, onde + 4).map((argumentos) => argumentos.at(-1))).toEqual([
      expect.stringContaining('tar -xzf /tmp/projeto.tar.gz'), 'api-nova-x/srv/ajuste.patch', COMANDO_DO_AJUSTE, 'rm -f /srv/ajuste.patch',
      expect.stringContaining('worktree add'),
    ]);
    expect(feitas[onde + 1]).toEqual(comoSala(COMANDO_DO_AJUSTE));
  });

  it('o ajuste que não se aplica impede a imagem, com o motivo', async () => {
    const cliente = new ClienteIncus(async (_programa, argumentos) => {
      if (argumentos[0] === 'query') return semInstancias;
      return argumentos.at(-1) === COMANDO_DO_AJUSTE ? { codigo: 1, saida: '', erro: 'error: patch failed: porta.txt:1\najuste-nao-se-aplica\n' } : sucesso;
    });
    await expect(construirImagemBase(cliente, 'x', { ...receita, ajuste: AJUSTE }, obterCodigo, empacotarAgente))
      .rejects.toThrow(/^O ajuste .*não se aplica mais.*\nerror: patch failed: porta\.txt:1$/);
  });

  it('o ajuste que muda atalhos impede a imagem, e o motivo diz o que fazer', async () => {
    const cliente = new ClienteIncus(async (_programa, argumentos) => {
      if (argumentos[0] === 'query') return semInstancias;
      return argumentos.at(-1) === COMANDO_DO_AJUSTE ? { codigo: 1, saida: '', erro: 'ajuste-muda-atalho\n' } : sucesso;
    });
    await expect(construirImagemBase(cliente, 'x', { ...receita, ajuste: AJUSTE }, obterCodigo, empacotarAgente))
      .rejects.toThrow(/^O ajuste .* muda atalhos \(links simbólicos\) ou submódulos, .*\. Prepare o projeto de novo\.$/);
  });

  it('apaga o pacote local ao terminar', async () => {
    const { cliente } = executorFalso(semInstancias, sucesso);
    await construirImagemBase(cliente, 'x', receita, obterCodigo, empacotarAgente);
    expect(existsSync(pacote)).toBe(false);
    expect(existsSync(pacoteDoAgente)).toBe(false);
  });
});

describe('PREPARO_COMUM', () => {
  it('o Node baixado é conferido com a soma que está no código', async () => {
    const [bin, conteudo] = [join(pasta, 'bin'), join(pasta, 'x')];
    mkdirSync(bin);
    writeFileSync(join(bin, 'curl'), '#!/bin/sh\nfor nome in "$@"; do :; done; echo adulterado > "${nome##*/}"\n', { mode: 0o755 });
    const comando = PREPARO_COMUM.find((c) => c.includes('nodejs.org'))!.replaceAll('/usr/local/', `${conteudo}/`);
    expect(comando).toContain('e18f625c59096773a08eabc889e41a9b44a265478ca3ad36441b66f8216dde17');
    expect((await executarProcesso('bash', ['-c', `PATH=${bin}:$PATH\n${comando}`])).codigo).not.toBe(0);
    expect(existsSync(conteudo)).toBe(false);
  });

  it('numa VM em que já rodou, não baixa nem cria nada de novo', async () => {
    const [bin, node] = [join(pasta, 'bin'), join(pasta, 'local/node/bin')];
    for (const caminho of [bin, node, join(pasta, 'etc/sudoers.d')]) mkdirSync(caminho, { recursive: true });
    const programa = (caminho: string, corpo: string) => writeFileSync(caminho, `#!/bin/sh\n${corpo}\n`, { mode: 0o755 });
    programa(join(node, 'node'), 'echo v24.24.0');
    programa(join(bin, 'id'), 'exit 0');
    for (const nome of ['useradd', 'curl']) programa(join(bin, nome), `echo "${nome} de novo" >&2; exit 1`);
    for (const nome of ['apt-get', 'usermod', 'visudo', 'git']) programa(join(bin, nome), 'exit 0');
    for (let vez = 0; vez < 2; vez++) {
      for (const comando of PREPARO_COMUM) {
        const local = comando.replaceAll('/usr/local/', `${pasta}/local/`).replaceAll('/etc/', `${pasta}/etc/`);
        const resultado = await executarProcesso('bash', ['-c', `PATH=${bin}:$PATH\n${local}`]);
        expect(resultado, comando).toMatchObject({ codigo: 0, erro: '' });
      }
    }
    const regra = join(pasta, 'etc/sudoers.d/api-app');
    expect(readFileSync(regra, 'utf8')).toBe('sala ALL=(root) NOPASSWD: /usr/bin/systemctl restart api-app\n');
    expect(statSync(regra).mode & 0o777).toBe(0o440);
  });
});

describe('COMANDO_DE_ATUALIZACAO, com git de verdade', () => {
  // As configurações pessoais do git não podem influir nos testes.
  beforeEach(() => void vi.stubEnv('GIT_CONFIG_GLOBAL', '/dev/null'));
  afterEach(() => void vi.unstubAllEnvs());

  const ANTIGA = new Date('2020-01-01T00:00:00Z');

  async function executar(programa: string, argumentos: string[]): Promise<string> {
    const resultado = await executarProcesso(programa, argumentos);
    expect(resultado.erro).toBe('');
    expect(resultado.codigo).toBe(0);
    return resultado.saida.trim();
  }
  const git = (repositorio: string, ...argumentos: string[]) =>
    executar('git', [
      '-C', repositorio, '-c', 'user.name=teste', '-c', 'user.email=teste@exemplo.invalid', ...argumentos,
    ]);

  // Monta a origem, a imagem (como `construirImagemBase` monta) e a chegada do código novo.
  async function atualizar(mudarOrigem: (origem: string) => Promise<void>, ajuste?: string) {
    const origem = join(pasta, 'origem');
    const gravar = (nome: string, conteudo: string) => writeFileSync(join(origem, nome), conteudo);
    await executar('git', ['init', '-q', '-b', 'principal', origem]);
    gravar('.gitignore', 'obj/\n');
    gravar('igual.txt', 'igual');
    gravar('mudado.txt', 'antes');
    gravar('removido.txt', 'sai');
    gravar('porta.txt', '80\n');
    await git(origem, 'add', '.');
    await git(origem, 'commit', '-qm', 'um');

    const projeto = join(pasta, 'projeto');
    const rascunho = join(pasta, 'rascunho');
    await executar('git', ['clone', '-q', origem, projeto]);
    await git(projeto, 'remote', 'remove', 'origin');
    await git(projeto, 'worktree', 'add', '-q', '-b', 'rascunho', rascunho);
    for (const copia of [projeto, rascunho]) {
      mkdirSync(join(copia, 'obj'));
      writeFileSync(join(copia, 'obj/compilado'), 'x');
      writeFileSync(join(copia, 'sobra.txt'), 'x');
      // Data diferente da anotada no índice, como depois de extrair o pacote e copiar o disco.
      for (const nome of ['igual.txt', 'mudado.txt']) utimesSync(join(copia, nome), ANTIGA, ANTIGA);
    }

    await mudarOrigem(origem);
    const chegada = join(pasta, 'chegada/projeto');
    await executar('git', ['clone', '-q', '--no-local', origem, chegada]);
    const commit = await git(chegada, 'rev-parse', 'HEAD');
    if (ajuste) writeFileSync(join(pasta, 'ajuste.patch'), ajuste);
    const resultado = await executarProcesso('bash', ['-c', COMANDO_DE_ATUALIZACAO.replaceAll('/srv/', `${pasta}/`)]);
    return { projeto, rascunho, commit, resultado };
  }

  async function conferir({ projeto, rascunho, commit, resultado }: Awaited<ReturnType<typeof atualizar>>, inicio = commit) {
    expect(resultado).toMatchObject({ codigo: 0, erro: '' });
    for (const [copia, branch] of [[projeto, 'principal'], [rascunho, 'rascunho']] as const) {
      expect(await git(copia, 'rev-parse', 'HEAD')).toBe(inicio);
      expect(await git(copia, 'branch', '--show-current')).toBe(branch);
      expect(await git(copia, 'status', '--porcelain')).toBe('');
      expect(statSync(join(copia, 'igual.txt')).mtime).toEqual(ANTIGA);
      expect(statSync(join(copia, 'mudado.txt')).mtime).not.toEqual(ANTIGA);
      expect(readFileSync(join(copia, 'mudado.txt'), 'utf8')).toBe('depois');
      expect(existsSync(join(copia, 'removido.txt'))).toBe(false);
      expect(existsSync(join(copia, 'sobra.txt'))).toBe(false);
      expect(existsSync(join(copia, 'obj/compilado'))).toBe(true);
    }
    expect(await git(projeto, 'rev-parse', 'refs/sala/origem')).toBe(commit);
    expect(await git(projeto, 'rev-parse', 'refs/sala/inicio')).toBe(inicio);
  }

  async function mudar(origem: string) {
    writeFileSync(join(origem, 'mudado.txt'), 'depois');
    rmSync(join(origem, 'removido.txt'));
    await git(origem, 'add', '-A');
  }

  it('leva o projeto e o rascunho ao commit que chegou, mexendo só no que mudou', async () => {
    await conferir(
      await atualizar(async (origem) => {
        await mudar(origem);
        await git(origem, 'commit', '-qm', 'dois');
      }),
    );
  });

  it('funciona quando o commit da imagem não existe mais no repositório', async () => {
    await conferir(
      await atualizar(async (origem) => {
        await mudar(origem);
        await git(origem, 'commit', '-qm', 'reescrito', '--amend');
      }),
    );
  });

  const mudarECommitar = async (origem: string) => {
    await mudar(origem);
    await git(origem, 'commit', '-qm', 'dois');
  };

  it('o ajuste vira um commit só, no projeto e no rascunho, entre a origem e o início da sala', async () => {
    const sala = await atualizar(mudarECommitar, AJUSTE);
    const inicio = await git(sala.projeto, 'rev-parse', 'HEAD');
    await conferir(sala, inicio);
    expect(await git(sala.projeto, 'log', '-1', '--format=%s|%an|%P')).toBe(`Ajuste para rodar na sala|sala|${sala.commit}`);
    for (const copia of [sala.projeto, sala.rascunho]) expect(readFileSync(join(copia, 'porta.txt'), 'utf8')).toBe('8000\n');

    // O agente publica por cima dele, e o "desfazer" para nele.
    const publicador = new Publicador({
      projeto: sala.projeto, rascunho: sala.rascunho, receita: {}, responde: async () => true,
      executar: (comando, opcoes) => (/^(sudo )?systemctl/.test(comando) ? Promise.resolve({ codigo: 0, saida: 'active' }) : executarNoShell(comando, opcoes)),
    }, { acomodacaoMs: 0, intervaloMs: 1 });
    writeFileSync(join(sala.rascunho, 'novo.txt'), 'x');
    expect(await publicador.publicar('Novo')).toMatchObject({ situacao: 'publicada' });
    expect(await publicador.desfazer()).toMatchObject({ situacao: 'desfeita' });
    expect(await publicador.desfazer()).toEqual({ situacao: 'nada-a-desfazer' });
    expect(readFileSync(join(sala.projeto, 'porta.txt'), 'utf8')).toBe('8000\n');
  });

  it('na imagem, o projeto já fica com o ajuste, e só o arquivo dele ganha data nova', async () => {
    const { projeto } = await atualizar(mudarECommitar);
    writeFileSync(join(pasta, 'ajuste.patch'), AJUSTE);
    utimesSync(join(projeto, 'mudado.txt'), ANTIGA, ANTIGA);
    const resultado = await executarProcesso('bash', ['-c', COMANDO_DO_AJUSTE.replaceAll('/srv/', `${pasta}/`)]);
    expect(resultado).toMatchObject({ codigo: 0, erro: '' });
    expect(await git(projeto, 'log', '-1', '--format=%s')).toBe('Ajuste para rodar na sala');
    expect(await git(projeto, 'status', '--porcelain', '--untracked-files=no')).toBe('');
    expect(readFileSync(join(projeto, 'porta.txt'), 'utf8')).toBe('8000\n');
    expect(statSync(join(projeto, 'mudado.txt')).mtime).toEqual(ANTIGA);
  });

  const patch = (arquivo: string, linha = '+x') =>
    `diff --git a/${arquivo} b/${arquivo}\nnew file mode 100644\n--- /dev/null\n+++ b/${arquivo}\n@@ -0,0 +1 @@\n${linha}\n`;

  it('o ajuste que troca o destino de um atalho, sem dizer o modo, é recusado pelo resultado', async () => {
    const { projeto, resultado } = await atualizar(async (origem) => {
      symlinkSync('alvo', join(origem, 'atalho'));
      await mudarECommitar(origem);
    }, 'diff --git a/atalho b/atalho\n--- a/atalho\n+++ b/atalho\n@@ -1 +1 @@\n-alvo\n\\ No newline at end of file\n+/etc/passwd\n\\ No newline at end of file\n');
    expect(resultado.codigo).not.toBe(0);
    expect(resultado.erro).toContain('ajuste-muda-atalho');
    expect(readFileSync(join(projeto, 'mudado.txt'), 'utf8')).toBe('antes');
  });

  it.each([
    ['para outro conteúdo', AJUSTE.replace('-80', '-81'), 'porta.txt'],
    ['fora do projeto', patch('../fora.txt'), 'fora.txt'],
    ['de caminho absoluto', patch('/tmp/fora-da-sala.txt'), ''],
    ['dentro do .git', patch('.git/hooks/post-merge'), '.git/hooks'],
    ['dentro do .git, com outras maiúsculas', patch('.GIT/hooks/post-merge'), 'hooks'],
    ['por dentro de um atalho do projeto', patch('atalho/fora.txt'), 'atalho/fora.txt'],
    ['cortado', AJUSTE.slice(0, -6), ''],
  ])('o ajuste %s não muda nada, e a falha diz o motivo', async (_caso, ajuste, citado) => {
    mkdirSync(join(pasta, 'alvo'));
    const { projeto, rascunho, resultado } = await atualizar(async (origem) => {
      symlinkSync('../alvo', join(origem, 'atalho'));
      await mudarECommitar(origem);
    }, ajuste);
    expect(resultado.codigo).not.toBe(0);
    expect(resultado.erro).toContain('ajuste-nao-se-aplica');
    expect(resultado.erro).toContain(citado);
    for (const copia of [projeto, rascunho]) expect(readFileSync(join(copia, 'mudado.txt'), 'utf8')).toBe('antes');
    for (const caminho of ['fora.txt', 'alvo/fora.txt', 'projeto/.git/hooks/post-merge']) expect(existsSync(join(pasta, caminho))).toBe(false);
  });
});
