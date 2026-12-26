import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { executarProcesso } from '../../src/comando.js';
import type { Resultado } from '../../src/comando.js';
import type { Receita } from '../../src/receita.js';
import {
  COMANDO_DE_ATUALIZACAO,
  construirImagemBase,
  nomeDaImagemBase,
  SNAPSHOT_PRONTO,
} from '../../src/salas/imagem-base.js';
import { montarAmbienteDaAplicacao } from '../../src/salas/ambiente-da-aplicacao.js';
import { ClienteIncus, ErroDoIncus } from '../../src/salas/incus.js';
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
const comImagemAnterior = listagem([{ name: 'api-base-x', status: 'Stopped', config: {}, state: null }]);

function comoRoot(comando: string): string[] {
  return ['exec', 'api-base-x', '--', 'bash', '-lc', comando];
}

const ATE_O_AGENTE = [
  ['launch', 'images:ubuntu/24.04', 'api-base-x', '--vm', '--profile', 'api-sala'],
  ['exec', 'api-base-x', '--', 'true'],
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
  comoRoot('useradd -m -u 1500 -s /bin/bash sala'),
  comoRoot('apt-get update'),
  comoRoot('instalar-sdk'),
  comoRoot('baixar-banco'),
  comoRoot('git config --system core.fsync committed'),
  comoRoot('install -d -o sala -g sala /srv/projeto /srv/rascunho'),
  ['file', 'push', pacote, 'api-base-x/tmp/projeto.tar.gz'],
  comoRoot('tar -xzf /tmp/projeto.tar.gz -C /srv && chown -R sala:sala /srv/projeto && rm /tmp/projeto.tar.gz'),
  comoSala('git -C /srv/projeto worktree add -q -b rascunho /srv/rascunho'),
  comoRoot('rm -rf /srv/envio-do-ambiente && install -d -m 700 -o root -g root /srv/envio-do-ambiente'),
  ['file', 'push', AMBIENTE_ENVIADO, 'api-base-x/srv/envio-do-ambiente/api-app.env'],
  comoRoot('install -m 600 -o sala -g sala /srv/envio-do-ambiente/api-app.env /etc/api-app.env && rm -rf /srv/envio-do-ambiente'),
  comoSala(comAmbiente('compilar')),
  comoSala(comAmbiente('restaurar')),
  comoRoot('rm -f /etc/api-app.env'),
  comoRoot('rm -rf /srv/agente && install -d -m 755 -o root -g root /srv/agente'),
  ['file', 'push', pacoteDoAgente, 'api-base-x/srv/agente/agente.tar.gz'],
  noAgente('tar -xzf agente.tar.gz --no-same-owner && rm agente.tar.gz'),
  noAgente('npm ci --omit=dev'),
  noAgente(
    'PLAYWRIGHT_BROWSERS_PATH=/srv/navegadores node node_modules/playwright-core/cli.js install --with-deps --only-shell chromium',
  ),
  comoRoot('chmod -R u=rwX,go=rX /srv/agente /srv/navegadores && install -d -m 700 -o sala -g sala /srv/agente-dados'),
  comoRoot(REGISTRO_EM_MEMORIA),
  comoRoot(LIMPEZA),
  ['stop', 'api-base-x'],
  ['snapshot', 'create', 'api-base-x', 'pronta'],
];

