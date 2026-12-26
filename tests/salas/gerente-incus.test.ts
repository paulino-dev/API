import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import {
  existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync,
} from 'node:fs';
import { createServer, type AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { format } from 'node:util';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { EntregaDeConhecimento } from '../../agente/src/protocolo.ts';
import { executarProcesso, type Resultado } from '../../src/comando.js';
import type { Projeto } from '../../src/projetos/projetos.js';
import type { Receita } from '../../src/receita.js';
import { obterCodigo } from '../../src/salas/codigo.js';
import { montarAmbienteDaAplicacao } from '../../src/salas/ambiente-da-aplicacao.js';
import { INSTALACAO_DO_AGENTE, montarAmbienteDoAgente } from '../../src/salas/agente.js';
import type { Endereco, Sala } from '../../src/salas/gerente.js';
import { comandoDasPortas, GerenteIncus } from '../../src/salas/gerente-incus.js';
import { COMANDO_DE_ATUALIZACAO } from '../../src/salas/imagem-base.js';
import { erroEnorme, LIMITE_DO_ERRO_ENORME_MS } from '../apoio/chaves-inventadas.js';
import { CONSULTA } from '../apoio/executor-falso.js';
import { AJUSTE, DEMONSTRACAO, TELA_E_API } from '../apoio/receitas-de-exemplo.js';
import { incusFalso } from '../apoio/incus-falso.js';

const PLACA = [
  'type=nic', 'network=apibr0', 'name=eth0', 'security.port_isolation=true', 'security.mac_filtering=true', 'security.ipv4_filtering=true',
].flatMap((opcao) => ['--device', `eth0,${opcao}`]);

vi.setConfig({ testTimeout: 60_000 });

const projeto: Projeto = {
  id: 'x', nome: 'X', repositorio: 'https://exemplo.invalid/x.git', branch: 'main', receita: 'r',
  modelo: 'm', tetoPorSalaUsd: 10, ativo: true,
};
const receita: Receita = {
  imagemBase: 'images:ubuntu/24.04',
  preparo: [],
  variaveis: { AMBIENTE: 'Development', DOTNET_NOLOGO: '1', FRASE: "d'água $HOME" },
  servicos: ['docker compose up -d', 'esperar-banco'],
  comando: 'npm run dev -- --nome "a b"',
  porta: 5133,
  prontidao: { caminho: '/entrar', status: 200, limiteSegundos: 10 },
  aquecimento: [],
  agente: {
    compilar: 'compilar', reiniciarQuando: 'x', desfazerBanco: 'voltar', instrucoes: 'siga',
    sinais: { percebida: 'p', aplicada: 'a', caiu: 'c' },
  },
};
const COMMIT = 'a'.repeat(40);
const CHEGADA =
  'rm -rf /srv/chegada && install -d -o sala -g sala /srv/chegada && ' +
  'tar -xzf /tmp/projeto.tar.gz -C /srv/chegada && chown -R sala:sala /srv/chegada && rm /tmp/projeto.tar.gz';
const atualizar = (n: string) => [
  'exec', n, '--cwd', '/srv/projeto', '--env', 'HOME=/home/sala', '--',
  'setpriv', '--reuid', '1500', '--regid', '1500', '--init-groups', 'bash', '-lc', COMANDO_DE_ATUALIZACAO,
];
const SUBIR =
  'systemd-run --unit api-app --uid sala --property RemainAfterExit=yes --property TimeoutStopSec=3 --property EnvironmentFile=/etc/api-app.env ' +
  '/bin/bash -l /srv/iniciar-aplicacao.sh';
const PASTA_DO_AMBIENTE = 'rm -rf /srv/envio-do-ambiente && install -d -m 700 -o root -g root /srv/envio-do-ambiente';
const ENTREGAR_AMBIENTE =
  'install -m 600 -o sala -g sala /srv/envio-do-ambiente/api-app.env /etc/api-app.env && rm -rf /srv/envio-do-ambiente';
const comAmbiente = (comando: string) => `set -a; . /etc/api-app.env || exit 1; set +a\n${comando}`;

const TOKEN_DO_AGENTE = 'token-secreto-da-sala';
const PASTA_DE_ENVIO = 'rm -rf /srv/envio-do-agente && install -d -m 700 -o root -g root /srv/envio-do-agente';
const INICIAR_AGENTE =
  'systemd-run --unit api-agente --uid sala --working-directory /srv/agente ' +
  '--property EnvironmentFile=/etc/api-agente.env --property Restart=on-failure --property RestartSec=2 ' +
  '--property TimeoutStopSec=15 /usr/local/node/bin/node src/principal.ts';

const comoRoot = (n: string, comando: string) => ['exec', n, '--', 'bash', '-lc', comando];
const comoSala = (n: string, comando: string) => [
  'exec', n, '--cwd', '/srv/projeto', '--env', 'HOME=/home/sala', '--', 'timeout', '--kill-after=10', '300',
  'setpriv', '--reuid', '1500', '--regid', '1500', '--init-groups', 'bash', '-lc', comando,
];
const falha = (erro: string): Resultado => ({ codigo: 1, saida: '', erro });

let pasta: string;
let rejeicoes: unknown[];
const anotarRejeicao = (motivo: unknown) => void rejeicoes.push(motivo);

beforeEach(() => {
  pasta = mkdtempSync(join(tmpdir(), 'api-gerente-'));
  rejeicoes = [];
  process.on('unhandledRejection', anotarRejeicao);
  // setImmediate continua real: é ele que deixa o disco trabalhar em `ate`.
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
});

afterEach(async () => {
  await new Promise((resolver) => setImmediate(resolver));
  process.off('unhandledRejection', anotarRejeicao);
  vi.useRealTimers();
  rmSync(pasta, { recursive: true, force: true });
  expect(rejeicoes).toEqual([]);
});

// Avança o relógio falso até a condição valer. O prazo é de relógio real: com a máquina carregada, o disco demora.
async function ate(condicao: () => unknown): Promise<void> {
  const prazo = performance.now() + 25_000;
  do {
    if (await condicao()) return;
    await new Promise((resolver) => setImmediate(resolver));
    await vi.advanceTimersByTimeAsync(100);
  } while (performance.now() < prazo);
  throw new Error('A condição não foi atendida.');
}

function trava<T = void>() {
  let abrir!: (valor: T) => void;
  const aberta = new Promise<T>((resolver) => (abrir = resolver));
  return { aberta, abrir };
}

interface Opcoes {
  interceptar?: Parameters<typeof incusFalso>[0];
  obterCodigo?: (projeto: Projeto) => Promise<{ arquivoTar: string; commit: string }>;
  verificarProntidao?: (endereco: { host: string; porta: number }, caminho: string) => Promise<number | undefined>;
  partida?: string;
  agora?: () => number;
  prazoDoServicoMs?: number;
  agenteResponde?: (host: string, salaId: string) => Promise<boolean>;
  aoFicarPronta?: (sala: Sala, endereco: Endereco) => void;
  aoObterCodigo?: (salaId: string, commit: string) => Promise<void>;
  aoConhecerEndereco?: (salaId: string, endereco: Endereco) => void;
  montarAmbiente?: (salaId: string, projeto: Projeto) => Promise<string>;
  conhecimento?: (projeto: Projeto, receita: Receita, commit: string) => Promise<EntregaDeConhecimento>;
  segredosDeTeste?: (projetoId: string) => Promise<Record<string, string>>;
  projeto?: Partial<Projeto>;
  receita?: Partial<Receita>;
  prova?: true;
  usarImagem?: <T>(projetoId: string, usar: () => Promise<T>) => Promise<T>;
}

function novoPacote(): string {
  const arquivoTar = join(mkdtempSync(join(pasta, 'tar-')), 'x.tar.gz');
  writeFileSync(arquivoTar, 'conteúdo do pacote');
  return arquivoTar;
}

function montar(opcoes: Opcoes = {}) {
  const incus = incusFalso(opcoes.interceptar);
  const pacote = novoPacote();
  const gerente = new GerenteIncus({
    incus: incus.cliente,
    lerReceita: ({ receita: arquivo }) => {
      if (arquivo === 'outra') return { ...receita, porta: 6000, comando: 'subir outra', servicos: [], prontidao: { ...receita.prontidao, caminho: '/outra' } };
      return { ...receita, ...opcoes.receita };
    },
    obterCodigo: opcoes.obterCodigo ?? (async () => ({ arquivoTar: existsSync(pacote) ? pacote : novoPacote(), commit: COMMIT })),
    segredosDeTeste: opcoes.segredosDeTeste ?? (async () => ({})),
    aoObterCodigo: opcoes.aoObterCodigo,
    aoConhecerEndereco: opcoes.aoConhecerEndereco ?? (() => {}),
    verificarProntidao: opcoes.verificarProntidao ?? (async () => 200),
    agora: opcoes.agora,
    partida: opcoes.partida,
    prazoDoServicoMs: opcoes.prazoDoServicoMs,
    agente: {
      empacotar: async (destino) => writeFileSync(destino, 'pacote do agente'),
      montarAmbiente: opcoes.montarAmbiente ??
        (async (_id, _projeto, _receita, segredos) => montarAmbienteDoAgente({ token: TOKEN_DO_AGENTE, projeto, receita, segredos })),
      responde: opcoes.agenteResponde ?? (async () => true),
      conhecimento: opcoes.conhecimento,
    },
    aoFicarPronta: opcoes.aoFicarPronta,
    prova: opcoes.prova,
    usarImagem: opcoes.usarImagem,
  });
  const criar = (id = randomBytes(4).toString('hex'), dele: Partial<Projeto> = {}) =>
    gerente.criar({ ...projeto, ...opcoes.projeto, ...dele }, id);
  const terminar = async (id: string) => {
    let sala: Sala | undefined;
    await ate(async () => (sala = await gerente.obter(id))?.estado !== 'criando');
    return sala!;
  };
  const instalar = (nome: string, config: Record<string, string> | null, ipv4?: string) =>
    incus.instancias.set(nome, { status: 'Running', config, ipv4 });
  return { ...incus, gerente, criar, pacote, terminar, instalar };
}

const configPronta = {
  'user.api.projeto': 'x',
  'user.api.branch': 'main',
  'user.api.commit': COMMIT,
  'user.api.estado': 'pronta',
  'user.api.etapa': 'aplicacao',
  'user.api.criada-em': '2026-12-24T10:00:00.000Z',
  'user.api.tempos': '{"vm":1000,"codigo":2000}',
  'user.api.aplicacao': '{"porta":5133,"caminho":"/entrar","status":200}',
  'user.api.portao': '1',
};
const ID = '1a2b3c4d';
const NOME = `sala-x-${ID}`;

describe('GerenteIncus: criar', () => {
  it('devolve a sala em criando, com o id recebido, antes de a instância existir', async () => {
    const copia = trava();
    const { gerente, criar, terminar } = montar({
      interceptar: async ([operacao]) => (operacao === 'copy' ? (await copia.aberta, undefined) : undefined),
    });
    const sala = await criar(ID);
    expect(sala).toEqual({
      id: ID,
      projetoId: 'x',
      branch: 'main',
      commit: '',
      estado: 'criando',
      etapa: 'vm',
      criadaEm: new Date(sala.criadaEm).toISOString(),
      temposMs: {},
    });
    expect(await gerente.obter(sala.id)).toEqual(sala);
    expect(await gerente.listar()).toEqual([sala]);
    copia.abrir();
    expect((await terminar(sala.id)).estado).toBe('pronta');
  });

  it('monta a sala nesta ordem e termina em pronta', async () => {
    const verificacoes: [number, unknown, string][] = [];
    const respostas = [undefined, 503, new Error('recusada'), 200];
    const { criar, terminar, chamadas, enviados, pacote, instancias } = montar({
      verificarProntidao: async (endereco, caminho) => {
        verificacoes.push([Date.now(), endereco, caminho]);
        const resposta = respostas[verificacoes.length - 1];
        if (resposta instanceof Error) throw resposta;
        return resposta;
      },
    });
    const { id } = await criar();
    const sala = await terminar(id);
    expect(sala).toMatchObject({ estado: 'pronta', commit: COMMIT });
    expect(sala.etapa).toBeUndefined();

    const nome = `sala-x-${id}`;
    const montagem = chamadas.filter(([operacao]) => operacao !== 'query' && operacao !== 'config');
    const roteiro = enviados[2]!.origem;
    expect(montagem).toEqual([
      ['copy', 'api-base-x/pronta', nome, ...PLACA],
      ['start', nome],
      ['exec', nome, '--', 'true'],
      ['file', 'push', pacote, `${nome}/tmp/projeto.tar.gz`],
      comoRoot(nome, CHEGADA),
      atualizar(nome),
      comoRoot(nome, 'rm -rf /srv/chegada'),
      comoRoot(nome, PASTA_DO_AMBIENTE),
      ['file', 'push', enviados[1]!.origem, `${nome}/srv/envio-do-ambiente/api-app.env`],
      comoRoot(nome, ENTREGAR_AMBIENTE),
      comoSala(nome, comAmbiente('docker compose up -d')),
      comoSala(nome, comAmbiente('esperar-banco')),
      ['file', 'push', roteiro, `${nome}/srv/iniciar-aplicacao.sh`],
      comoRoot(nome, SUBIR),
      comoRoot(nome, PASTA_DE_ENVIO),
      ['file', 'push', enviados[3]!.origem, `${nome}/srv/envio-do-agente/agente.tar.gz`],
      ['file', 'push', enviados[4]!.origem, `${nome}/srv/envio-do-agente/api-agente.env`],
      comoRoot(nome, INSTALACAO_DO_AGENTE),
      comoRoot(nome, INICIAR_AGENTE),
    ]);
    expect(enviados[1]!.conteudo).toBe(montarAmbienteDaAplicacao(receita, {}));
    expect(enviados[2]!.conteudo).toBe('#!/bin/bash\ncd /srv/projeto || exit 1\nnpm run dev -- --nome "a b"\n');

    // As chaves já conhecidas são gravadas entre a cópia e o início.
    const operacoes = chamadas.map(([operacao]) => operacao);
    const iniciais = chamadas.slice(operacoes.indexOf('copy') + 1, operacoes.indexOf('start'));
    expect(iniciais.map((c) => c[3]!.split('=')[0]).filter((c) => c!.startsWith('user.api.')).sort()).toEqual([
      'user.api.aplicacao', 'user.api.branch', 'user.api.criada-em', 'user.api.estado', 'user.api.etapa', 'user.api.portao',
      'user.api.projeto', 'user.api.tempos',
    ]);
    expect(instancias.get(nome)?.config).toMatchObject({ 'user.api.estado': 'pronta', 'user.api.commit': COMMIT });

    expect(verificacoes.map(([, ...resto]) => resto)).toEqual(
      Array(4).fill([{ host: '10.77.0.23', porta: 5133 }, '/entrar']),
    );
    const inicio = verificacoes[0]![0];
    expect(verificacoes.map(([instante]) => instante - inicio)).toEqual([0, 2000, 4000, 6000]);
  });

  it('grava a etapa corrente em user.api.etapa e o tempo de cada etapa em user.api.tempos', async () => {
    let relogio = Date.parse('2026-12-24T10:00:00Z');
    const { criar, terminar, chamadas, pacote } = montar({
      agora: () => relogio,
      interceptar: (argumentos) => {
        const comando = argumentos.at(-1)!;
        if (argumentos[0] === 'copy') relogio += 1000;
        if (comando === 'true') relogio += 500;
        if (comando === CHEGADA) relogio += 30;
        if (comando === comAmbiente('esperar-banco')) relogio += 4000;
        if (comando.endsWith('/srv/iniciar-aplicacao.sh') && argumentos[0] === 'file') relogio += 99;
        if (comando === SUBIR) relogio += 7;
        if (comando === INICIAR_AGENTE) relogio += 900;
        return undefined;
      },
      obterCodigo: async () => {
        relogio += 200;
        return { arquivoTar: pacote, commit: COMMIT };
      },
      verificarProntidao: async () => {
        relogio += 60;
        return 200;
      },
    });
    const { id, criadaEm } = await criar();
    expect(criadaEm).toBe('2026-12-24T10:00:00.000Z');
    expect((await terminar(id)).temposMs).toEqual({ vm: 1500, codigo: 230, servicos: 4000, aplicacao: 67, agente: 900 });
    const gravadas = chamadas.filter(([o]) => o === 'config').map((c) => c[3]!);
    expect(gravadas.filter((g) => /etapa|tempos/.test(g))).toEqual([
      'user.api.etapa=vm',
      'user.api.tempos={}',
      'user.api.tempos={"vm":1500}',
      'user.api.etapa=codigo',
      'user.api.tempos={"vm":1500,"codigo":230}',
      'user.api.etapa=servicos',
      'user.api.tempos={"vm":1500,"codigo":230,"servicos":4000}',
      'user.api.etapa=aplicacao',
      'user.api.tempos={"vm":1500,"codigo":230,"servicos":4000,"aplicacao":67}',
      'user.api.etapa=agente',
      'user.api.tempos={"vm":1500,"codigo":230,"servicos":4000,"aplicacao":67,"agente":900}',
    ]);
  });

  it('apaga os arquivos locais depois de enviá-los', async () => {
    const { criar, terminar, enviados } = montar();
    await terminar((await criar()).id);
    expect(enviados).toHaveLength(5);
    expect(enviados.filter(({ origem }) => existsSync(origem))).toEqual([]);
  });

  it.each(['/tmp/projeto.tar.gz', '/srv/iniciar-aplicacao.sh'])(
    'apaga o arquivo local também quando o envio de %s falha',
    async (destino) => {
      let origem = '';
      const { criar, terminar } = montar({
        interceptar: (argumentos) => {
          if (!argumentos.at(-1)!.endsWith(destino) || argumentos[0] !== 'file') return undefined;
          origem = argumentos[2]!;
          expect(existsSync(origem)).toBe(true);
          return falha('sem espaço');
        },
      });
      const sala = await terminar((await criar()).id);
      expect(sala).toMatchObject({ estado: 'falhou', motivoDaFalha: expect.stringContaining('sem espaço') });
      expect(existsSync(origem)).toBe(false);
    },
  );

  it('espera o endereço da VM aparecer', async () => {
    let instancia: { ipv4?: string } | undefined;
    const enderecos: string[] = [];
    const { criar, terminar, instancias } = montar({
      interceptar: (argumentos) => {
        if (argumentos.at(-1) !== SUBIR) return undefined;
        instancia = instancias.get(argumentos[1]!)!;
        instancia.ipv4 = undefined;
        setTimeout(() => (instancia!.ipv4 = '10.77.0.50'), 3000);
        return undefined;
      },
      verificarProntidao: async ({ host }) => {
        enderecos.push(host);
        return 200;
      },
    });
    expect((await terminar((await criar()).id)).estado).toBe('pronta');
    expect(enderecos).toEqual(['10.77.0.50']);
  });
});

describe('GerenteIncus: agente', () => {
  let registro: ReturnType<typeof vi.spyOn>;
  beforeEach(() => { registro = vi.spyOn(console, 'error').mockImplementation(() => {}); });
  afterEach(() => vi.restoreAllMocks());

  it('o token vai só num arquivo 600, em pasta 700, e em nenhum argumento', async () => {
    const modos: number[] = [];
    const { criar, terminar, chamadas, enviados } = montar({
      interceptar: (a) => {
        if (a.at(-1)!.endsWith('/api-agente.env')) modos.push(statSync(a[2]!).mode & 0o777, statSync(dirname(a[2]!)).mode & 0o777);
        return undefined;
      },
    });
    expect((await terminar((await criar()).id)).estado).toBe('pronta');
    expect(modos).toEqual([0o600, 0o700]);
    expect(enviados.at(-1)!.conteudo).toContain(TOKEN_DO_AGENTE);
    expect(JSON.stringify(chamadas)).not.toContain(TOKEN_DO_AGENTE);
    expect(registro).not.toHaveBeenCalled();
  });

  it('o conhecimento vai num arquivo 600, com o commit da sala, sem passar por argumento', async () => {
    const entrega: EntregaDeConhecimento = { anotacoes: [{ detalhe: 'inteira', sobre: 'produto', assunto: 'Pedidos', texto: 'texto-da-anotacao' }] };
    const conhecimento = vi.fn(async () => entrega);
    const modos: number[] = [];
    const { criar, terminar, chamadas, enviados } = montar({
      conhecimento,
      interceptar: (a) => {
        if (a.at(-1)!.endsWith('/conhecimento.json')) modos.push(statSync(a[2]!).mode & 0o777);
        return undefined;
      },
    });
    const { id } = await criar();
    expect((await terminar(id)).estado).toBe('pronta');
    expect(conhecimento).toHaveBeenCalledWith(expect.objectContaining({ id: 'x' }), expect.objectContaining({ porta: 5133 }), COMMIT);
    expect(modos).toEqual([0o600]);
    const envio = chamadas.find((c) => c.at(-1) === `sala-x-${id}/srv/envio-do-agente/conhecimento.json`)!;
    expect(JSON.parse(enviados.find(({ origem }) => origem === envio[2])!.conteudo)).toEqual(entrega);
    expect(JSON.stringify(chamadas)).not.toContain('texto-da-anotacao');
    expect(INSTALACAO_DO_AGENTE).toContain(
      '[ ! -f conhecimento.json ] || install -m 600 -o sala -g sala conhecimento.json /srv/agente-dados/conhecimento.json',
    );
  });

  it.each([
    ['falha', async () => { throw new Error('banco fora'); }],
    ['não termina', () => new Promise<never>(() => {})],
  ])('o conhecimento que %s não impede a sala nem o agente', async (_caso, conhecimento) => {
    const { criar, terminar, chamadas } = montar({ conhecimento });
    const { id } = await criar();
    expect((await terminar(id)).estado).toBe('pronta');
    expect(chamadas.some((c) => c.at(-1) === INICIAR_AGENTE)).toBe(true);
    expect(registro).toHaveBeenCalledOnce();
  });

  it('nem o envio dele que não termina', async () => {
    const conhecimento = async (): Promise<EntregaDeConhecimento> => ({ anotacoes: [{ detalhe: 'inteira', sobre: 'produto', assunto: 'a', texto: 't' }] });
    const { criar, terminar, chamadas } = montar({ conhecimento, interceptar: (a) => (a.at(-1)!.endsWith('/conhecimento.json') ? new Promise(() => {}) : undefined) });
    expect((await terminar((await criar()).id)).estado).toBe('pronta');
    expect(chamadas.some((c) => c.at(-1) === INICIAR_AGENTE)).toBe(true);
    expect(registro).toHaveBeenCalledOnce();
  });

  it('nem o envio dele que falha', async () => {
    const conhecimento = async (): Promise<EntregaDeConhecimento> => ({ anotacoes: [{ detalhe: 'inteira', sobre: 'produto', assunto: 'a', texto: 't' }] });
    const { criar, terminar, chamadas } = montar({ conhecimento, interceptar: (a) => (a.at(-1)!.endsWith('/conhecimento.json') ? falha('quebrou') : undefined) });
    expect((await terminar((await criar()).id)).estado).toBe('pronta');
    expect(chamadas.some((c) => c.at(-1) === INICIAR_AGENTE)).toBe(true);
  });

  it.each([
    ['o envio do serviço', (a: string[]) => a.at(-1)!.endsWith('/agente.tar.gz')],
    ['o envio do ambiente', (a: string[]) => a.at(-1)!.endsWith('/api-agente.env')],
    ['a instalação', (a: string[]) => a.at(-1) === INSTALACAO_DO_AGENTE],
    ['o início', (a: string[]) => a.at(-1) === INICIAR_AGENTE],
  ])('%s que falha deixa a sala pronta, avisa no log sem segredo e apaga os arquivos locais', async (_caso, eOPasso) => {
    const origens: string[] = [];
    const { criar, terminar } = montar({
      interceptar: (a) => {
        if (a[0] === 'file') origens.push(a[2]!);
        return eOPasso(a) ? falha('quebrou') : undefined;
      },
    });
    const { id } = await criar();
    expect((await terminar(id)).estado).toBe('pronta');
    expect(registro).toHaveBeenCalledOnce();
    const mensagem = JSON.stringify(registro.mock.calls);
    expect(mensagem).toContain(id);
    expect(mensagem).toContain('quebrou');
    expect(mensagem).not.toContain(TOKEN_DO_AGENTE);
    expect(origens.filter((origem) => existsSync(origem))).toEqual([]);
  });

  it('a etapa fica visível durante a instalação e sobrevive a ser lida de volta', async () => {
    const etapas: unknown[] = [];
    const { gerente, criar, terminar, instalar } = montar({
      agenteResponde: async (_host, salaId) => (etapas.push((await gerente.obter(salaId))?.etapa), true),
    });
    await terminar((await criar()).id);
    expect(etapas).toEqual(['agente']);
    instalar(NOME, { ...configPronta, 'user.api.estado': 'criando', 'user.api.etapa': 'agente', 'user.api.tempos': '{"agente":5}' });
    expect(await gerente.obter(ID)).toMatchObject({ etapa: 'agente', temposMs: { agente: 5 } });
  });

  it('espera o serviço responder por até 20 s, e segue sem ele', async () => {
    const instantes: number[] = [];
    const { criar, terminar } = montar({
      agenteResponde: async (host, salaId) => {
        expect([host, salaId]).toEqual(['10.77.0.23', id]);
        instantes.push(Date.now());
        return false;
      },
    });
    const { id } = await criar();
    expect((await terminar(id)).estado).toBe('pronta');
    expect(instantes.at(-1)! - instantes[0]!).toBeGreaterThanOrEqual(20_000);
    expect(instantes.at(-1)! - instantes[0]!).toBeLessThan(21_000);
    expect(JSON.stringify(registro.mock.calls)).toContain('journalctl -u api-agente');
  });

  it('dependências diferentes das da imagem: avisa para refazê-la e inicia assim mesmo', async () => {
    const { criar, terminar, chamadas } = montar({
      interceptar: (a) =>
        a.at(-1) === INSTALACAO_DO_AGENTE ? { codigo: 0, saida: 'dependencias-diferentes\n', erro: '' } : undefined,
    });
    expect((await terminar((await criar()).id)).estado).toBe('pronta');
    expect(chamadas.some((c) => c.at(-1) === INICIAR_AGENTE)).toBe(true);
    expect(registro).toHaveBeenCalledOnce();
    expect(format(...registro.mock.calls[0]!)).toContain('npm run imagem-base -- x`');
  });

  it('avisa quem acompanha as salas quando ela fica pronta, e uma falha ali não a derruba', async () => {
    const avisos: [Sala, Endereco][] = [];
    const { gerente, criar, terminar } = montar({
      aoFicarPronta: (sala, endereco) => {
        avisos.push([sala, endereco]);
        throw new Error('disco cheio');
      },
    });
    const { id } = await criar();
    expect((await terminar(id)).estado).toBe('pronta');
    await ate(() => avisos.length);
    expect(avisos).toEqual([[expect.objectContaining({ id, estado: 'pronta' }), { host: '10.77.0.23', porta: 5133 }]]);
    expect((await gerente.obter(id))?.estado).toBe('pronta');
  });
});

describe('GerenteIncus: dados fictícios', () => {
  const APLICAR = 'aplicar < /srv/dados-ficticios.sql';
  const PREPARAR = 'rm -rf /srv/envio-de-dados && install -d -m 700 -o root -g root /srv/envio-de-dados';
  const ENTREGAR =
    'install -m 600 -o sala -g sala /srv/envio-de-dados/dados-ficticios.sql /srv/dados-ficticios.sql && ' +
    'rm -rf /srv/envio-de-dados';
  let script: string;
  let demonstracao: string;
  let registro: ReturnType<typeof vi.spyOn>;
  beforeEach(() => {
    script = join(pasta, 'dados.sql');
    demonstracao = join(pasta, 'demonstracao.json');
    writeFileSync(script, "insert into inventada values ('linha inventada');");
    writeFileSync(demonstracao, '{"usuarios":[]}');
    registro = vi.spyOn(console, 'error').mockImplementation(() => {});
  });
  afterEach(() => vi.restoreAllMocks());

  const comDados = (opcoes: Opcoes = {}) =>
    montar({ projeto: { dadosFicticios: script }, receita: { aplicarDados: APLICAR }, ...opcoes });

  it('aplica depois da aplicação e antes do agente, com o tempo medido, e apaga o script da VM', async () => {
    let relogio = Date.parse('2026-12-24T10:00:00Z');
    const { criar, terminar, chamadas, enviados } = comDados({
      agora: () => relogio,
      interceptar: (a) => {
        if (a.at(-1) === comAmbiente(APLICAR)) relogio += 800;
        return undefined;
      },
    });
    const { id } = await criar();
    const sala = await terminar(id);
    expect(sala).toMatchObject({ estado: 'pronta', temposMs: { dados: 800 } });

    const nome = `sala-x-${id}`;
    const montagem = chamadas.filter(([o]) => o !== 'query' && o !== 'config');
    const inicio = montagem.findIndex((c) => c.at(-1) === SUBIR) + 1;
    expect(montagem.slice(inicio, inicio + 6)).toEqual([
      comoRoot(nome, PREPARAR),
      ['file', 'push', script, `${nome}/srv/envio-de-dados/dados-ficticios.sql`],
      comoRoot(nome, ENTREGAR),
      comoSala(nome, comAmbiente(APLICAR)).map((parte) => (parte === '300' ? '120' : parte)),
      comoRoot(nome, 'rm /srv/dados-ficticios.sql'),
      comoRoot(nome, PASTA_DE_ENVIO),
    ]);
    expect(enviados.find((e) => e.origem === script)?.conteudo).toContain('linha inventada');
    expect(JSON.stringify(chamadas)).not.toContain('linha inventada');
    expect(existsSync(script)).toBe(true); // o original fica
    const gravadas = chamadas.filter(([o]) => o === 'config').map((c) => c[3]!);
    expect(gravadas.filter((g) => g.includes('etapa')).slice(-2)).toEqual(['user.api.etapa=dados', 'user.api.etapa=agente']);
  });

  it('a etapa dados sobrevive a ser lida de volta da instância', async () => {
    const { gerente, instalar } = comDados();
    instalar(NOME, { ...configPronta, 'user.api.estado': 'falhou', 'user.api.etapa': 'dados', 'user.api.tempos': '{"dados":5}' });
    expect(await gerente.obter(ID)).toMatchObject({ etapa: 'dados', temposMs: { dados: 5 } });
  });

  it.each([
    ['sem script, só avisa', { receita: { aplicarDados: APLICAR } }, 1],
    ['sem script nem comando na receita', {}, 0],
  ])('%s, e a etapa é pulada', async (_caso, opcoes, avisos) => {
    const aviso = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const { criar, terminar, chamadas } = montar(opcoes);
    const sala = await terminar((await criar()).id);
    expect(sala.estado).toBe('pronta');
    expect(sala.temposMs).not.toHaveProperty('dados');
    expect(JSON.stringify(chamadas)).not.toContain('dados-ficticios');
    expect(aviso).toHaveBeenCalledTimes(avisos);
  });

  it.each([
    ['o script que sumiu', { aplicarDados: APLICAR }, 'config/sumiu.sql', /dados fictícios.*não existe.*config\/sumiu\.sql/],
    ['a receita que deixou de aplicá-los', { aplicarDados: undefined }, 'config/dados.sql', /aplicarDados/],
  ])('%s é percebido no começo, antes de criar a VM', async (_caso, daReceita, dadosFicticios, motivo) => {
    const { criar, terminar, chamadas } = montar({ projeto: { dadosFicticios }, receita: daReceita });
    const sala = await terminar((await criar()).id);
    expect(sala).toMatchObject({ estado: 'falhou', etapa: 'vm', motivoDaFalha: expect.stringMatching(motivo) });
    expect(chamadas.some(([operacao]) => operacao === 'copy')).toBe(false);
  });

  it('script que falha deixa a sala em falhou, sem linhas de dados no motivo; o detalhe vai para o log', async () => {
    const { criar, terminar, chamadas, instancias } = comDados({
      interceptar: (a) => (a.at(-1) === comAmbiente(APLICAR) ? falha('ERROR: chave repetida\nDETAIL: (linha inventada)') : undefined),
    });
    const { id } = await criar();
    const sala = await terminar(id);
    expect(sala).toMatchObject({ estado: 'falhou', etapa: 'dados' });
    expect(sala.motivoDaFalha).toBe('Não foi possível aplicar os dados fictícios.');
    expect(JSON.stringify(instancias.get(`sala-x-${id}`))).not.toContain('linha inventada');
    expect(JSON.stringify(registro.mock.calls)).toContain('DETAIL: (linha inventada)');
    expect(chamadas.some((c) => c.at(-1) === INICIAR_AGENTE)).toBe(false);
  });

  it('os usuários de demonstração vão com o agente, por arquivo, sem passar por argumento', async () => {
    const { criar, terminar, chamadas, enviados } = montar({ projeto: { demonstracao } });
    const { id } = await criar();
    expect((await terminar(id)).estado).toBe('pronta');
    expect(chamadas).toContainEqual(['file', 'push', demonstracao, `sala-x-${id}/srv/envio-do-agente/demonstracao.json`]);
    expect(enviados.find((e) => e.origem === demonstracao)?.conteudo).toBe('{"usuarios":[]}');
    expect(INSTALACAO_DO_AGENTE).toContain(
      '[ ! -f demonstracao.json ] || install -m 600 -o sala -g sala demonstracao.json /srv/agente-dados/demonstracao.json',
    );
    expect(existsSync(demonstracao)).toBe(true);
  });
});

describe('GerenteIncus: segredos de teste', () => {
  const SEGREDOS = { CHAVE_DE_PAGAMENTO: 'pk "teste" $1 inventada', SENHA_DO_PACOTE: 'senha-inventada-123' };
  let registro: ReturnType<typeof vi.spyOn>;
  beforeEach(() => (registro = vi.spyOn(console, 'error').mockImplementation(() => {})));
  afterEach(() => vi.restoreAllMocks());

  it('vão por arquivo para a aplicação e para o agente, sem passar por argumento', async () => {
    const lidos: string[] = [];
    const { criar, terminar, chamadas, enviados, instancias } = montar({
      segredosDeTeste: async (id) => (lidos.push(id), SEGREDOS),
    });
    expect((await terminar((await criar()).id)).estado).toBe('pronta');
    expect(lidos).toEqual(['x']);
    const conteudoDe = (fim: string) => enviados.find(({ destino }) => destino.endsWith(fim))!.conteudo;
    expect(conteudoDe('/api-app.env')).toBe(montarAmbienteDaAplicacao(receita, SEGREDOS));
    expect(conteudoDe('/api-agente.env')).toContain('API_AGENTE_SEGREDO_SENHA_DO_PACOTE="senha-inventada-123"\n');
    expect(JSON.stringify([chamadas, [...instancias], registro.mock.calls])).not.toContain('inventada');
  });

  it.each<[string, Opcoes['interceptar'], Opcoes]>([
    ['num serviço', (a) => (a.at(-1)!.endsWith('esperar-banco') ? falha(`recusou ${SEGREDOS.SENHA_DO_PACOTE}`) : undefined), {}],
    ['no registro da aplicação', (a) => (a.at(-1)!.startsWith('journalctl') ? { codigo: 0, saida: `${JSON.stringify(SEGREDOS)}`, erro: '' } : undefined),
      { verificarProntidao: async () => 503 }],
    ['partido pelo corte do motivo', (a) => (a.at(-1)!.endsWith('esperar-banco')
      ? falha(Array.from({ length: 400 }, () => SEGREDOS.SENHA_DO_PACOTE).join(' ')) : undefined), {}],
  ])('o que falhou %s não os mostra no motivo nem no log', async (_caso, interceptar, opcoes) => {
    const { criar, terminar, instancias } = montar({ segredosDeTeste: async () => SEGREDOS, interceptar, ...opcoes });
    const sala = await terminar((await criar()).id);
    expect(sala).toMatchObject({ estado: 'falhou', motivoDaFalha: expect.stringContaining('***') });
    expect(JSON.stringify([sala, [...instancias], registro.mock.calls])).not.toMatch(/inventada|senha-inv/);
  });

  it('o erro enorme de um comando da receita não prende a plataforma, e o segredo que o corte parte não aparece', async () => {
    const { criar, terminar } = montar({
      segredosDeTeste: async () => SEGREDOS, interceptar: (a) => (a.at(-1)!.endsWith('esperar-banco') ? falha(erroEnorme(SEGREDOS.SENHA_DO_PACOTE)) : undefined),
    });
    const inicio = performance.now();
    const { motivoDaFalha } = await terminar((await criar()).id);
    expect(performance.now() - inicio).toBeLessThan(LIMITE_DO_ERRO_ENORME_MS);
    expect(motivoDaFalha).toMatch(/a causa$/);
    expect(motivoDaFalha).not.toMatch(/senha|inventada/);
  });

  it('nem o que falhou nos dados ou no agente, que só vai para o log', async () => {
    const dadosFicticios = join(pasta, 'dados.sql');
    writeFileSync(dadosFicticios, 'x');
    const doDado = montar({
      segredosDeTeste: async () => SEGREDOS, projeto: { dadosFicticios }, receita: { aplicarDados: 'aplicar' },
      interceptar: (a) => (a.at(-1)!.endsWith('aplicar') ? falha(SEGREDOS.SENHA_DO_PACOTE) : undefined),
    });
    await doDado.terminar((await doDado.criar()).id);
    const doAgente = montar({
      segredosDeTeste: async () => SEGREDOS,
      interceptar: (a) => (a.at(-1) === INICIAR_AGENTE ? falha(SEGREDOS.SENHA_DO_PACOTE) : undefined),
      conhecimento: async () => { throw new Error(SEGREDOS.SENHA_DO_PACOTE); },
    });
    await doAgente.terminar((await doAgente.criar()).id);
    expect(registro.mock.calls.length).toBeGreaterThanOrEqual(4);
    expect(JSON.stringify(registro.mock.calls)).toContain('***');
    expect(JSON.stringify(registro.mock.calls)).not.toContain('inventada');
  });

  it('o que não pode ser lido é percebido antes de criar a VM', async () => {
    const { criar, terminar, chamadas } = montar({ segredosDeTeste: async () => { throw new Error('não pôde ser lido'); } });
    expect(await terminar((await criar()).id)).toMatchObject({ estado: 'falhou', etapa: 'vm', motivoDaFalha: 'não pôde ser lido' });
    expect(chamadas.some(([operacao]) => operacao === 'copy')).toBe(false);
  });
});

describe('GerenteIncus: falhas na montagem', () => {
  it('o motivo vai para o log: o cliente não o vê, e "Tentar de novo" apaga a sala', async () => {
    const registro = vi.spyOn(console, 'error').mockImplementation(() => {});
    const { criar, terminar } = montar({ interceptar: (a) => (a.at(-1) === comAmbiente('esperar-banco') ? falha('porta em uso') : undefined) });
    const { id } = await criar();
    await terminar(id);
    const linhas = registro.mock.calls.map(([texto, ...valores]) => format(texto, ...valores));
    registro.mockRestore();
    expect(linhas).toEqual([expect.stringMatching(new RegExp(`${id}.*esperar-banco[^]*porta em uso`))]);
  });

  it('serviço que falha deixa a sala em falhou, com o comando e a saída de erro no motivo', async () => {
    const { criar, terminar, chamadas, instancias } = montar({
      interceptar: (a) => (a.at(-1) === comAmbiente('esperar-banco') ? falha('banco recusou a conexão') : undefined),
    });
    const { id } = await criar();
    const sala = await terminar(id);
    expect(sala).toMatchObject({ estado: 'falhou', etapa: 'servicos', commit: COMMIT });
    expect(sala.motivoDaFalha).toContain('esperar-banco');
    expect(sala.motivoDaFalha).toContain('banco recusou a conexão');
    expect(instancias.get(`sala-x-${id}`)?.config).toMatchObject({
      'user.api.estado': 'falhou',
      'user.api.motivo': sala.motivoDaFalha,
    });
    expect(chamadas.some((c) => c.at(-1) === SUBIR)).toBe(false);
  });

  it('serviço que passa do prazo deixa a sala em falhou, com o comando e o fim da saída', async () => {
    const { criar, terminar } = montar({
      prazoDoServicoMs: 5000,
      interceptar: async (a) => {
        if (a.at(-1) !== comAmbiente('esperar-banco')) return undefined;
        const segundos = Number(a[a.indexOf('timeout') + 2]);
        await new Promise((resolver) => setTimeout(resolver, segundos * 1000));
        return { codigo: 124, saida: 'sem resposta do banco\n', erro: '' };
      },
    });
    const sala = await terminar((await criar()).id);
    expect(sala).toMatchObject({ estado: 'falhou', etapa: 'servicos' });
    expect(sala.motivoDaFalha).toContain('O comando "esperar-banco" não terminou em 5 s');
    expect(sala.motivoDaFalha).toContain('sem resposta do banco');
  });

  it('prontidão que estoura o limite deixa a sala em falhou, com as 40 últimas linhas do journalctl', async () => {
    const linhas = Array.from({ length: 60 }, (_, i) => `registro ${i + 1};`);
    let verificacoes = 0;
    const { criar, terminar, chamadas } = montar({
      interceptar: (a) =>
        a.at(-1)!.startsWith('journalctl -u api-app')
          ? { codigo: 0, saida: `${linhas.join('\n')}\n`, erro: '' }
          : undefined,
      verificarProntidao: async () => {
        verificacoes++;
        return 500;
      },
    });
    const sala = await terminar((await criar()).id);
    expect(verificacoes).toBe(6);
    expect(sala).toMatchObject({ estado: 'falhou', etapa: 'aplicacao' });
    expect(sala.motivoDaFalha).toContain('10 s');
    expect(sala.motivoDaFalha).toContain('registro 21;');
    expect(sala.motivoDaFalha).toContain('registro 60;');
    expect(sala.motivoDaFalha).not.toContain('registro 20;');
    expect(chamadas.some((c) => c.at(-1) === 'journalctl -u api-app -n 40 --no-pager')).toBe(true);
  });

  it('limita o motivo em linhas e em tamanho, mantendo o comando', async () => {
    const enorme = Array.from({ length: 200 }, (_, i) => `linha ${i + 1}: ${'ç'.repeat(400)}`).join('\n');
    const { criar, terminar } = montar({
      interceptar: (a) => (a.at(-1) === comAmbiente('esperar-banco') ? falha(`${enorme}\n\u001b[31mfim\u001b[0m\0`) : undefined),
    });
    const { motivoDaFalha = '' } = await terminar((await criar()).id);
    expect(Buffer.byteLength(motivoDaFalha)).toBeLessThanOrEqual(8192);
    expect(motivoDaFalha).toContain('esperar-banco');
    expect(motivoDaFalha.endsWith('\nfim')).toBe(true);
    expect(motivoDaFalha).not.toContain('linha 100:');
    expect(motivoDaFalha).not.toContain('\uFFFD');
  });

  it('o token não aparece no motivo quando o git falha', async () => {
    const token = 'ghp_segredo123';
    const codificado = Buffer.from(`x-access-token:${token}`).toString('base64');
    const gitQueFalha = async () => falha(`fatal: ${token} e Basic ${codificado} recusados`);
    const { criar, terminar, instancias } = montar({
      obterCodigo: () => obterCodigo(gitQueFalha, projeto, token, join(pasta, 'dados')),
    });
    const { id } = await criar();
    const sala = await terminar(id);
    expect(sala).toMatchObject({ estado: 'falhou', etapa: 'codigo' });
    expect(sala.motivoDaFalha).toContain('recusados');
    const gravado = JSON.stringify([sala, instancias.get(`sala-x-${id}`)]);
    expect(gravado).not.toContain(token);
    expect(gravado).not.toContain(codificado);
  });

  it('falha antes de a instância existir fica em memória, sem ocupar a máquina, até ser encerrada', async () => {
    let falhar = true;
    const { gerente, criar, terminar, instancias } = montar({
      interceptar: ([operacao]) => (operacao === 'copy' && falhar ? falha('imagem ausente') : undefined),
    });
    const { id } = await criar();
    const sala = await terminar(id);
    expect(sala).toMatchObject({ estado: 'falhou', etapa: 'vm' });
    expect(sala.motivoDaFalha).toContain('imagem ausente');
    expect(instancias.size).toBe(0);
    expect(await gerente.listar()).toEqual([sala]);

    expect(await gerente.consultar()).toMatchObject({ salas: [{ sala }], ocupantes: [] });
    falhar = false;
    const nova = await criar();
    expect((await terminar(nova.id)).estado).toBe('pronta');
    await gerente.destruir(id);
    expect((await gerente.listar()).map((s) => s.id)).toEqual([nova.id]);
  });

  it('sem conseguir gravar a falha, a sala fica em falhou na memória', async () => {
    const { gerente, criar, terminar, instancias } = montar({
      interceptar: (a) =>
        a.at(-1) === comAmbiente('esperar-banco') || a.at(-1)!.startsWith('user.api.motivo') ? falha('disco cheio') : undefined,
    });
    const { id } = await criar();
    const sala = await terminar(id);
    expect(sala).toMatchObject({ estado: 'falhou', motivoDaFalha: expect.stringContaining('esperar-banco') });
    expect(instancias.get(`sala-x-${id}`)?.config?.['user.api.estado']).toBe('criando');
    expect(await gerente.listar()).toEqual([sala]);
    await gerente.destruir(id);
    expect(await gerente.listar()).toEqual([]);
    expect(instancias.size).toBe(0);
  });
});

describe('GerenteIncus: atualização do código', () => {
  it('não sobe os serviços quando a atualização falha', async () => {
    const { criar, terminar, chamadas } = montar({
      interceptar: (a) => (a.at(-1) === COMANDO_DE_ATUALIZACAO ? falha('sem o rascunho') : undefined),
    });
    const sala = await terminar((await criar()).id);
    expect(sala).toMatchObject({ estado: 'falhou', etapa: 'codigo' });
    expect(sala.motivoDaFalha).toContain('sem o rascunho');
    expect(chamadas.some((c) => c.at(-1) === comAmbiente('docker compose up -d'))).toBe(false);
  });
});

describe('GerenteIncus: várias salas', () => {
  const Y: Partial<Projeto> = { id: 'x-y', nome: 'Y', receita: 'outra' };

  it('duas montagens ao mesmo tempo, de projetos de id parecido: cada uma com a imagem, a receita e o nome dela', async () => {
    const { gerente, criar, terminar, chamadas, instancias, enviados } = montar();
    const [a, b] = await Promise.all([criar('00000001'), criar('00000002', Y)]);
    expect((await gerente.listar()).map(({ id, projetoId, estado }) => [id, projetoId, estado])).toEqual([
      ['00000001', 'x', 'criando'], ['00000002', 'x-y', 'criando'],
    ]);
    for (const { id } of [a, b]) expect((await terminar(id)).estado).toBe('pronta');
    expect([...instancias.keys()].sort()).toEqual(['sala-x-00000001', 'sala-x-y-00000002']);
    expect(chamadas).toContainEqual(['copy', 'api-base-x/pronta', 'sala-x-00000001', ...PLACA]);
    expect(chamadas).toContainEqual(['copy', 'api-base-x-y/pronta', 'sala-x-y-00000002', ...PLACA]);
    expect(enviados.filter(({ destino }) => destino === '/srv/iniciar-aplicacao.sh').map(({ conteudo }) => conteudo.split('exit 1\n')[1]).sort())
      .toEqual(['npm run dev -- --nome "a b"\n', 'subir outra\n']);
    expect((await gerente.consultar()).salas.map(({ sala, endereco, prontidao }) => [sala.projetoId, endereco?.porta, prontidao])).toEqual([
      ['x', 5133, { caminho: '/entrar', status: 200 }], ['x-y', 6000, { caminho: '/outra', status: 200 }],
    ]);
  });

  it('a falha de uma não toca na outra, nem o encerramento', async () => {
    const servico = trava<undefined>();
    let paradas = 0;
    const { gerente, criar, terminar, instancias, chamadas } = montar({
      interceptar: (a) => {
        if (a.at(-1) !== comAmbiente('esperar-banco')) return undefined;
        if (a[1] === 'sala-x-00000001') return falha('banco recusou');
        paradas++;
        return servico.aberta;
      },
    });
    for (const id of ['00000001', '00000002', '00000003']) await criar(id);
    expect(await terminar('00000001')).toMatchObject({ estado: 'falhou', etapa: 'servicos' });
    await ate(() => paradas === 2);
    await gerente.destruir('00000002');
    expect(await gerente.obter('00000003')).toMatchObject({ estado: 'criando', etapa: 'servicos' });
    servico.abrir(undefined);
    expect((await terminar('00000003')).estado).toBe('pronta');
    expect((await gerente.obter('00000001'))?.estado).toBe('falhou');
    expect([...instancias.keys()].sort()).toEqual(['sala-x-00000001', 'sala-x-00000003']);
    expect(chamadas.filter(([operacao]) => operacao === 'delete')).toEqual([['delete', 'sala-x-00000002', '--force']]);
  });

  it('o fim de uma montagem, com ou sem falha, não esquece as outras', async () => {
    const copia = trava<undefined>();
    const { gerente, criar, terminar, instancias } = montar({
      interceptar: (a) => {
        if (a[0] === 'copy' && a[2] === 'sala-x-00000001') return copia.aberta;
        return a[1] === 'sala-x-00000002' && a.at(-1) === comAmbiente('esperar-banco') ? falha('banco recusou') : undefined;
      },
    });
    for (const id of ['00000001', '00000002', '00000003']) {
      await criar(id);
      if (id === '00000001') continue;
      expect((await terminar(id)).estado).toBe(id === '00000002' ? 'falhou' : 'pronta');
      // Sem instância ainda, ela só existe no registro da montagem.
      expect(instancias.has('sala-x-00000001')).toBe(false);
      expect(await gerente.obter('00000001')).toMatchObject({ estado: 'criando', etapa: 'vm' });
    }
    copia.abrir(undefined);
    expect((await terminar('00000001')).estado).toBe('pronta');
  });

  it('o código é obtido um por vez em cada projeto, sem um projeto esperar pelo outro, nem uma falha travar a fila', async () => {
    const pedidos: { projeto: string; responder: (falhou?: boolean) => void }[] = [];
    const { criar, terminar } = montar({
      obterCodigo: ({ id }) => new Promise((resolver, rejeitar) => {
        pedidos.push({ projeto: id, responder: (falhou) => (falhou ? rejeitar(new Error('sem rede')) : resolver({ arquivoTar: novoPacote(), commit: COMMIT })) });
      }),
    });
    await criar('00000001');
    await ate(() => pedidos.length === 1);
    await criar('00000002');
    await criar('00000003', Y);
    await ate(() => pedidos.length === 2);
    await vi.advanceTimersByTimeAsync(1000);
    expect(pedidos.map(({ projeto: dele }) => dele)).toEqual(['x', 'x-y']);
    pedidos[0]!.responder(true);
    expect((await terminar('00000001')).estado).toBe('falhou');
    await ate(() => pedidos.length === 3);
    for (const { responder } of pedidos) responder();
    for (const id of ['00000002', '00000003']) expect((await terminar(id)).estado).toBe('pronta');
  });

  it('avisa o commit assim que o código chega, e uma falha ao guardá-lo não derruba a sala', async () => {
    const registro = vi.spyOn(console, 'error').mockImplementation(() => {});
    const avisos: unknown[] = [];
    const { gerente, criar, terminar } = montar({
      aoObterCodigo: async (...aviso) => {
        avisos.push([...aviso, (await gerente.obter(ID))?.etapa]);
        throw new Error('banco fora do ar');
      },
    });
    await criar(ID);
    expect((await terminar(ID)).estado).toBe('pronta');
    expect(avisos).toEqual([[ID, COMMIT, 'codigo']]);
    expect(registro).toHaveBeenCalledOnce();
    registro.mockRestore();
  });

  it('avisa de quem é o endereço antes de a aplicação responder', async () => {
    const ordem: unknown[] = [];
    const { criar, terminar } = montar({
      aoConhecerEndereco: (...aviso) => ordem.push(aviso),
      verificarProntidao: async () => (ordem.push('verificou'), 200),
    });
    await criar(ID);
    await terminar(ID);
    expect(ordem).toEqual([[ID, { host: '10.77.0.23', porta: 5133 }], 'verificou']);
  });

  it('o ambiente do agente é montado com o projeto da sala, e a falha dele não derruba a sala', async () => {
    const registro = vi.spyOn(console, 'error').mockImplementation(() => {});
    const pedidos: unknown[] = [];
    const { criar, terminar } = montar({
      montarAmbiente: async (salaId, { id }) => {
        pedidos.push([salaId, id]);
        throw new Error('Falta a chave da Anthropic.');
      },
    });
    await criar(ID, Y);
    expect((await terminar(ID)).estado).toBe('pronta');
    expect(pedidos).toEqual([[ID, 'x-y']]);
    expect(registro).toHaveBeenCalledOnce();
    registro.mockRestore();
  });

  it('a receita que não pode ser lida deixa a sala em falhou, com o motivo, sem criar instância', async () => {
    const { gerente, criar, terminar, chamadas } = montar();
    vi.spyOn((gerente as unknown as { d: { lerReceita: () => Receita } }).d, 'lerReceita')
      .mockImplementation(() => { throw new Error('A receita sumiu.'); });
    await criar(ID);
    expect(await terminar(ID)).toMatchObject({ estado: 'falhou', etapa: 'vm', motivoDaFalha: 'A receita sumiu.' });
    expect(chamadas.filter(([operacao]) => operacao !== 'query')).toEqual([]);
  });
});

describe('GerenteIncus: processos de apoio, ajuste e demonstração da receita', () => {
  const { apoio } = TELA_E_API;
  const ROTAS = [{ porta: 3001, caminhos: ['/api', '/imagens'] }];
  const subirApoio = (nome: string) =>
    `systemd-run --unit api-app-${nome} --uid sala --property PartOf=api-app.service --property Before=api-app.service ` +
    '--property Restart=always --property RestartSec=1 --property StartLimitIntervalSec=0 ' +
    `--property TimeoutStopSec=3 --property EnvironmentFile=/etc/api-app.env /bin/bash -l /srv/iniciar-aplicacao-${nome}.sh`;

  it('sobem antes da aplicação, cada um na unidade dele, e a sala leva os caminhos no endereço', async () => {
    const prontas: Endereco[] = [];
    const { gerente, criar, terminar, chamadas, enviados } = montar({ receita: { apoio }, aoFicarPronta: (_sala, endereco) => prontas.push(endereco) });
    await criar(ID);
    expect((await terminar(ID)).estado).toBe('pronta');
    const comandos = chamadas.map((c) => c.at(-1)!);
    expect(comandos.filter((c) => c.startsWith('systemd-run --unit api-app'))).toEqual([subirApoio('api'), subirApoio('fila'), SUBIR]);
    expect(enviados.find(({ destino }) => destino === '/srv/iniciar-aplicacao-api.sh')?.conteudo)
      .toBe('#!/bin/bash\ncd /srv/projeto || exit 1\ncd api && PORT=3001 npm start\n');
    const esperado = { host: '10.77.0.23', porta: 5133, apoio: ROTAS };
    expect(prontas).toEqual([esperado]);
    expect(await gerente.endereco(ID)).toEqual(esperado);
    await gerente.pausar(ID);
    expect((await gerente.retomar(ID)).endereco).toEqual(esperado);
  });

  it('a sala só fica pronta com todos aceitando conexão: os que têm caminhos, de fora da VM; os outros, de dentro', async () => {
    let recusas = 2;
    const { criar, terminar, chamadas } = montar({
      receita: { apoio },
      interceptar: (a) => (a.at(-1)!.includes('/dev/tcp/') && recusas-- > 0 ? { codigo: 1, saida: '3001\n', erro: '' } : undefined),
    });
    await criar(ID);
    expect((await terminar(ID)).estado).toBe('pronta');
    const consultas = chamadas.map((c) => c.at(-1)!).filter((c) => c.includes('/dev/tcp/'));
    expect(consultas).toHaveLength(3);
    expect(consultas[0]).toContain('for alvo in 10.77.0.23/3001 localhost/3002; do');
  });

  it('o que nunca aceita conexão é citado na falha, com o registro de todos', async () => {
    const { criar, terminar } = montar({
      receita: { apoio },
      interceptar: (a) => {
        const comando = a.at(-1)!;
        if (comando.includes('/dev/tcp/')) return { codigo: 1, saida: '3001\n', erro: '' };
        return comando.startsWith('journalctl -u api-app -u api-app-api -u api-app-fila -n 40') ? { codigo: 0, saida: 'erro da api\n', erro: '' } : undefined;
      },
    });
    await criar(ID);
    const sala = await terminar(ID);
    expect(sala).toMatchObject({ estado: 'falhou', etapa: 'aplicacao' });
    expect(sala.motivoDaFalha).toMatch(/processo de apoio "api" não aceitou conexão na porta 3001/);
    expect(sala.motivoDaFalha).toMatch(/0\.0\.0\.0[^]*erro da api/);
  });

  it('a consulta às portas, no shell de verdade, diz a primeira que não aceita', async () => {
    const servidor = createServer().listen(0, '127.0.0.1');
    await once(servidor, 'listening');
    const { port } = servidor.address() as AddressInfo;
    const consultar = (portas: number[]) => executarProcesso('bash', ['-c', comandoDasPortas(portas.map((porta) => ({ host: '127.0.0.1', porta })))]);
    expect(await consultar([port])).toEqual({ codigo: 0, saida: '', erro: '' });
    expect(await consultar([port, 1])).toEqual({ codigo: 1, saida: '1\n', erro: '' });
    servidor.close();
  });

  it('a configuração estragada na instância não leva o proxy a lugar nenhum', async () => {
    const { gerente, instalar } = montar();
    for (const apoio of ['x', [{ porta: 'x', caminhos: ['/api'] }], [{ porta: 3001, caminhos: '/api' }], [null]]) {
      instalar(NOME, { ...configPronta, 'user.api.aplicacao': JSON.stringify({ porta: 5133, caminho: '/', status: 200, apoio }) }, '10.77.0.9');
      expect(await gerente.endereco(ID)).toBeUndefined();
    }
  });

  it('o ajuste é enviado antes de o código ser atualizado, e o arquivo sai da VM depois', async () => {
    const { criar, terminar, chamadas, enviados } = montar({ receita: { ajuste: AJUSTE } });
    await criar(ID);
    expect((await terminar(ID)).estado).toBe('pronta');
    const onde = chamadas.findIndex((c) => c.at(-1) === `${NOME}/srv/ajuste.patch`);
    expect(chamadas[onde + 1]).toEqual(atualizar(NOME));
    expect(chamadas[onde + 2]).toEqual(comoRoot(NOME, 'rm -rf /srv/chegada /srv/ajuste.patch'));
    const enviado = enviados.find(({ destino }) => destino === '/srv/ajuste.patch')!;
    expect(enviado.conteudo).toBe(AJUSTE);
    expect(existsSync(enviado.origem)).toBe(false);
  });

  it('o ajuste que não se aplica mais diz isso no motivo da falha', async () => {
    const { criar, terminar } = montar({
      receita: { ajuste: AJUSTE },
      interceptar: (a) => (a.at(-1) === COMANDO_DE_ATUALIZACAO ? falha('error: patch failed: porta.txt:1\najuste-nao-se-aplica\n') : undefined),
    });
    await criar(ID);
    const { estado, etapa, motivoDaFalha } = await terminar(ID);
    expect([estado, etapa]).toEqual(['falhou', 'codigo']);
    expect(motivoDaFalha).toMatch(/^O ajuste .*não se aplica mais.*prepar.*\nerror: patch failed: porta\.txt:1$/i);
    expect(motivoDaFalha).not.toContain('commit-tree');
  });

  it('os comandos da montagem recebem as senhas da demonstração por arquivo, e a aplicação não', async () => {
    const demonstracao = { ...DEMONSTRACAO, usuarios: [{ perfil: 'A', usuario: 'a', senha: 'Senha#1' }, { perfil: 'B', usuario: 'b', senha: 'admin' }] };
    const [script, doProjeto] = [join(pasta, 'dados.sql'), join(pasta, 'demonstracao.json')];
    writeFileSync(script, 'select 1;');
    writeFileSync(doProjeto, JSON.stringify(demonstracao));
    for (const [id, daReceita, projeto] of [['00000001', { demonstracao }, {}], ['00000002', {}, { demonstracao: doProjeto }]] as const) {
      const { criar, terminar, chamadas, enviados } = montar({ receita: { ...daReceita, aplicarDados: 'aplicar' }, projeto: { ...projeto, dadosFicticios: script } });
      await criar(id);
      expect((await terminar(id)).estado).toBe('pronta');
      const conteudo = (nome: string) => enviados.find(({ destino }) => destino === `/srv/envio-do-ambiente/${nome}`)?.conteudo;
      expect(conteudo('api-montagem.env')).toBe(`${conteudo('api-app.env')}DEMONSTRACAO_SENHA_1="Senha#1"\nDEMONSTRACAO_SENHA_2="admin"\n`);
      const comandos = chamadas.map((c) => c.at(-1)!);
      for (const comando of ['docker compose up -d', 'esperar-banco', 'aplicar']) {
        expect(comandos).toContain(`set -a; . /etc/api-montagem.env || exit 1; set +a\n${comando}`);
      }
      expect(comandos).toContain(SUBIR); // com o arquivo da aplicação
      expect(comandos.indexOf('rm -f /etc/api-montagem.env')).toBeGreaterThan(comandos.findIndex((c) => c.endsWith('\naplicar')));
      expect(comandos.indexOf('rm -f /etc/api-montagem.env')).toBeLessThan(comandos.indexOf(INICIAR_AGENTE));
      expect(JSON.stringify(chamadas)).not.toContain('Senha#1');
    }
  });

  it('as senhas da demonstração não aparecem no motivo da falha', async () => {
    const { criar, terminar } = montar({
      receita: { demonstracao: DEMONSTRACAO },
      interceptar: (a) => (a.at(-1)!.endsWith('esperar-banco') ? falha('login recusado: senha-de-mentira-1') : undefined),
    });
    await criar(ID);
    const { motivoDaFalha } = await terminar(ID);
    expect(motivoDaFalha).toContain('login recusado: ***');
  });

  it('o arquivo de demonstração que não pode ser lido não impede a sala', async () => {
    const aviso = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const arquivo = join(pasta, 'demonstracao.json');
    writeFileSync(arquivo, '{"senha-inventada');
    const { criar, terminar } = montar({ projeto: { demonstracao: arquivo } });
    await criar(ID);
    expect((await terminar(ID)).estado).toBe('pronta');
    expect(aviso.mock.calls.flat().join(' ')).toMatch(/demonstração/);
    expect(aviso.mock.calls.flat().join(' ')).not.toContain('senha-inventada');
    aviso.mockRestore();
  });

  it('a demonstração da receita vai num arquivo só do dono; a do projeto vale mais', async () => {
    const doProjeto = join(pasta, 'demonstracao.json');
    writeFileSync(doProjeto, '{"do":"projeto"}');
    for (const [id, demonstracao, conteudo] of [
      ['00000001', undefined, JSON.stringify(DEMONSTRACAO)], ['00000002', doProjeto, '{"do":"projeto"}'],
    ] as const) {
      let modo = 0;
      const { criar, terminar, chamadas, enviados } = montar({
        receita: { demonstracao: DEMONSTRACAO }, projeto: { demonstracao },
        interceptar: (a) => { if (a.at(-1)!.endsWith('envio-do-agente/demonstracao.json')) modo = statSync(a[2]!).mode & 0o777; return undefined; },
      });
      await criar(id);
      expect((await terminar(id)).estado).toBe('pronta');
      expect(enviados.filter(({ destino }) => destino.endsWith('/demonstracao.json')).map((e) => e.conteudo)).toEqual([conteudo]);
      if (!demonstracao) expect(modo).toBe(0o600);
      expect(JSON.stringify(chamadas)).not.toContain('senha-de-mentira');
    }
  });
});

describe('GerenteIncus: consultar', () => {
  it('traz as salas, quem ocupa a máquina e os projetos com imagem base pronta, numa listagem só', async () => {
    const { gerente, instalar, instancias, chamadas } = montar();
    instalar('sala-x-00000001', { ...configPronta, 'user.api.estado': 'falhou' });
    instalar('sala-x-00000002', null); // em criação ou remoção no Incus
    instalar('outra-vm', {});
    instalar('api-base-y', {}); // ligada: a imagem ainda está sendo construída
    instancias.set('api-base-x', { status: 'Stopped', config: {} });
    instancias.set('api-base-x-y', { status: 'Stopped', config: null });
    const { salas, ocupantes, imagens } = await gerente.consultar();
    expect(salas.map(({ sala }) => sala.id)).toEqual(['00000001']);
    expect(ocupantes).toEqual(['00000001', '00000002']);
    expect(imagens).toEqual(['x']);
    expect(chamadas.filter(([, alvo]) => !alvo!.endsWith('/state'))).toEqual([CONSULTA]);
  });

  it('a imagem que some por um instante, no meio de uma troca, continua constando; a que sumiu de fato, não', async () => {
    let agora = 1_000_000;
    const { gerente, instancias } = montar({ agora: () => agora });
    const imagens = async () => (await gerente.consultar()).imagens;
    instancias.set('api-base-x', { status: 'Stopped', config: {} });
    expect(await imagens()).toEqual(['x']);
    instancias.delete('api-base-x');
    agora += 90_000;
    expect(await imagens()).toEqual(['x']);
    agora += 60_000;
    expect(await imagens()).toEqual([]);
  });

  /** Uma listagem que já saiu do Incus, com o que havia então, e só chega quando `abrir` é chamada. */
  function comListagemAtrasada(opcoes: Opcoes = {}) {
    const chegada = trava();
    let atrasar = false;
    let atrasada = false;
    const montado = montar({
      ...opcoes,
      interceptar: async (a) => {
        if (a[0] === 'query' && atrasar) {
          atrasar = false;
          const saida = JSON.stringify([...montado.instancias].map(([name, { status, config }]) => ({ name, status, config, state: null })));
          atrasada = true;
          await chegada.aberta;
          return { codigo: 0, saida, erro: '' };
        }
        return opcoes.interceptar?.(a);
      },
    });
    return {
      ...montado,
      consultarComAtraso: async () => {
        atrasar = true;
        const consulta = montado.gerente.consultar();
        await ate(() => atrasada);
        return { consulta, abrir: () => chegada.abrir() };
      },
    };
  }

  it('a listagem que começou antes de a instância existir e terminou depois da montagem ainda traz a sala', async () => {
    const { gerente, criar, consultarComAtraso } = comListagemAtrasada();
    await criar(ID);
    const { consulta, abrir } = await consultarComAtraso();
    await ate(() => (gerente as unknown as { montagens: Map<string, unknown> }).montagens.size === 0);
    abrir();
    const { salas, ocupantes } = await consulta;
    expect(salas.map(({ sala }) => [sala.id, sala.estado])).toEqual([[ID, 'pronta']]);
    expect(ocupantes).toEqual([ID]);
  });

  it('a sala que falhou e a que foi encerrada durante a listagem aparecem como ficaram', async () => {
    const parado = trava<undefined>();
    let esperando = false;
    const { gerente, criar, consultarComAtraso } = comListagemAtrasada({
      interceptar: (a) => {
        if (a.at(-1) !== comAmbiente('esperar-banco')) return undefined;
        if (a[1] === 'sala-x-00000001') return (async () => (await parado.aberta, falha('banco recusou')))();
        esperando = true;
        return new Promise(() => {});
      },
    });
    await criar('00000001');
    await criar('00000002');
    await ate(() => esperando);
    const { consulta, abrir } = await consultarComAtraso();
    parado.abrir(undefined);
    await ate(async () => (await gerente.obter('00000001'))?.estado === 'falhou');
    await gerente.destruir('00000002');
    abrir();
    const { salas, ocupantes } = await consulta;
    expect(salas.map(({ sala }) => [sala.id, sala.estado])).toEqual([['00000001', 'falhou']]);
    expect(ocupantes).toEqual(['00000001']);
  });

  it('a sala sem a porta gravada, da fatia anterior, aparece, mas sem endereço', async () => {
    const { gerente, instalar } = montar();
    for (const aplicacao of [undefined, '{quebrado', '{"porta":"x"}', '[]']) {
      const { 'user.api.aplicacao': _antiga, ...config } = configPronta;
      instalar(NOME, { ...config, ...(aplicacao && { 'user.api.aplicacao': aplicacao }) }, '10.77.0.9');
      const { salas } = await gerente.consultar();
      expect(salas).toEqual([{ sala: expect.objectContaining({ id: ID, estado: 'pronta' }) }]);
    }
  });
});

describe('GerenteIncus: destruir', () => {
  it('remove a instância', async () => {
    const { gerente, instalar, instancias, chamadas } = montar();
    instalar(NOME, configPronta);
    await gerente.destruir(ID);
    expect(chamadas).toContainEqual(['delete', NOME, '--force']);
    expect(instancias.size).toBe(0);
  });

  it('não faz nada quando a sala não existe, nem alcança a sala de outro projeto', async () => {
    const { gerente, instalar, instancias } = montar();
    instalar(`sala-x-outro-${ID}`, configPronta); // a configuração diz que o projeto é outro
    await gerente.destruir(ID);
    await gerente.destruir(`outro-${ID}`);
    expect(instancias.size).toBe(1);
  });

  it.each([
    ['a cópia', (a: string[]) => a[0] === 'copy'],
    ['a gravação da configuração', (a: string[]) => a[0] === 'config'],
    ['o início', (a: string[]) => a[0] === 'start'],
    ['o envio do pacote', (a: string[]) => a[0] === 'file'],
    ['um serviço', (a: string[]) => a.at(-1) === comAmbiente('esperar-banco')],
    ['a subida da aplicação', (a: string[]) => a.at(-1) === SUBIR],
    ['a instalação do agente', (a: string[]) => a.at(-1) === INSTALACAO_DO_AGENTE],
    ['o início do agente', (a: string[]) => a.at(-1) === INICIAR_AGENTE],
  ])('durante %s cancela a montagem, e uma nova criar funciona', async (_caso, eOPasso) => {
    const passo = trava();
    let parado = false;
    const { gerente, criar, instancias, chamadas, terminar } = montar({
      interceptar: async (argumentos) => {
        if (parado || !eOPasso(argumentos)) return undefined;
        parado = true;
        await passo.aberta;
        return undefined;
      },
      obterCodigo: async () => ({ arquivoTar: novoPacote(), commit: COMMIT }),
    });
    const { id } = await criar();
    await ate(() => parado);
    const destruicao = gerente.destruir(id);
    // A cópia não pode ser interrompida: a remoção espera por ela. Nos demais passos, não.
    if (chamadas.at(-1)![0] !== 'copy') await destruicao;
    passo.abrir();
    await destruicao;
    expect(instancias.size).toBe(0);

    await vi.advanceTimersByTimeAsync(5000);
    await new Promise((resolver) => setImmediate(resolver));
    // A montagem não tenta mais nada nessa instância depois da remoção.
    const remocao = chamadas.findIndex(([operacao]) => operacao === 'delete');
    expect(chamadas.slice(remocao + 1).filter((c) => c.join(' ').includes(id))).toEqual([]);
    expect(await gerente.listar()).toEqual([]);

    const nova = await criar();
    expect((await terminar(nova.id)).estado).toBe('pronta');
    expect([...instancias.keys()]).toEqual([`sala-x-${nova.id}`]);
  });

  it('durante obterCodigo descarta o pacote, e a nova sala só obtém o código depois', async () => {
    const primeira = trava<{ arquivoTar: string; commit: string }>();
    const pacoteAntigo = novoPacote();
    let chamadasDeCodigo = 0;
    const { gerente, criar, enviados, terminar, chamadas } = montar({
      obterCodigo: () => {
        chamadasDeCodigo++;
        if (chamadasDeCodigo === 1) return primeira.aberta;
        return Promise.resolve({ arquivoTar: novoPacote(), commit: COMMIT });
      },
    });
    const { id } = await criar();
    await ate(() => chamadasDeCodigo === 1);
    await gerente.destruir(id);
    const nova = await criar();
    await ate(() => chamadas.some((c) => c[2] === `sala-x-${nova.id}` && c[3] === 'user.api.etapa=codigo'));
    expect(chamadasDeCodigo).toBe(1);
    primeira.abrir({ arquivoTar: pacoteAntigo, commit: 'antigo' });
    expect(await terminar(nova.id)).toMatchObject({ estado: 'pronta', commit: COMMIT });
    expect(existsSync(pacoteAntigo)).toBe(false);
    expect(enviados.map((e) => e.origem)).not.toContain(pacoteAntigo);
  });

  it('durante a espera da prontidão para de verificar', async () => {
    let verificacoes = 0;
    const { gerente, criar } = montar({
      verificarProntidao: async () => {
        verificacoes++;
        return undefined;
      },
    });
    const { id } = await criar();
    await ate(() => verificacoes === 2);
    await gerente.destruir(id);
    await vi.advanceTimersByTimeAsync(20_000);
    expect(verificacoes).toBe(2);
    expect(await gerente.obter(id)).toBeUndefined();
  });

  it('que não consegue remover a sala em criação a deixa em falhou, e pode ser repetido', async () => {
    let falhar = true;
    const passo = trava<undefined>();
    let parado = false;
    const { gerente, criar, instancias } = montar({
      interceptar: (a) => {
        if (a[0] === 'delete' && falhar) return falha('volume ocupado');
        if (a.at(-1) !== comAmbiente('esperar-banco')) return undefined;
        parado = true;
        return passo.aberta;
      },
    });
    const { id } = await criar();
    await ate(() => parado);
    await expect(gerente.destruir(id)).rejects.toThrow('volume ocupado');
    passo.abrir(undefined);
    expect(await gerente.obter(id)).toMatchObject({
      estado: 'falhou',
      motivoDaFalha: expect.stringContaining('volume ocupado'),
    });
    falhar = false;
    await gerente.destruir(id);
    expect(instancias.size).toBe(0);
    expect(await gerente.listar()).toEqual([]);
  });

  it('durante a gravação de pronta, se a remoção falhar, a sala continua em falhou', async () => {
    const gravacao = trava<undefined>();
    let parado = false;
    const { gerente, criar } = montar({
      interceptar: (a) => {
        if (a[0] === 'delete') return falha('volume ocupado');
        if (a.at(-1) !== 'user.api.estado=pronta') return undefined;
        parado = true;
        return gravacao.aberta;
      },
    });
    const { id } = await criar();
    await ate(() => parado);
    await expect(gerente.destruir(id)).rejects.toThrow('volume ocupado');
    gravacao.abrir(undefined);
    await new Promise((resolver) => setImmediate(resolver));
    expect(await gerente.obter(id)).toMatchObject({
      estado: 'falhou',
      motivoDaFalha: expect.stringContaining('volume ocupado'),
    });
  });

  it('a remoção que não termina é interrompida no limite, a sala continua listada, e tentar de novo funciona', async () => {
    let presa = true;
    const { gerente, instalar, instancias } = montar({ interceptar: (a) => (a[0] === 'delete' && presa ? new Promise(() => {}) : undefined) });
    instalar(NOME, configPronta);
    const inicio = Date.now();
    let fim: unknown;
    void gerente.destruir(ID, 20_000).catch((erro: unknown) => (fim = erro));
    await ate(() => fim);
    expect(fim).toBeInstanceOf(Error);
    expect(Date.now() - inicio).toBeLessThanOrEqual(20_200);
    expect((await gerente.listar()).map(({ id }) => id)).toEqual([ID]);
    presa = false;
    await gerente.destruir(ID, 20_000);
    expect(instancias.size).toBe(0);
  });

  it('o `incus delete` recebe só o tempo que falta', async () => {
    const { gerente, instalar, cliente } = montar();
    instalar(NOME, configPronta);
    const remover = vi.spyOn(cliente, 'remover');
    await gerente.destruir(ID, 20_000);
    expect(remover.mock.calls[0]![1]).toBeGreaterThan(0);
    expect(remover.mock.calls[0]![1]).toBeLessThanOrEqual(20_000);
  });

  it('a cópia que não termina também: a sala fica em falhou, e é removida quando a cópia acabar', async () => {
    const copia = trava();
    const { gerente, criar, instancias, chamadas } = montar({
      interceptar: async (a) => { if (a[0] === 'copy') await copia.aberta; return undefined; },
    });
    const { id } = await criar();
    await ate(() => chamadas.some(([o]) => o === 'copy'));
    let fim: unknown;
    void gerente.destruir(id, 20_000).catch((erro: unknown) => (fim = erro));
    await ate(() => fim);
    expect(await gerente.obter(id)).toMatchObject({ estado: 'falhou' });
    copia.abrir();
    await ate(() => instancias.size === 1);
    expect(await gerente.listar()).toMatchObject([{ id, estado: 'falhou' }]);
    expect((await gerente.consultar()).ocupantes).toEqual([id]);
    await gerente.destruir(id, 20_000);
    expect([instancias.size, await gerente.listar()]).toEqual([0, []]);
  });

  it('duas vezes ao mesmo tempo não falha', async () => {
    const { gerente, instalar, instancias } = montar();
    instalar(NOME, configPronta);
    await Promise.all([gerente.destruir(ID), gerente.destruir(ID)]);
    expect(instancias.size).toBe(0);
  });
});

describe('GerenteIncus: salas existentes', () => {
  it('listar e obter reconstroem a sala a partir das chaves user.api.* da instância', async () => {
    const { gerente, instalar } = montar();
    instalar('api-base-x', {});
    instalar(NOME, configPronta);
    const esperada: Sala = {
      id: ID,
      projetoId: 'x',
      branch: 'main',
      commit: COMMIT,
      estado: 'pronta',
      criadaEm: '2026-12-24T10:00:00.000Z',
      temposMs: { vm: 1000, codigo: 2000 },
    };
    expect(await gerente.listar()).toEqual([esperada]);
    expect(await gerente.obter(ID)).toEqual(esperada);
    expect(await gerente.obter('99999999')).toBeUndefined();
  });

  it('o projeto vem da configuração, e a instância cujo nome não combina com ele é ignorada', async () => {
    const { gerente, criar, instalar, terminar, chamadas } = montar();
    for (const nome of [`sala-x-y-${ID}`, `sala-x-${ID}-${ID}`, `sala-xy-${ID}`, `sala-x-${ID}0`, `outra-sala-x-${ID}`]) {
      instalar(nome, { ...configPronta, 'user.api.estado': 'criando' });
    }
    expect(await gerente.listar()).toEqual([]);
    await gerente.recuperar();
    expect(chamadas.filter(([operacao]) => operacao !== 'query')).toEqual([]);
    instalar(`sala-x-y-${ID}`, { ...configPronta, 'user.api.projeto': 'x-y' });
    expect(await gerente.listar()).toMatchObject([{ id: ID, projetoId: 'x-y' }]);
    const { id } = await criar();
    expect((await terminar(id)).estado).toBe('pronta');
  });

  it('instância com config nula, em criação ou remoção no Incus, é ignorada e nunca apagada', async () => {
    const { gerente, criar, instalar, terminar, instancias, chamadas } = montar();
    instalar(NOME, null);
    expect(await gerente.listar()).toEqual([]);
    expect(await gerente.endereco(ID)).toBeUndefined();
    await gerente.recuperar();
    const { id } = await criar();
    expect((await terminar(id)).estado).toBe('pronta');
    expect(instancias.has(NOME)).toBe(true);
    expect(chamadas.filter(([operacao]) => operacao === 'delete')).toEqual([]);
  });

  it('instância sem user.api.estado conta como criando, e sem user.api.projeto não se adivinha o projeto', async () => {
    const { gerente, criar, instalar } = montar();
    instalar(NOME, { 'user.api.tempos': '{quebrado' });
    expect(await gerente.obter(ID)).toEqual({
      id: ID, projetoId: '', branch: '', commit: '', estado: 'criando', criadaEm: '', temposMs: {},
    });
    await gerente.destruir(ID);
    expect(await gerente.listar()).toEqual([]);
  });

  it('endereco devolve { host: ipv4, porta: receita.porta } para sala pronta e undefined para as demais', async () => {
    const { gerente, instalar } = montar();
    instalar(NOME, configPronta, '10.77.0.9');
    expect(await gerente.endereco(ID)).toEqual({ host: '10.77.0.9', porta: 5133 });
    instalar(NOME, configPronta);
    expect(await gerente.endereco(ID)).toBeUndefined();
    for (const estado of ['criando', 'pausada', 'falhou']) {
      instalar(NOME, { ...configPronta, 'user.api.estado': estado }, '10.77.0.9');
      expect(await gerente.endereco(ID)).toBeUndefined();
    }
    expect(await gerente.endereco('99999999')).toBeUndefined();
  });

  it('consultar traz o endereço e a prontidão só da sala pronta', async () => {
    const { gerente, instalar, chamadas } = montar();
    instalar('sala-x-00000001', { ...configPronta, 'user.api.estado': 'criando' }, '10.77.0.8');
    instalar(NOME, configPronta, '10.77.0.9');
    const { salas } = await gerente.consultar();
    expect(salas.map(({ sala, endereco, prontidao }) => [sala.id, endereco, prontidao])).toEqual([
      ['00000001', undefined, undefined],
      [ID, { host: '10.77.0.9', porta: 5133 }, { caminho: '/entrar', status: 200 }],
    ]);
    expect(chamadas.filter(([, alvo]) => !alvo!.endsWith('/state'))).toEqual([CONSULTA]);
  });

  const pausada = { ...configPronta, 'user.api.estado': 'pausada' };
  const mudancas = (chamadas: string[][]) => chamadas.filter(([operacao]) => operacao !== 'query');
  const acertoDoRelogio = (chamadas: string[][]) => chamadas.map((argumentos) => argumentos.at(-1)!).filter((c) => c.includes('date'));

  it('pausar grava pausada antes de congelar a VM', async () => {
    const { gerente, instalar, chamadas, instancias } = montar();
    instalar(NOME, { ...configPronta });
    await gerente.pausar(ID);
    expect((await gerente.obter(ID))?.estado).toBe('pausada');
    expect(instancias.get(NOME)?.status).toBe('Frozen');
    expect(mudancas(chamadas)).toEqual([['config', 'set', NOME, 'user.api.estado=pausada'], ['pause', NOME]]);
  });

  it('retomar descongela, acerta o relógio pelo da workstation e só volta a pronta quando a aplicação responde', async () => {
    const respostas = [undefined, 503, 200];
    const estados: unknown[] = [];
    const enderecos: unknown[] = [];
    const { gerente, instalar, chamadas, instancias } = montar({
      agora: () => 1_766_650_000_250, // parado: a resposta certa vem antes do prazo
      aoConhecerEndereco: (...argumentos) => enderecos.push(argumentos),
      verificarProntidao: async (endereco, caminho) => {
        expect([endereco, caminho]).toEqual([{ host: '10.77.0.9', porta: 5133 }, '/entrar']);
        estados.push(instancias.get(NOME)?.config?.['user.api.estado']);
        return respostas.shift();
      },
    });
    instalar(NOME, { ...pausada }, '10.77.0.9');
    instancias.get(NOME)!.status = 'Frozen';
    const retomada = gerente.retomar(ID);
    let pronta: unknown;
    void retomada.then((resultado) => (pronta = resultado));
    await ate(() => pronta);
    expect(pronta).toMatchObject({
      sala: { id: ID, estado: 'pronta' }, endereco: { host: '10.77.0.9', porta: 5133 }, prontidao: { caminho: '/entrar', status: 200 },
    });
    expect(estados).toEqual(['pausada', 'pausada', 'pausada']);
    expect(enderecos[0]).toEqual([ID, { host: '10.77.0.9', porta: 5133 }]);
    expect((await gerente.obter(ID))?.estado).toBe('pronta');
    const [descongelar, ...outras] = mudancas(chamadas);
    expect(descongelar).toEqual(['resume', NOME]);
    expect(acertoDoRelogio(outras)).toEqual([expect.stringContaining('date -u -s @1766650000.250')]);
    expect(outras.at(-1)).toEqual(['config', 'set', NOME, 'user.api.estado=pronta']);
  });

  it('pausar que falha no Incus volta a pronta; se a VM congelou assim mesmo, vale a pausa', async () => {
    let congelou = false;
    const { gerente, instalar, instancias } = montar({
      interceptar: ([operacao]) => {
        if (operacao !== 'pause') return undefined;
        if (congelou) instancias.get(NOME)!.status = 'Frozen';
        return falha('sem resposta');
      },
    });
    instalar(NOME, { ...configPronta });
    await expect(gerente.pausar(ID)).rejects.toThrow('sem resposta');
    expect((await gerente.obter(ID))?.estado).toBe('pronta');
    // O Incus pode dar erro depois de gravar: foi o que fez com a VM congelada por fora.
    const { gerente: outro, instalar: por, instancias: delas } = montar({
      interceptar: (a) => {
        if (!a.at(-1)!.endsWith('=pausada')) return undefined;
        delas.get(NOME)!.config!['user.api.estado'] = 'pausada';
        return falha('sem agente');
      },
    });
    por(NOME, { ...configPronta });
    await expect(outro.pausar(ID)).rejects.toThrow('sem agente');
    expect((await outro.obter(ID))?.estado).toBe('pronta');
    congelou = true;
    await gerente.pausar(ID);
    expect((await gerente.obter(ID))?.estado).toBe('pausada');
  });

  it.each<[string, Opcoes]>([
    ['não descongela', { interceptar: ([operacao]) => (operacao === 'resume' ? falha('ocupada') : undefined) }],
    ['não acerta o relógio', { interceptar: (a) => (a.at(-1)!.includes('date') ? falha('ocupada') : undefined) }],
    ['não tem a aplicação de volta no prazo', { verificarProntidao: async () => 500 }],
  ])('a retomada que %s deixa a sala pausada e congelada', async (_caso, opcoes) => {
    const { gerente, instalar, instancias } = montar(opcoes);
    instalar(NOME, { ...pausada }, '10.77.0.9');
    instancias.get(NOME)!.status = 'Frozen';
    let falhou: unknown;
    void gerente.retomar(ID).catch((erro: unknown) => (falhou = erro));
    await ate(() => falhou);
    expect(String(falhou)).toMatch(/ocupada|não voltou a responder/);
    expect(instancias.get(NOME)).toMatchObject({ status: 'Frozen', config: { 'user.api.estado': 'pausada' } });
  });

  it('a retomada desiste quando a sala vai ser encerrada', async () => {
    const { gerente, instalar, instancias } = montar({ verificarProntidao: async () => undefined });
    instalar(NOME, { ...pausada }, '10.77.0.9');
    instancias.get(NOME)!.status = 'Frozen';
    const desistencia = new AbortController();
    let falhou: unknown;
    void gerente.retomar(ID, desistencia.signal).catch((erro: unknown) => (falhou = erro));
    await ate(() => instancias.get(NOME)?.status === 'Running');
    const antes = Date.now();
    desistencia.abort();
    await ate(() => falhou);
    expect(Date.now() - antes).toBeLessThan(5000);
    expect(instancias.get(NOME)).toMatchObject({ config: { 'user.api.estado': 'pausada' } });
  });

  it('a que ficou descongelada, com a plataforma parada no meio, também é retomada', async () => {
    const { gerente, instalar } = montar();
    instalar(NOME, { ...pausada }, '10.77.0.9');
    expect(await gerente.retomar(ID)).toMatchObject({ sala: { estado: 'pronta' } });
  });

  it('só pausa sala pronta e só retoma sala pausada', async () => {
    const { gerente, instalar } = montar();
    await expect(gerente.pausar(ID)).rejects.toThrow(`A sala ${ID} não existe.`);
    instalar(NOME, { ...configPronta });
    await expect(gerente.retomar(ID)).rejects.toThrow('pronta');
    instalar(NOME, { ...configPronta, 'user.api.estado': 'falhou' });
    await expect(gerente.pausar(ID)).rejects.toThrow('falhou');
  });

  it('recuperar congela de novo a sala pausada que a plataforma tinha descongelado', async () => {
    const { gerente, instalar, instancias } = montar();
    instalar(NOME, { ...pausada });
    instalar('sala-x-00000002', { ...configPronta });
    await gerente.recuperar();
    expect(instancias.get(NOME)?.status).toBe('Frozen');
    expect(instancias.get('sala-x-00000002')?.status).toBe('Running');
  });

  it('sem saber se a VM congelou, a sala fica pausada, e "Continuar" a traz de volta', async () => {
    const registro = vi.spyOn(console, 'error').mockImplementation(() => {});
    let congelando = false;
    const { gerente, instalar, instancias } = montar({
      interceptar: ([operacao]) => {
        if (operacao === 'pause') {
          congelando = true;
          instancias.get(NOME)!.status = 'Frozen';
          return falha('passou do prazo');
        }
        return congelando && operacao === 'query' ? falha('sem conexão') : undefined;
      },
    });
    instalar(NOME, { ...configPronta }, '10.77.0.9');
    await gerente.pausar(ID);
    congelando = false;
    expect((await gerente.obter(ID))?.estado).toBe('pausada');
    expect(registro.mock.calls.flat().join(' ')).toContain('passou do prazo');
    expect(await gerente.retomar(ID)).toMatchObject({ sala: { estado: 'pronta' } });
    expect(instancias.get(NOME)?.status).toBe('Running');
    registro.mockRestore();
  });

  it('a que consta como pronta, com a VM congelada, é uma sala pausada, também depois de recuperar', async () => {
    let responde = false;
    const { gerente, instalar, instancias } = montar({ verificarProntidao: async () => (responde ? 200 : 500) });
    instalar(NOME, { ...configPronta }, '10.77.0.9');
    instancias.get(NOME)!.status = 'Frozen';
    await gerente.recuperar();
    const [{ sala, endereco }] = (await gerente.consultar()).salas as [{ sala: Sala; endereco?: Endereco }];
    expect([sala.estado, endereco]).toEqual(['pausada', undefined]);
    let falhou: unknown;
    void gerente.retomar(ID).catch((erro: unknown) => (falhou = erro));
    await ate(() => falhou);
    expect(instancias.get(NOME)?.status).toBe('Frozen'); // a retomada que falha a congela de novo
    responde = true;
    expect(await gerente.retomar(ID)).toMatchObject({ sala: { estado: 'pronta' } });
    expect(instancias.get(NOME)?.status).toBe('Running');
  });

  describe('arrumar', () => {
    it('congela de novo a pausada que ficou ligada depois de guardar as alterações', async () => {
      const registro = vi.spyOn(console, 'error').mockImplementation(() => {});
      let falhar = true;
      const { gerente, instalar, instancias } = montar({ interceptar: ([o]) => (falhar && o === 'pause' ? falha('ocupado') : undefined) });
      instalar(NOME, { ...pausada });
      instalar('sala-x-00000002', { ...configPronta });
      instancias.get(NOME)!.status = 'Frozen';
      await gerente.guardarAlteracoes(ID, join(pasta, 'a.patch'));
      expect(instancias.get(NOME)?.status).toBe('Running');
      await gerente.arrumar();
      expect(instancias.get(NOME)?.status).toBe('Running');
      falhar = false;
      await gerente.arrumar();
      expect(instancias.get(NOME)?.status).toBe('Frozen');
      expect(instancias.get('sala-x-00000002')?.status).toBe('Running');
      registro.mockRestore();
    });

    it.each(['arrumar', 'recuperar'] as const)('%s não congela a sala que está sendo retomada, nem a que acabou de ser', async (operacao) => {
      const listagem = trava<undefined>();
      const prontidao = trava<number>();
      let segurar = false;
      const { gerente, instalar, instancias, chamadas } = montar({
        interceptar: async (a) => {
          if (!segurar || a[1] !== CONSULTA[1]) return undefined;
          segurar = false;
          const saida = JSON.stringify([...instancias].map(([name, { status, config }]) => ({ name, status, config })));
          await listagem.aberta;
          return { codigo: 0, saida, erro: '' };
        },
        verificarProntidao: () => prontidao.aberta,
      });
      instalar(NOME, { ...pausada }, '10.77.0.9');
      instancias.get(NOME)!.status = 'Frozen';
      const retomada = gerente.retomar(ID);
      await ate(() => instancias.get(NOME)?.status === 'Running');
      await gerente[operacao](); // no meio dela
      segurar = true;
      const arrumacao = gerente[operacao](); // com uma listagem de antes de ela terminar
      await ate(() => !segurar);
      prontidao.abrir(200);
      let voltou: unknown;
      void retomada.then((pronta) => (voltou = pronta));
      await ate(() => instancias.get(NOME)?.config?.['user.api.estado'] === 'pronta' || !segurar);
      listagem.abrir(undefined);
      await ate(() => voltou);
      await arrumacao;
      expect(chamadas.filter(([o]) => o === 'pause')).toEqual([]);
      expect(instancias.get(NOME)?.status).toBe('Running');
    });
  });

  it.each([1, 2])('a retomada que começa na consulta %i de recuperar termina com a VM ligada', async (vez) => {
    let consultas = 0;
    let retomada: Promise<unknown> | undefined;
    const { gerente, instalar, instancias } = montar({
      interceptar: async (a) => {
        if (a[1] === CONSULTA[1] && ++consultas === vez) retomada = gerente.retomar(ID).catch((erro: unknown) => erro);
        await new Promise((resolver) => setImmediate(resolver));
        return undefined;
      },
    });
    instalar(NOME, { ...pausada }, '10.77.0.9'); // ligada: a plataforma parou no meio de alguma coisa
    let pronto = false;
    void gerente.recuperar().then(async () => { await (retomada ??= gerente.retomar(ID)); pronto = true; });
    await ate(() => pronto);
    expect(await retomada).toMatchObject({ sala: { estado: 'pronta' } });
    expect(instancias.get(NOME)).toMatchObject({ status: 'Running', config: { 'user.api.estado': 'pronta' } });
  });

  describe('VM desligada', () => {
    const PARTIDA = 'user.api.partida';

    it('a sala pausada ou pronta aparece como desligada; as outras, não', async () => {
      const { gerente, instalar, instancias } = montar();
      const estados = ['pronta', 'pausada', 'falhou', 'criando'];
      for (const [i, estado] of estados.entries()) {
        instalar(`sala-x-0000000${i}`, { ...configPronta, 'user.api.estado': estado });
        instancias.get(`sala-x-0000000${i}`)!.status = 'Stopped';
      }
      expect((await gerente.listar()).map(({ estado }) => estado)).toEqual(['desligada', 'desligada', 'falhou', 'criando']);
      await expect(gerente.retomar('00000001')).rejects.toThrow('desligada');
    });

    it.each(['Error', 'Unknown', 'Running', 'Starting'])('o estado %s do Incus não é tomado por VM desligada', async (status) => {
      const { gerente, instalar, instancias } = montar();
      instalar(NOME, { ...configPronta }, '10.77.0.9');
      instancias.get(NOME)!.status = status;
      expect((await gerente.obter(ID))?.estado).toBe('pronta');
    });

    it('a sala guarda em que partida da workstation foi ligada; religada em outra, está sem a aplicação, e é desligada', async () => {
      const { gerente, criar, terminar, instancias, instalar } = montar({ partida: 'esta' });
      await criar(ID);
      expect((await terminar(ID)).estado).toBe('pronta');
      expect(instancias.get(NOME)?.config?.[PARTIDA]).toBe('esta');
      instalar('sala-x-00000002', { ...configPronta, [PARTIDA]: 'outra' }, '10.77.0.9');
      instalar('sala-x-00000003', { ...configPronta }); // de antes de a partida ser guardada
      const { salas } = await gerente.consultar();
      expect(salas.map(({ sala, endereco }) => [sala.id, sala.estado, endereco?.host])).toEqual([
        [ID, 'pronta', expect.anything()], ['00000002', 'desligada', undefined], ['00000003', 'pronta', undefined],
      ]);
      await gerente.arrumar();
      expect([...instancias.values()].map(({ status }) => status)).toEqual(['Running', 'Stopped', 'Running']);
    });

    it('ligada só para guardar as alterações, continua desligada, mesmo se a plataforma parar no meio', async () => {
      const estados: unknown[] = [];
      const { gerente, instalar, instancias } = montar({
        interceptar: ([operacao]) => {
          if (operacao === 'start') estados.push(instancias.get(NOME)?.config?.['user.api.estado']);
          return undefined;
        },
      });
      instalar(NOME, { ...configPronta }, '10.77.0.9');
      instancias.get(NOME)!.status = 'Stopped';
      await gerente.guardarAlteracoes(ID, join(pasta, 'a.patch'));
      expect(estados).toEqual(['desligada']);
      instancias.get(NOME)!.status = 'Running';
      expect((await gerente.obter(ID))?.estado).toBe('desligada');
    });

    it('quem desiste de guardar não espera o agente da VM', async () => {
      const { gerente, instalar, instancias } = montar({ interceptar: ([o]) => (o === 'exec' ? falha('sem agente') : undefined) });
      instalar(NOME, { ...pausada });
      instancias.get(NOME)!.status = 'Stopped';
      const desistencia = new AbortController();
      let falhou: unknown;
      void gerente.guardarAlteracoes(ID, join(pasta, 'a.patch'), desistencia.signal).catch((erro: unknown) => (falhou = erro));
      await ate(() => instancias.get(NOME)?.status === 'Running');
      const antes = Date.now();
      desistencia.abort();
      await ate(() => falhou);
      expect(Date.now() - antes).toBeLessThan(5000);
    });
  });

  describe('VM que ainda está ligando', () => {
    const DIFF = /diff-tree/;
    const DE_OUTRA_PARTIDA = { ...configPronta, 'user.api.partida': 'outra' };

    it.each([
      ['religada pelo Incus', DE_OUTRA_PARTIDA],
      ['que outra operação ligou', { ...configPronta, 'user.api.estado': 'desligada' }],
    ])('a desligada, %s: guardar espera o agente da VM', async (_caso, config) => {
      let tentativas = 0;
      const { gerente, instalar } = montar({
        partida: 'esta', interceptar: ([o]) => (o === 'exec' && ++tentativas <= 5 ? falha("VM agent isn't currently running") : undefined),
      });
      instalar(NOME, { ...config });
      let fim: unknown;
      void gerente.guardarAlteracoes(ID, join(pasta, 'a.patch')).then((v) => (fim = v), (erro: unknown) => (fim = erro));
      await ate(() => fim !== undefined);
      expect(fim).toBe(true);
      expect(readFileSync(join(pasta, 'a.patch'), 'utf8')).toMatch(/^diff/);
    });

    /** Um `incus start` que só termina com `ligou`; até lá, o Incus recusa mexer na VM. */
    function comInicioPreso() {
      const ligou = trava();
      let ligando = false;
      const montado = montar({
        interceptar: async ([o]) => {
          if (o === 'start' && ligando) return falha('Instance is busy running a "start" operation');
          if (o === 'start') {
            ligando = true;
            await ligou.aberta;
            ligando = false;
          }
          return o === 'delete' && ligando ? falha('Instance is busy running a "start" operation') : undefined;
        },
      });
      montado.instalar(NOME, { ...pausada });
      montado.instancias.get(NOME)!.status = 'Stopped';
      const desistencia = new AbortController();
      const guarda = montado.gerente.guardarAlteracoes(ID, join(pasta, 'a.patch'), desistencia.signal).catch((erro: unknown) => erro);
      return { ...montado, ligou, guarda, desistencia, ligando: () => ligando };
    }

    it('encerrar a que se desistiu de guardar no meio do início espera a VM ligar para removê-la', async () => {
      const { gerente, instancias, ligou, guarda, desistencia, ligando } = comInicioPreso();
      await ate(ligando);
      desistencia.abort();
      let fim: unknown;
      void gerente.destruir(ID).then(() => (fim = 'removida'), (erro: unknown) => (fim = erro));
      await vi.advanceTimersByTimeAsync(3000);
      expect(fim).toBeUndefined();
      ligou.abrir();
      await ate(() => fim);
      expect([fim, instancias.size]).toEqual(['removida', 0]);
      expect(await guarda).toBeInstanceOf(Error);
    });

    it('se a VM não termina de ligar, encerrar falha em até 20 s, em vez de esperar para sempre', async () => {
      const { gerente, ligou, desistencia, ligando } = comInicioPreso();
      await ate(ligando);
      desistencia.abort();
      const inicio = Date.now();
      let fim: unknown;
      void gerente.destruir(ID).catch((erro: unknown) => (fim = erro));
      await ate(() => fim);
      expect(String(fim)).toContain('busy');
      expect(Date.now() - inicio).toBeLessThanOrEqual(20_000);
      ligou.abrir();
    });

    it('a remoção recusada logo depois do início é repetida', async () => {
      let recusas = 2;
      const { gerente, instancias, ligou, desistencia, ligando, cliente } = comInicioPreso();
      const remover = cliente.remover.bind(cliente);
      cliente.remover = async (nome) => { if (recusas-- > 0) throw new Error('busy'); return remover(nome); };
      await ate(ligando);
      desistencia.abort();
      let fim: unknown;
      void gerente.destruir(ID).then(() => (fim = 'removida'), (erro: unknown) => (fim = erro));
      ligou.abrir();
      await ate(() => fim);
      expect([fim, instancias.size]).toEqual(['removida', 0]);
    });

    it('quem guarda depois de outro ter desistido aproveita o mesmo início', async () => {
      const { gerente, chamadas, ligou, desistencia, ligando } = comInicioPreso();
      await ate(ligando);
      desistencia.abort();
      let fim: unknown;
      void gerente.guardarAlteracoes(ID, join(pasta, 'b.patch')).then((v) => (fim = v), (erro: unknown) => (fim = erro));
      await ate(() => chamadas.filter(([o]) => o === 'query').length >= 2);
      ligou.abrir();
      await ate(() => fim !== undefined);
      expect(fim).toBe(true);
      expect(chamadas.filter(([o]) => o === 'start')).toHaveLength(1);
      expect(chamadas.filter((c) => DIFF.test(c.at(-1)!))).toHaveLength(1);
    });

    it('quem já desistiu não começa a ligar a VM', async () => {
      const desistencia = new AbortController();
      const { gerente, instalar, instancias, chamadas } = montar({
        interceptar: (a) => { if (a.at(-1) === 'user.api.estado=desligada') desistencia.abort(); return undefined; },
      });
      instalar(NOME, { ...pausada });
      instancias.get(NOME)!.status = 'Stopped';
      await expect(gerente.guardarAlteracoes(ID, join(pasta, 'a.patch'), desistencia.signal)).rejects.toThrow();
      expect(chamadas.filter(([o]) => o === 'start')).toEqual([]);
    });
  });

  it('aguardarParada espera a VM que arrumar está parando, e só ela', async () => {
    const parou = trava<undefined>();
    let parando = false;
    const { gerente, instalar } = montar({ interceptar: ([o]) => { if (o !== 'stop') return undefined; parando = true; return parou.aberta; } });
    instalar(NOME, { ...configPronta, 'user.api.estado': 'desligada' });
    await gerente.aguardarParada(ID);
    const arrumacao = gerente.arrumar();
    await ate(() => parando);
    await gerente.aguardarParada('00000002');
    let livre = false;
    const espera = gerente.aguardarParada(ID).then(() => (livre = true));
    await vi.advanceTimersByTimeAsync(1000);
    expect(livre).toBe(false);
    parou.abrir(undefined);
    await Promise.all([espera, arrumacao]);
  });

  it.each(['retomar', 'guardarAlteracoes'] as const)('%s: a VM congelada só volta depois de a sala constar como pausada', async (operacao) => {
    let recusar = true;
    const { gerente, instalar, instancias } = montar({
      interceptar: (a) => (recusar && a.at(-1) === 'user.api.estado=pausada' ? falha('sem espaço') : undefined),
    });
    instalar(NOME, { ...configPronta }, '10.77.0.9'); // consta como pronta
    instancias.get(NOME)!.status = 'Frozen';
    const agir = () => (operacao === 'retomar' ? gerente.retomar(ID) : gerente.guardarAlteracoes(ID, join(pasta, 'a.patch')));
    await expect(agir()).rejects.toThrow('sem espaço');
    expect(instancias.get(NOME)?.status).toBe('Frozen');
    expect((await gerente.obter(ID))?.estado).toBe('pausada');
    recusar = false;
    await agir();
    expect(instancias.get(NOME)?.status).toBe(operacao === 'retomar' ? 'Running' : 'Frozen');
  });

  it('o Incus que dá erro depois de gravar não impede a retomada', async () => {
    const { gerente, instalar, instancias } = montar({
      interceptar: (a) => {
        if (a.at(-1) !== 'user.api.estado=pausada') return undefined;
        instancias.get(NOME)!.config!['user.api.estado'] = 'pausada';
        return falha('sem agente');
      },
    });
    instalar(NOME, { ...configPronta }, '10.77.0.9');
    instancias.get(NOME)!.status = 'Frozen';
    expect(await gerente.retomar(ID)).toMatchObject({ sala: { estado: 'pronta' } });
  });

  describe('guardar as alterações', () => {
    const destino = () => join(pasta, 'dados', 'salas', ID, 'alteracoes.patch');
    const DIFF = 'git -c core.fsmonitor=false diff-tree -p --binary --no-ext-diff --no-textconv refs/sala/inicio HEAD';

    it('grava o diff da sala pronta, pedido pelo usuário da sala e com prazo, num arquivo só do dono', async () => {
      const { gerente, instalar, chamadas } = montar();
      instalar(NOME, { ...configPronta });
      expect(await gerente.guardarAlteracoes(ID, destino())).toBe(true);
      expect(readFileSync(destino(), 'utf8')).toBe('diff --git a/x b/x\n');
      expect(statSync(destino()).mode & 0o777).toBe(0o600);
      expect(statSync(dirname(destino())).mode & 0o777).toBe(0o700);
      expect(mudancas(chamadas)).toEqual([[
        'exec', NOME, '--cwd', '/srv/projeto', '--env', 'HOME=/home/sala', '--', 'timeout', '--kill-after=10', '60',
        'setpriv', '--reuid', '1500', '--regid', '1500', '--init-groups', 'bash', '-lc', DIFF,
      ]]);
    });

    it.each(['Frozen', 'Stopped'])('a VM %s é ligada só para isso e volta a como estava, dê certo ou não', async (status) => {
      let falhar = false;
      const { gerente, instalar, instancias } = montar({ interceptar: (a) => (falhar && a.at(-1) === DIFF ? falha('git quebrou') : undefined) });
      instalar(NOME, { ...pausada }, '10.77.0.9');
      instancias.get(NOME)!.status = status;
      const estado = status === 'Frozen' ? 'pausada' : 'desligada';
      expect(await gerente.guardarAlteracoes(ID, destino())).toBe(true);
      expect(instancias.get(NOME)).toMatchObject({ status, config: { 'user.api.estado': estado } });
      falhar = true;
      await expect(gerente.guardarAlteracoes(ID, destino())).rejects.toThrow('git quebrou');
      expect(instancias.get(NOME)).toMatchObject({ status, config: { 'user.api.estado': estado } });
      // O que já estava guardado continua, e nada fica pela metade.
      expect(readFileSync(destino(), 'utf8')).toBe('diff --git a/x b/x\n');
      expect(readdirSync(dirname(destino()))).toEqual(['alteracoes.patch']);
    });

    it('não segue um link que esteja no lugar do arquivo, nem no do temporário', async () => {
      const { gerente, instalar } = montar();
      instalar(NOME, { ...configPronta });
      const alheio = join(pasta, 'alheio');
      writeFileSync(alheio, 'intacto');
      mkdirSync(dirname(destino()), { recursive: true });
      for (const nome of [destino(), `${destino()}.tmp`]) symlinkSync(alheio, nome);
      await gerente.guardarAlteracoes(ID, destino());
      expect(readFileSync(alheio, 'utf8')).toBe('intacto');
      expect(lstatSync(destino()).isFile()).toBe(true);
      expect(readdirSync(dirname(destino()))).toEqual(['alteracoes.patch']);
    });

    it('a que nunca ficou pronta, ou não existe, não tem o que guardar', async () => {
      const { gerente, instalar, chamadas } = montar();
      expect(await gerente.guardarAlteracoes(ID, destino())).toBeUndefined();
      for (const estado of ['criando', 'falhou']) {
        instalar(NOME, { ...configPronta, 'user.api.estado': estado });
        expect(await gerente.guardarAlteracoes(ID, destino())).toBeUndefined();
      }
      expect(mudancas(chamadas)).toEqual([]);
      expect(existsSync(dirname(destino()))).toBe(false);
    });
  });

  describe('guardar os commits', () => {
    const destino = () => join(pasta, 'dados', 'salas', ID, 'commits.bundle');

    it('como as alterações: pelo usuário da sala, com prazo, num arquivo só do dono', async () => {
      const incus = montar();
      incus.instalar(NOME, { ...configPronta });
      expect(await incus.gerente.guardarCommits(ID, destino())).toBe('commits');
      expect(statSync(destino()).mode & 0o777).toBe(0o600);
      const [chamada] = mudancas(incus.chamadas);
      expect(chamada!.slice(0, -1)).toEqual([
        'exec', NOME, '--cwd', '/srv/projeto', '--env', 'HOME=/home/sala', '--', 'timeout', '--kill-after=10', '60',
        'setpriv', '--reuid', '1500', '--regid', '1500', '--init-groups', 'bash', '-lc',
      ]);
      expect(chamada!.at(-1)).toContain('bundle create - HEAD ^refs/sala/origem');
    });

    it.each(['Frozen', 'Stopped'])('a VM %s é ligada só para isso e volta a como estava', async (status) => {
      const { gerente, instalar, instancias } = montar();
      instalar(NOME, { ...pausada }, '10.77.0.9');
      instancias.get(NOME)!.status = status;
      expect(await gerente.guardarCommits(ID, destino())).toBe('commits');
      expect(instancias.get(NOME)!.status).toBe(status);
    });

    it('a que nunca ficou pronta, ou não existe, não tem commits', async () => {
      const { gerente, instalar } = montar();
      expect(await gerente.guardarCommits(ID, destino())).toBeUndefined();
      instalar(NOME, { ...configPronta, 'user.api.estado': 'falhou' });
      expect(await gerente.guardarCommits(ID, destino())).toBeUndefined();
    });
  });

  it('a sala montada antes do portão não é usada: a subida avisa, e ela aparece sem endereço e pode ser encerrada', async () => {
    const aviso = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const { gerente, instalar, instancias } = montar();
    const { 'user.api.portao': _marca, ...antiga } = configPronta;
    instalar('sala-x-00000001', antiga, '10.77.0.5');
    instalar('sala-x-00000002', { ...antiga, 'user.api.estado': 'falhou' }, '10.77.0.6');
    instalar('sala-x-00000003', configPronta, '10.77.0.7');
    await gerente.recuperar();
    expect(aviso).toHaveBeenCalledOnce();
    expect(format(...aviso.mock.calls[0]!)).toMatch(/00000001.*versão anterior.*[Ee]ncerre/);
    expect((await gerente.consultar()).salas.map(({ sala, endereco }) => [sala.id, sala.estado, endereco?.host])).toEqual([
      ['00000001', 'pronta', undefined], ['00000002', 'falhou', undefined], ['00000003', 'pronta', '10.77.0.7'],
    ]);
    await gerente.destruir('00000001');
    expect(instancias.has('sala-x-00000001')).toBe(false);
    aviso.mockRestore();
  });

  it('recuperar segue com as outras salas quando uma não pode ser gravada', async () => {
    const registro = vi.spyOn(console, 'error').mockImplementation(() => {});
    const { gerente, instalar } = montar({
      interceptar: (a) => (a[0] === 'config' && a[2] === 'sala-x-00000001' ? falha('ocupada') : undefined),
    });
    for (const id of ['00000001', '00000002']) instalar(`sala-x-${id}`, { ...configPronta, 'user.api.estado': 'criando' });
    await gerente.recuperar();
    expect((await gerente.listar()).map(({ estado }) => estado)).toEqual(['criando', 'falhou']);
    expect(registro).toHaveBeenCalledOnce();
    registro.mockRestore();
  });

  it('recuperar transforma em falhou toda sala em criando, e só elas', async () => {
    const { gerente, instalar } = montar();
    instalar('sala-x-00000001', { ...configPronta, 'user.api.estado': 'criando', 'user.api.etapa': 'servicos' });
    instalar('sala-x-00000002', {});
    instalar('sala-x-00000003', { ...configPronta });
    instalar('sala-x-00000004', { ...configPronta, 'user.api.estado': 'pausada' });
    await gerente.recuperar();
    const motivoDaFalha = 'A plataforma reiniciou durante a criação.';
    expect(await gerente.listar()).toMatchObject([
      { estado: 'falhou', motivoDaFalha, etapa: 'servicos' },
      { estado: 'falhou', motivoDaFalha },
      { estado: 'pronta' },
      { estado: 'pausada' },
    ]);
  });

  it('com o Incus fora do ar na subida, recuperar vale na primeira consulta que der certo', async () => {
    let foraDoAr = true;
    const { gerente, criar, instalar, chamadas } = montar({
      interceptar: ([operacao]) => (foraDoAr && operacao === 'query' ? falha('sem conexão') : operacao === 'copy' ? new Promise(() => {}) : undefined),
    });
    instalar('sala-x-00000001', { ...configPronta, 'user.api.estado': 'criando' });
    await expect(gerente.recuperar()).rejects.toThrow('sem conexão');
    await expect(gerente.consultar()).rejects.toThrow('sem conexão');
    foraDoAr = false;
    await criar('00000002');
    const estados = async () => (await gerente.consultar()).salas.map(({ sala }) => [sala.id, sala.estado]);
    expect(await estados()).toEqual([['00000001', 'falhou'], ['00000002', 'criando']]);
    // Só uma vez: a que ficar em criação depois disso é de outra história.
    instalar('sala-x-00000003', { ...configPronta, 'user.api.estado': 'criando' });
    chamadas.length = 0;
    expect(await estados()).toEqual([['00000001', 'falhou'], ['00000003', 'criando'], ['00000002', 'criando']]);
    expect(chamadas.filter(([, alvo]) => !alvo!.endsWith('/state'))).toEqual([CONSULTA]);
  });

  it('recuperar não toca na sala cuja criação começou durante a listagem', async () => {
    const [listagem, vm] = [trava<undefined>(), trava<undefined>()];
    const { gerente, criar, instancias } = montar({
      interceptar: ([operacao]) => (operacao === 'query' ? listagem.aberta : operacao === 'start' ? vm.aberta : undefined),
    });
    const recuperacao = gerente.recuperar();
    await criar(ID);
    await ate(() => instancias.get(NOME)?.config?.['user.api.estado'] === 'criando');
    listagem.abrir(undefined);
    await recuperacao;
    expect(instancias.get(NOME)?.config?.['user.api.estado']).toBe('criando');
    await gerente.destruir(ID);
    vm.abrir(undefined);
  });
});

describe('GerenteIncus: a imagem e a prova', () => {
  it('a receita é lida e a imagem é copiada na mesma vez, e o resto da montagem já não a segura', async () => {
    const passos: string[] = [];
    const { criar, terminar } = montar({
      usarImagem: async (projetoId, usar) => {
        passos.push(`pegou ${projetoId}`);
        const feito = await usar();
        passos.push('soltou');
        return feito;
      },
      segredosDeTeste: async () => (passos.push('segredos'), {}),
      interceptar: ([operacao]) => {
        if (operacao === 'copy' || operacao === 'start') passos.push(operacao);
        return undefined;
      },
    });
    await terminar((await criar()).id);
    expect(passos).toEqual(['pegou x', 'segredos', 'copy', 'soltou', 'start']);
  });

  it('a sala cancelada enquanto espera a imagem não chega a ser copiada', async () => {
    const vez = trava();
    const { criar, gerente, chamadas } = montar({ usarImagem: async (_id, usar) => { await vez.aberta; return usar(); } });
    await criar(ID);
    await gerente.destruir(ID);
    vez.abrir();
    await new Promise((resolver) => setImmediate(resolver));
    expect(chamadas.filter(([operacao]) => operacao === 'copy')).toEqual([]);
    expect(await gerente.listar()).toEqual([]);
  });

  it('a VM de prova parte da candidata, já nasce marcada, e é montada como uma sala', async () => {
    const { gerente, criar, terminar, chamadas } = montar({ prova: true });
    await criar(ID);
    expect(await terminar(ID)).toMatchObject({ estado: 'pronta', projetoId: 'x' });
    expect(chamadas.find(([operacao]) => operacao === 'copy')).toEqual(expect.arrayContaining(['copy', 'api-nova-x/pronta', `prova-x-${ID}`, '--config', 'user.api.prova=1', 'eth0,security.ipv4_filtering=true']));
    expect(await gerente.endereco(ID)).toMatchObject({ host: '10.77.0.23', porta: 5133 });
    await gerente.destruir(ID);
    expect(await gerente.listar()).toEqual([]);
  });

  it('na prova, o serviço que não inicia é uma falha, sem os segredos', async () => {
    const { criar, terminar } = montar({
      prova: true, segredosDeTeste: async () => ({ SENHA: 'segredo-inventado' }),
      interceptar: (argumentos) => (argumentos.at(-1) === INICIAR_AGENTE ? falha('quebrou com segredo-inventado') : undefined),
    });
    await criar(ID);
    const sala = await terminar(ID);
    expect(sala).toMatchObject({ estado: 'falhou', etapa: 'agente', motivoDaFalha: expect.stringContaining('quebrou com ***') });
  });

  it('na prova, a falha dos dados e a do serviço trazem o que o comando escreveu, sem os segredos', async () => {
    const segredosDeTeste = async () => ({ SENHA: 'segredo-inventado' });
    const dadosFicticios = join(pasta, 'dados.sql');
    writeFileSync(dadosFicticios, 'x');
    const dados = montar({
      prova: true, segredosDeTeste, projeto: { dadosFicticios }, receita: { aplicarDados: 'aplicar' },
      interceptar: (argumentos) => (argumentos.at(-1)?.endsWith('aplicar') ? falha('relation "clientes" does not exist segredo-inventado') : undefined),
    });
    await dados.criar(ID);
    expect(await dados.terminar(ID)).toMatchObject({ etapa: 'dados', motivoDaFalha: expect.stringMatching(/relation "clientes" does not exist \*\*\*/) });

    const servico = montar({
      prova: true, segredosDeTeste,
      interceptar: (argumentos) => {
        if (argumentos.at(-1) === INICIAR_AGENTE) return falha('o serviço não subiu');
        return argumentos.at(-1)?.startsWith('journalctl -u api-agente') ? { codigo: 0, saida: 'Cannot find module segredo-inventado\n', erro: '' } : undefined;
      },
    });
    await servico.criar(ID);
    expect(await servico.terminar(ID)).toMatchObject({ motivoDaFalha: expect.stringMatching(/o serviço não subiu[^]*Cannot find module \*\*\*/) });
  });

  it('a prova e a candidata em construção ocupam a máquina, mas não aparecem como salas; e a prova não vê as salas', async () => {
    const instalar = (de: ReturnType<typeof montar>) => {
      de.instalar(NOME, configPronta, '10.77.0.5');
      de.instalar('prova-x-0000000a', { ...configPronta, 'user.api.prova': '1' }, '10.77.0.6');
      de.instalar('prova-x-0000000b', null);
      de.instalar('prova-x-0000000c', configPronta); // sem a marca, não é desta plataforma
      de.instalar('api-nova-x', { 'user.api.imagem': 'v1' });
      de.instalar('api-nova-y', {});
      de.instalar('preparo-x-0000000d', { 'user.api.preparo': '1' }); // o mesmo projeto: uma vaga só
      de.instalar('preparo-w-0000000e', { 'user.api.preparo': '1' });
      de.instalar('preparo-v-0000000f', {});
      de.instancias.set('preparo-u-0000000f', { status: 'Stopped', config: { 'user.api.preparo': '1' } }); // espera uma resposta
      de.instancias.set('api-nova-z', { status: 'Stopped', config: { 'user.api.imagem': 'v1' } }); // construída, só ocupa disco
    };
    const salas = montar();
    instalar(salas);
    const { salas: vistas, ocupantes } = await salas.gerente.consultar();
    expect(vistas.map(({ sala }) => sala.id)).toEqual([ID]);
    expect(ocupantes.sort()).toEqual([ID, 'preparo:x', 'preparo:w'].sort());
    await salas.gerente.recuperar();
    await salas.gerente.destruir('0000000a');
    expect(salas.instancias.has('prova-x-0000000a')).toBe(true);

    const prova = montar({ prova: true });
    instalar(prova);
    expect((await prova.gerente.listar()).map(({ id }) => id)).toEqual(['0000000a']);
    await prova.gerente.destruir(ID);
    expect(prova.instancias.has(NOME)).toBe(true);
  });
});