const noAgente = (comando: string) => ['exec', 'api-base-x', '--cwd', '/srv/agente', '--', 'bash', '-lc', comando];
const comoSala = (comando: string) => [
  'exec', 'api-base-x', '--cwd', '/srv/projeto', '--env', 'HOME=/home/sala', '--',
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

  it('remove antes a imagem base que já existe', async () => {
    const { cliente, chamadas } = executorFalso(comImagemAnterior, sucesso);
    await construirImagemBase(cliente, 'x', receita, obterCodigo, empacotarAgente);
    const [listar, ...resto] = sequencia();
    expect(argumentosDe(chamadas)).toEqual([listar, ['delete', 'api-base-x', '--force'], ...resto]);
  });

  it('para no primeiro comando de preparo que falha e lança com o comando e a saída de erro', async () => {
    const falha: Resultado = { codigo: 100, saida: 'Lendo listas', erro: 'E: pacote não encontrado\n' };
    const { cliente, chamadas } = falhandoEm(5, falha);
    const erro = await erroDe(construirImagemBase(cliente, 'x', receita, obterCodigo, empacotarAgente));
    expect(erro.message).toContain('instalar-sdk');
    expect(erro.message).toContain('E: pacote não encontrado');
    expect(erro.message).not.toContain('Lendo listas');
    expect(erro.resultado).toBe(falha);
    expect(argumentosDe(chamadas)).toEqual(sequencia().slice(0, 6));
  });

  it('usa o fim da saída padrão quando a saída de erro está vazia', async () => {
    const linhas = Array.from({ length: 100 }, (_, i) => `linha ${i + 1}`);
    const { cliente } = falhandoEm(5, { codigo: 1, saida: `${linhas.join('\n')}\n`, erro: ' \n' });
    const erro = await erroDe(construirImagemBase(cliente, 'x', receita, obterCodigo, empacotarAgente));
    expect(erro.message).toContain('linha 81\n');
    expect(erro.message).toContain('linha 100');
    expect(erro.message).not.toContain('linha 80\n');
  });

  it('informa o código quando o comando não escreve nada', async () => {
    const { cliente } = falhandoEm(5, { codigo: 9, saida: '', erro: '' });
    const erro = await erroDe(construirImagemBase(cliente, 'x', receita, obterCodigo, empacotarAgente));
    expect(erro.message).toContain('código 9');
  });

  it.each([
    ['o useradd', 3, 'useradd'],
    ['o preparo', 5, 'instalar-sdk'],
    ['a extração', 10, 'tar -xzf'],
    ['o worktree', 11, 'worktree add'],
    ['o aquecimento', 15, 'compilar'],
    ['o npm ci do agente', 21, 'npm ci'],
    ['o navegador', 22, 'install --with-deps'],
    ['a configuração do registro', 24, 'journald'],
    ['a limpeza', 25, LIMPEZA],
  ])('não cria o snapshot quando %s falha', async (_caso, posicao, comando) => {
    const { cliente, chamadas } = falhandoEm(posicao, { codigo: 1, saida: '', erro: 'quebrou' });
    const erro = await erroDe(construirImagemBase(cliente, 'x', receita, obterCodigo, empacotarAgente));
    expect(erro.message).toContain(comando);
    expect(argumentosDe(chamadas)).toEqual(sequencia().slice(0, posicao + 1));
  });

  it('avisa antes de cada etapa e ao terminar', async () => {
    const { cliente, chamadas } = executorFalso(comImagemAnterior, sucesso);
    const avisos: [number, string][] = [];
    await construirImagemBase(cliente, 'x', receita, obterCodigo, empacotarAgente, (mensagem) => avisos.push([chamadas.length, mensagem]));
    // O número é o de chamadas ao Incus já feitas quando o aviso chega.
    expect(avisos).toEqual([
      [1, 'removendo a imagem base anterior'],
      [2, 'criando a VM a partir de images:ubuntu/24.04'],
      [3, 'aguardando o agente da VM'],
      [4, 'criando o usuário sala'],
      [5, 'executando o preparo 1 de 3'],
      [6, 'executando o preparo 2 de 3'],
      [7, 'executando o preparo 3 de 3'],
      [8, 'configurando o git da VM'],
      [9, 'preparando as pastas do código'],
      [10, 'obtendo o código'],
      [10, 'enviando o código'],
      [12, 'criando o rascunho'],
      [13, 'enviando o ambiente da aplicação'],
      [16, 'aquecendo 1 de 2'],
      [17, 'aquecendo 2 de 2'],
      [19, 'instalando o serviço do agente'],
      [22, 'instalando as dependências do agente'],
      [23, 'instalando o navegador do agente'],
      [25, 'configurando o registro da VM'],
      [26, 'limpando a VM'],
      [27, 'parando a VM'],
      [28, 'criando o snapshot'],
      [29, 'imagem base pronta'],
    ]);
  });

  it.each([
    ['o envio', 9],
    ['a extração', 10],
    ['o aquecimento', 12],
  ])('apaga o pacote local quando %s falha', async (_caso, posicao) => {
    const { cliente } = falhandoEm(posicao, { codigo: 1, saida: '', erro: 'quebrou' });
    await erroDe(construirImagemBase(cliente, 'x', receita, obterCodigo, empacotarAgente));
    expect(existsSync(pacote)).toBe(false);
  });

  it('apaga o pacote local ao terminar', async () => {
    const { cliente } = executorFalso(semInstancias, sucesso);
    await construirImagemBase(cliente, 'x', receita, obterCodigo, empacotarAgente);
    expect(existsSync(pacote)).toBe(false);
    expect(existsSync(pacoteDoAgente)).toBe(false);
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
  async function atualizar(mudarOrigem: (origem: string) => Promise<void>) {
    const origem = join(pasta, 'origem');
    const gravar = (nome: string, conteudo: string) => writeFileSync(join(origem, nome), conteudo);
    await executar('git', ['init', '-q', '-b', 'principal', origem]);
    gravar('.gitignore', 'obj/\n');
    gravar('igual.txt', 'igual');
    gravar('mudado.txt', 'antes');
    gravar('removido.txt', 'sai');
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
    await executar('bash', ['-c', COMANDO_DE_ATUALIZACAO.replaceAll('/srv/', `${pasta}/`)]);
    return { projeto, rascunho, commit };
  }

  async function conferir({ projeto, rascunho, commit }: Awaited<ReturnType<typeof atualizar>>) {
    for (const [copia, branch] of [[projeto, 'principal'], [rascunho, 'rascunho']] as const) {
      expect(await git(copia, 'rev-parse', 'HEAD')).toBe(commit);
      expect(await git(copia, 'branch', '--show-current')).toBe(branch);
      expect(await git(copia, 'status', '--porcelain')).toBe('');
      expect(statSync(join(copia, 'igual.txt')).mtime).toEqual(ANTIGA);
      expect(statSync(join(copia, 'mudado.txt')).mtime).not.toEqual(ANTIGA);
      expect(readFileSync(join(copia, 'mudado.txt'), 'utf8')).toBe('depois');
      expect(existsSync(join(copia, 'removido.txt'))).toBe(false);
      expect(existsSync(join(copia, 'sobra.txt'))).toBe(false);
      expect(existsSync(join(copia, 'obj/compilado'))).toBe(true);
    }
    for (const ref of ['inicio', 'origem']) expect(await git(projeto, 'rev-parse', `refs/sala/${ref}`)).toBe(commit);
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
});
