import { existsSync, mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { format } from 'node:util';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Resultado } from '../../src/comando.js';
import type { Projeto } from '../../src/projetos/projetos.js';
import type { Receita } from '../../src/receita.js';
import { obterCodigo } from '../../src/salas/codigo.js';
import { INSTALACAO_DO_AGENTE, montarAmbienteDoAgente } from '../../src/salas/agente.js';
import { ErroDeSalaExistente, type Endereco, type Sala } from '../../src/salas/gerente.js';
import { GerenteIncus } from '../../src/salas/gerente-incus.js';
import { COMANDO_DE_ATUALIZACAO } from '../../src/salas/imagem-base.js';
import { incusFalso } from '../apoio/incus-falso.js';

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
  "systemd-run --unit api-app --uid sala --property TimeoutStopSec=3 --setenv HOME=/home/sala --setenv AMBIENTE=Development " +
  "--setenv DOTNET_NOLOGO=1 --setenv 'FRASE=d'\\''água $HOME' /bin/bash -l /srv/iniciar-aplicacao.sh";

const CHAVE = 'sk-ant-segredo';
const TOKEN_DO_AGENTE = 'token-secreto-da-sala';
const PASTA_DE_ENVIO = 'rm -rf /srv/envio-do-agente && install -d -m 700 -o root -g root /srv/envio-do-agente';
const INICIAR_AGENTE =
  'systemd-run --unit api-agente --uid sala --working-directory /srv/agente ' +
  '--property EnvironmentFile=/etc/api-agente.env --property Restart=on-failure --property RestartSec=2 ' +
  '--property TimeoutStopSec=15 node src/principal.ts';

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

// Avança o relógio falso até a condição valer.
async function ate(condicao: () => unknown): Promise<void> {
  for (let i = 0; i < 3000; i++) {
    if (await condicao()) return;
    await new Promise((resolver) => setImmediate(resolver));
    await vi.advanceTimersByTimeAsync(100);
  }
  throw new Error('A condição não foi atendida.');
}

function trava<T = void>() {
  let abrir!: (valor: T) => void;
  const aberta = new Promise<T>((resolver) => (abrir = resolver));
  return { aberta, abrir };
}

interface Opcoes {
  interceptar?: Parameters<typeof incusFalso>[0];
  obterCodigo?: () => Promise<{ arquivoTar: string; commit: string }>;
  verificarProntidao?: (endereco: { host: string; porta: number }, caminho: string) => Promise<number | undefined>;
  agora?: () => number;
  prazoDoServicoMs?: number;
  agenteResponde?: (host: string, salaId: string) => Promise<boolean>;
  aoFicarPronta?: (sala: Sala, endereco: Endereco) => void;
  projeto?: Partial<Projeto>;
  receita?: Partial<Receita>;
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
    projeto: { ...projeto, ...opcoes.projeto },
    receita: { ...receita, ...opcoes.receita },
    obterCodigo: opcoes.obterCodigo ?? (async () => ({ arquivoTar: pacote, commit: COMMIT })),
    verificarProntidao: opcoes.verificarProntidao ?? (async () => 200),
    agora: opcoes.agora,
    prazoDoServicoMs: opcoes.prazoDoServicoMs,
    agente: {
      empacotar: async (destino) => writeFileSync(destino, 'pacote do agente'),
      montarAmbiente: () => montarAmbienteDoAgente({ chave: CHAVE, token: TOKEN_DO_AGENTE, projeto, receita }),
      responde: opcoes.agenteResponde ?? (async () => true),
    },
    aoFicarPronta: opcoes.aoFicarPronta,
  });
  const terminar = async (id: string) => {
    let sala: Sala | undefined;
    await ate(async () => (sala = await gerente.obter(id))?.estado !== 'criando');
    return sala!;
  };
  const instalar = (nome: string, config: Record<string, string> | null, ipv4?: string) =>
    incus.instancias.set(nome, { status: 'Running', config, ipv4 });
  return { ...incus, gerente, pacote, terminar, instalar };
}

const configPronta = {
  'user.api.projeto': 'x',
  'user.api.branch': 'main',
  'user.api.commit': COMMIT,
  'user.api.estado': 'pronta',
  'user.api.etapa': 'aplicacao',
  'user.api.criada-em': '2026-12-24T10:00:00.000Z',
  'user.api.tempos': '{"vm":1000,"codigo":2000}',
};
const ID = '1a2b3c4d';
const NOME = `sala-x-${ID}`;

describe('GerenteIncus: criar', () => {
  it('devolve a sala em criando, com id de 8 hexadecimais, antes de a instância existir', async () => {
    const copia = trava();
    const { gerente, terminar } = montar({
      interceptar: async ([operacao]) => (operacao === 'copy' ? (await copia.aberta, undefined) : undefined),
    });
    const sala = await gerente.criar();
    expect(sala.id).toMatch(/^[0-9a-f]{8}$/);
    expect(sala).toEqual({
      id: sala.id,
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
    const { gerente, terminar, chamadas, enviados, pacote, instancias } = montar({
      verificarProntidao: async (endereco, caminho) => {
        verificacoes.push([Date.now(), endereco, caminho]);
        const resposta = respostas[verificacoes.length - 1];
        if (resposta instanceof Error) throw resposta;
        return resposta;
      },
    });
    const { id } = await gerente.criar();
    const sala = await terminar(id);
    expect(sala).toMatchObject({ estado: 'pronta', commit: COMMIT });
    expect(sala.etapa).toBeUndefined();

    const nome = `sala-x-${id}`;
    const montagem = chamadas.filter(([operacao]) => operacao !== 'list' && operacao !== 'config');
    const roteiro = enviados[1]!.origem;
    expect(montagem).toEqual([
      ['copy', 'api-base-x/pronta', nome],
      ['start', nome],
      ['exec', nome, '--', 'true'],
      ['file', 'push', pacote, `${nome}/tmp/projeto.tar.gz`],
      comoRoot(nome, CHEGADA),
      atualizar(nome),
      comoRoot(nome, 'rm -rf /srv/chegada'),
      comoSala(nome, 'docker compose up -d'),
      comoSala(nome, 'esperar-banco'),
      ['file', 'push', roteiro, `${nome}/srv/iniciar-aplicacao.sh`],
      comoRoot(nome, SUBIR),
      comoRoot(nome, PASTA_DE_ENVIO),
      ['file', 'push', enviados[2]!.origem, `${nome}/srv/envio-do-agente/agente.tar.gz`],
      ['file', 'push', enviados[3]!.origem, `${nome}/srv/envio-do-agente/api-agente.env`],
      comoRoot(nome, INSTALACAO_DO_AGENTE),
      comoRoot(nome, INICIAR_AGENTE),
    ]);
    expect(enviados[1]!.conteudo).toBe('#!/bin/bash\ncd /srv/projeto\nexec npm run dev -- --nome "a b"\n');

    // As chaves já conhecidas são gravadas entre a cópia e o início.
    const operacoes = chamadas.map(([operacao]) => operacao);
    const iniciais = chamadas.slice(operacoes.indexOf('copy') + 1, operacoes.indexOf('start'));
    expect(iniciais.map((c) => c[3]!.split('=')[0]).filter((c) => c!.startsWith('user.api.')).sort()).toEqual([
      'user.api.branch', 'user.api.criada-em', 'user.api.estado', 'user.api.etapa', 'user.api.projeto', 'user.api.tempos',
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
    const { gerente, terminar, chamadas, pacote } = montar({
      agora: () => relogio,
      interceptar: (argumentos) => {
        const comando = argumentos.at(-1)!;
        if (argumentos[0] === 'copy') relogio += 1000;
        if (comando === 'true') relogio += 500;
        if (comando === CHEGADA) relogio += 30;
        if (comando === 'esperar-banco') relogio += 4000;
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
    const { id, criadaEm } = await gerente.criar();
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
    const { gerente, terminar, enviados } = montar();
    await terminar((await gerente.criar()).id);
    expect(enviados).toHaveLength(4);
    expect(enviados.filter(({ origem }) => existsSync(origem))).toEqual([]);
  });

  it.each(['/tmp/projeto.tar.gz', '/srv/iniciar-aplicacao.sh'])(
    'apaga o arquivo local também quando o envio de %s falha',
    async (destino) => {
      let origem = '';
      const { gerente, terminar } = montar({
        interceptar: (argumentos) => {
          if (!argumentos.at(-1)!.endsWith(destino) || argumentos[0] !== 'file') return undefined;
          origem = argumentos[2]!;
          expect(existsSync(origem)).toBe(true);
          return falha('sem espaço');
        },
      });
      const sala = await terminar((await gerente.criar()).id);
      expect(sala).toMatchObject({ estado: 'falhou', motivoDaFalha: expect.stringContaining('sem espaço') });
      expect(existsSync(origem)).toBe(false);
    },
  );

  it('espera o endereço da VM aparecer', async () => {
    let instancia: { ipv4?: string } | undefined;
    const enderecos: string[] = [];
    const { gerente, terminar, instancias } = montar({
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
    expect((await terminar((await gerente.criar()).id)).estado).toBe('pronta');
    expect(enderecos).toEqual(['10.77.0.50']);
  });
});

describe('GerenteIncus: agente', () => {
  let registro: ReturnType<typeof vi.spyOn>;
  beforeEach(() => { registro = vi.spyOn(console, 'error').mockImplementation(() => {}); });
  afterEach(() => vi.restoreAllMocks());

  it('a chave e o token vão só num arquivo 600, em pasta 700, e em nenhum argumento', async () => {
    const modos: number[] = [];
    const { gerente, terminar, chamadas, enviados } = montar({
      interceptar: (a) => {
        if (a.at(-1)!.endsWith('/api-agente.env')) modos.push(statSync(a[2]!).mode & 0o777, statSync(dirname(a[2]!)).mode & 0o777);
        return undefined;
      },
    });
    expect((await terminar((await gerente.criar()).id)).estado).toBe('pronta');
    expect(modos).toEqual([0o600, 0o700]);
    expect(enviados.at(-1)!.conteudo).toContain(CHAVE);
    expect(enviados.at(-1)!.conteudo).toContain(TOKEN_DO_AGENTE);
    for (const segredo of [CHAVE, TOKEN_DO_AGENTE]) expect(JSON.stringify(chamadas)).not.toContain(segredo);
    expect(registro).not.toHaveBeenCalled();
  });

  it.each([
    ['o envio do serviço', (a: string[]) => a.at(-1)!.endsWith('/agente.tar.gz')],
    ['o envio do ambiente', (a: string[]) => a.at(-1)!.endsWith('/api-agente.env')],
    ['a instalação', (a: string[]) => a.at(-1) === INSTALACAO_DO_AGENTE],
    ['o início', (a: string[]) => a.at(-1) === INICIAR_AGENTE],
  ])('%s que falha deixa a sala pronta, avisa no log sem segredo e apaga os arquivos locais', async (_caso, eOPasso) => {
    const origens: string[] = [];
    const { gerente, terminar } = montar({
      interceptar: (a) => {
        if (a[0] === 'file') origens.push(a[2]!);
        return eOPasso(a) ? falha('quebrou') : undefined;
      },
    });
    const { id } = await gerente.criar();
    expect((await terminar(id)).estado).toBe('pronta');
    expect(registro).toHaveBeenCalledOnce();
    const mensagem = JSON.stringify(registro.mock.calls);
    expect(mensagem).toContain(id);
    expect(mensagem).toContain('quebrou');
    for (const segredo of [CHAVE, TOKEN_DO_AGENTE]) expect(mensagem).not.toContain(segredo);
    expect(origens.filter((origem) => existsSync(origem))).toEqual([]);
  });

  it('a etapa fica visível durante a instalação e sobrevive a ser lida de volta', async () => {
    const etapas: unknown[] = [];
    const { gerente, terminar, instalar } = montar({
      agenteResponde: async (_host, salaId) => (etapas.push((await gerente.obter(salaId))?.etapa), true),
    });
    await terminar((await gerente.criar()).id);
    expect(etapas).toEqual(['agente']);
    instalar(NOME, { ...configPronta, 'user.api.estado': 'criando', 'user.api.etapa': 'agente', 'user.api.tempos': '{"agente":5}' });
    expect(await gerente.obter(ID)).toMatchObject({ etapa: 'agente', temposMs: { agente: 5 } });
  });

  it('espera o serviço responder por até 20 s, e segue sem ele', async () => {
    const instantes: number[] = [];
    const { gerente, terminar } = montar({
      agenteResponde: async (host, salaId) => {
        expect([host, salaId]).toEqual(['10.77.0.23', id]);
        instantes.push(Date.now());
        return false;
      },
    });
    const { id } = await gerente.criar();
    expect((await terminar(id)).estado).toBe('pronta');
    expect(instantes.at(-1)! - instantes[0]!).toBeGreaterThanOrEqual(20_000);
    expect(instantes.at(-1)! - instantes[0]!).toBeLessThan(21_000);
    expect(JSON.stringify(registro.mock.calls)).toContain('journalctl -u api-agente');
  });

  it('dependências diferentes das da imagem: avisa para refazê-la e inicia assim mesmo', async () => {
    const { gerente, terminar, chamadas } = montar({
      interceptar: (a) =>
        a.at(-1) === INSTALACAO_DO_AGENTE ? { codigo: 0, saida: 'dependencias-diferentes\n', erro: '' } : undefined,
    });
    expect((await terminar((await gerente.criar()).id)).estado).toBe('pronta');
    expect(chamadas.some((c) => c.at(-1) === INICIAR_AGENTE)).toBe(true);
    expect(registro).toHaveBeenCalledOnce();
    expect(format(...registro.mock.calls[0]!)).toContain('npm run imagem-base -- x`');
  });

  it('avisa quem acompanha as salas quando ela fica pronta, e uma falha ali não a derruba', async () => {
    const avisos: [Sala, Endereco][] = [];
    const { gerente, terminar } = montar({
      aoFicarPronta: (sala, endereco) => {
        avisos.push([sala, endereco]);
        throw new Error('disco cheio');
      },
    });
    const { id } = await gerente.criar();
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
    const { gerente, terminar, chamadas, enviados } = comDados({
      agora: () => relogio,
      interceptar: (a) => {
        if (a.at(-1) === APLICAR) relogio += 800;
        return undefined;
      },
    });
    const { id } = await gerente.criar();
    const sala = await terminar(id);
    expect(sala).toMatchObject({ estado: 'pronta', temposMs: { dados: 800 } });

    const nome = `sala-x-${id}`;
    const montagem = chamadas.filter(([o]) => o !== 'list' && o !== 'config');
    const inicio = montagem.findIndex((c) => c.at(-1) === SUBIR) + 1;
    expect(montagem.slice(inicio, inicio + 6)).toEqual([
      comoRoot(nome, PREPARAR),
      ['file', 'push', script, `${nome}/srv/envio-de-dados/dados-ficticios.sql`],
      comoRoot(nome, ENTREGAR),
      comoSala(nome, APLICAR).map((parte) => (parte === '300' ? '120' : parte)),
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
    ['sem script', { receita: { aplicarDados: APLICAR } }],
    ['sem comando na receita', { projeto: { dadosFicticios: '/nao/usado.sql' } }],
  ])('%s, a etapa é pulada', async (_caso, opcoes) => {
    const { gerente, terminar, chamadas } = montar(opcoes);
    const sala = await terminar((await gerente.criar()).id);
    expect(sala.estado).toBe('pronta');
    expect(sala.temposMs).not.toHaveProperty('dados');
    expect(JSON.stringify(chamadas)).not.toContain('dados-ficticios');
  });

  it('script que falha deixa a sala em falhou, sem linhas de dados no motivo; o detalhe vai para o log', async () => {
    const { gerente, terminar, chamadas, instancias } = comDados({
      interceptar: (a) => (a.at(-1) === APLICAR ? falha('ERROR: chave repetida\nDETAIL: (linha inventada)') : undefined),
    });
    const { id } = await gerente.criar();
    const sala = await terminar(id);
    expect(sala).toMatchObject({ estado: 'falhou', etapa: 'dados' });
    expect(sala.motivoDaFalha).toBe('Não foi possível aplicar os dados fictícios.');
    expect(JSON.stringify(instancias.get(`sala-x-${id}`))).not.toContain('linha inventada');
    expect(JSON.stringify(registro.mock.calls)).toContain('DETAIL: (linha inventada)');
    expect(chamadas.some((c) => c.at(-1) === INICIAR_AGENTE)).toBe(false);
  });

  it('os usuários de demonstração vão com o agente, por arquivo, sem passar por argumento', async () => {
    const { gerente, terminar, chamadas, enviados } = montar({ projeto: { demonstracao } });
    const { id } = await gerente.criar();
    expect((await terminar(id)).estado).toBe('pronta');
    expect(chamadas).toContainEqual(['file', 'push', demonstracao, `sala-x-${id}/srv/envio-do-agente/demonstracao.json`]);
    expect(enviados.find((e) => e.origem === demonstracao)?.conteudo).toBe('{"usuarios":[]}');
    expect(INSTALACAO_DO_AGENTE).toContain(
      '[ ! -f demonstracao.json ] || install -m 600 -o sala -g sala demonstracao.json /srv/agente-dados/demonstracao.json',
    );
    expect(existsSync(demonstracao)).toBe(true);
  });
});

describe('GerenteIncus: falhas na montagem', () => {
  it('serviço que falha deixa a sala em falhou, com o comando e a saída de erro no motivo', async () => {
    const { gerente, terminar, chamadas, instancias } = montar({
      interceptar: (a) => (a.at(-1) === 'esperar-banco' ? falha('banco recusou a conexão') : undefined),
    });
    const { id } = await gerente.criar();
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
    const { gerente, terminar } = montar({
      prazoDoServicoMs: 5000,
      interceptar: async (a) => {
        if (a.at(-1) !== 'esperar-banco') return undefined;
        const segundos = Number(a[a.indexOf('timeout') + 2]);
        await new Promise((resolver) => setTimeout(resolver, segundos * 1000));
        return { codigo: 124, saida: 'sem resposta do banco\n', erro: '' };
      },
    });
    const sala = await terminar((await gerente.criar()).id);
    expect(sala).toMatchObject({ estado: 'falhou', etapa: 'servicos' });
    expect(sala.motivoDaFalha).toContain('O comando "esperar-banco" não terminou em 5 s');
    expect(sala.motivoDaFalha).toContain('sem resposta do banco');
  });

  it('prontidão que estoura o limite deixa a sala em falhou, com as 40 últimas linhas do journalctl', async () => {
    const linhas = Array.from({ length: 60 }, (_, i) => `registro ${i + 1};`);
    let verificacoes = 0;
    const { gerente, terminar, chamadas } = montar({
      interceptar: (a) =>
        a.at(-1)!.startsWith('journalctl -u api-app')
          ? { codigo: 0, saida: `${linhas.join('\n')}\n`, erro: '' }
          : undefined,
      verificarProntidao: async () => {
        verificacoes++;
        return 500;
      },
    });
    const sala = await terminar((await gerente.criar()).id);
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
    const { gerente, terminar } = montar({
      interceptar: (a) => (a.at(-1) === 'esperar-banco' ? falha(`${enorme}\n\u001b[31mfim\u001b[0m\0`) : undefined),
    });
    const { motivoDaFalha = '' } = await terminar((await gerente.criar()).id);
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
    const { gerente, terminar, instancias } = montar({
      obterCodigo: () => obterCodigo(gitQueFalha, projeto, token, join(pasta, 'dados')),
    });
    const { id } = await gerente.criar();
    const sala = await terminar(id);
    expect(sala).toMatchObject({ estado: 'falhou', etapa: 'codigo' });
    expect(sala.motivoDaFalha).toContain('recusados');
    const gravado = JSON.stringify([sala, instancias.get(`sala-x-${id}`)]);
    expect(gravado).not.toContain(token);
    expect(gravado).not.toContain(codificado);
  });

  it('falha antes de a instância existir fica em memória, e um novo criar a substitui', async () => {
    let falhar = true;
    const { gerente, terminar, instancias } = montar({
      interceptar: ([operacao]) => (operacao === 'copy' && falhar ? falha('imagem ausente') : undefined),
    });
    const { id } = await gerente.criar();
    const sala = await terminar(id);
    expect(sala).toMatchObject({ estado: 'falhou', etapa: 'vm' });
    expect(sala.motivoDaFalha).toContain('imagem ausente');
    expect(instancias.size).toBe(0);
    expect(await gerente.listar()).toEqual([sala]);

    falhar = false;
    const nova = await gerente.criar();
    expect((await gerente.listar()).map((s) => s.id)).toEqual([nova.id]);
    expect((await terminar(nova.id)).estado).toBe('pronta');
    expect(await gerente.obter(id)).toBeUndefined();
  });

  it('sem conseguir gravar a falha, a sala fica em falhou na memória', async () => {
    const { gerente, terminar, instancias } = montar({
      interceptar: (a) =>
        a.at(-1) === 'esperar-banco' || a.at(-1)!.startsWith('user.api.motivo') ? falha('disco cheio') : undefined,
    });
    const { id } = await gerente.criar();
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
    const { gerente, terminar, chamadas } = montar({
      interceptar: (a) => (a.at(-1) === COMANDO_DE_ATUALIZACAO ? falha('sem o rascunho') : undefined),
    });
    const sala = await terminar((await gerente.criar()).id);
    expect(sala).toMatchObject({ estado: 'falhou', etapa: 'codigo' });
    expect(sala.motivoDaFalha).toContain('sem o rascunho');
    expect(chamadas.some((c) => c.at(-1) === 'docker compose up -d')).toBe(false);
  });
});

describe('GerenteIncus: uma sala por vez', () => {
  it.each(['criando', 'pronta', 'pausada'])('criar com uma sala em %s lança ErroDeSalaExistente', async (estado) => {
    const { gerente, instalar, chamadas } = montar();
    instalar(NOME, { ...configPronta, 'user.api.estado': estado });
    await expect(gerente.criar()).rejects.toBeInstanceOf(ErroDeSalaExistente);
    expect(chamadas).toEqual([['list', '--format', 'json']]);
  });

  it('criar com uma sala em falhou remove a que falhou antes de começar', async () => {
    const { gerente, instalar, instancias, chamadas, terminar } = montar();
    instalar(NOME, { ...configPronta, 'user.api.estado': 'falhou' });
    const { id } = await gerente.criar();
    await terminar(id);
    expect([...instancias.keys()]).toEqual([`sala-x-${id}`]);
    const operacoes = chamadas.map(([operacao]) => operacao);
    expect(operacoes.indexOf('delete')).toBeGreaterThan(-1);
    expect(operacoes.indexOf('delete')).toBeLessThan(operacoes.indexOf('copy'));
  });

  it('duas chamadas simultâneas resultam em uma sala e um ErroDeSalaExistente', async () => {
    const { gerente, instancias, terminar } = montar();
    const [primeira, segunda] = await Promise.allSettled([gerente.criar(), gerente.criar()]);
    expect(primeira.status).toBe('fulfilled');
    expect(segunda).toMatchObject({ status: 'rejected', reason: expect.any(ErroDeSalaExistente) });
    await terminar((primeira as PromiseFulfilledResult<Sala>).value.id);
    expect(instancias.size).toBe(1);
  });

  it('uma falha ao consultar o Incus não impede a próxima tentativa', async () => {
    let falhar = true;
    const { gerente, terminar } = montar({
      interceptar: ([operacao]) => (operacao === 'list' && falhar ? falha('fora do ar') : undefined),
    });
    await expect(gerente.criar()).rejects.toThrow('fora do ar');
    falhar = false;
    expect((await terminar((await gerente.criar()).id)).estado).toBe('pronta');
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
    instalar(`sala-x-outro-${ID}`, configPronta);
    await gerente.destruir(ID);
    await gerente.destruir(`outro-${ID}`);
    expect(instancias.size).toBe(1);
  });

  it.each([
    ['a cópia', (a: string[]) => a[0] === 'copy'],
    ['a gravação da configuração', (a: string[]) => a[0] === 'config'],
    ['o início', (a: string[]) => a[0] === 'start'],
    ['o envio do pacote', (a: string[]) => a[0] === 'file'],
    ['um serviço', (a: string[]) => a.at(-1) === 'esperar-banco'],
    ['a subida da aplicação', (a: string[]) => a.at(-1) === SUBIR],
    ['a instalação do agente', (a: string[]) => a.at(-1) === INSTALACAO_DO_AGENTE],
    ['o início do agente', (a: string[]) => a.at(-1) === INICIAR_AGENTE],
  ])('durante %s cancela a montagem, e uma nova criar funciona', async (_caso, eOPasso) => {
    const passo = trava();
    let parado = false;
    const { gerente, instancias, chamadas, terminar } = montar({
      interceptar: async (argumentos) => {
        if (parado || !eOPasso(argumentos)) return undefined;
        parado = true;
        await passo.aberta;
        return undefined;
      },
      obterCodigo: async () => ({ arquivoTar: novoPacote(), commit: COMMIT }),
    });
    const { id } = await gerente.criar();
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

    const nova = await gerente.criar();
    expect((await terminar(nova.id)).estado).toBe('pronta');
    expect([...instancias.keys()]).toEqual([`sala-x-${nova.id}`]);
  });

  it('durante obterCodigo descarta o pacote, e a nova sala só obtém o código depois', async () => {
    const primeira = trava<{ arquivoTar: string; commit: string }>();
    const pacoteAntigo = novoPacote();
    let chamadasDeCodigo = 0;
    const { gerente, enviados, terminar, chamadas } = montar({
      obterCodigo: () => {
        chamadasDeCodigo++;
        if (chamadasDeCodigo === 1) return primeira.aberta;
        return Promise.resolve({ arquivoTar: novoPacote(), commit: COMMIT });
      },
    });
    const { id } = await gerente.criar();
    await ate(() => chamadasDeCodigo === 1);
    await gerente.destruir(id);
    const nova = await gerente.criar();
    await ate(() => chamadas.some((c) => c[2] === `sala-x-${nova.id}` && c[3] === 'user.api.etapa=codigo'));
    expect(chamadasDeCodigo).toBe(1);
    primeira.abrir({ arquivoTar: pacoteAntigo, commit: 'antigo' });
    expect(await terminar(nova.id)).toMatchObject({ estado: 'pronta', commit: COMMIT });
    expect(existsSync(pacoteAntigo)).toBe(false);
    expect(enviados.map((e) => e.origem)).not.toContain(pacoteAntigo);
  });

  it('durante a espera da prontidão para de verificar', async () => {
    let verificacoes = 0;
    const { gerente } = montar({
      verificarProntidao: async () => {
        verificacoes++;
        return undefined;
      },
    });
    const { id } = await gerente.criar();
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
    const { gerente, instancias } = montar({
      interceptar: (a) => {
        if (a[0] === 'delete' && falhar) return falha('volume ocupado');
        if (a.at(-1) !== 'esperar-banco') return undefined;
        parado = true;
        return passo.aberta;
      },
    });
    const { id } = await gerente.criar();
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
    const { gerente } = montar({
      interceptar: (a) => {
        if (a[0] === 'delete') return falha('volume ocupado');
        if (a.at(-1) !== 'user.api.estado=pronta') return undefined;
        parado = true;
        return gravacao.aberta;
      },
    });
    const { id } = await gerente.criar();
    await ate(() => parado);
    await expect(gerente.destruir(id)).rejects.toThrow('volume ocupado');
    gravacao.abrir(undefined);
    await new Promise((resolver) => setImmediate(resolver));
    expect(await gerente.obter(id)).toMatchObject({
      estado: 'falhou',
      motivoDaFalha: expect.stringContaining('volume ocupado'),
    });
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

  it('ignora instâncias de outros projetos, mesmo com id que começa igual', async () => {
    const { gerente, instalar, terminar } = montar();
    for (const nome of [`sala-x-y-${ID}`, `sala-x-${ID}-${ID}`, `sala-xy-${ID}`, `sala-x-${ID}0`, `outra-sala-x-${ID}`]) {
      instalar(nome, { ...configPronta });
    }
    expect(await gerente.listar()).toEqual([]);
    await gerente.recuperar();
    const { id } = await gerente.criar();
    expect((await terminar(id)).estado).toBe('pronta');
  });

  it('instância com config nula, em criação ou remoção no Incus, é ignorada e nunca apagada', async () => {
    const { gerente, instalar, terminar, instancias, chamadas } = montar();
    instalar(NOME, null);
    expect(await gerente.listar()).toEqual([]);
    expect(await gerente.endereco(ID)).toBeUndefined();
    await gerente.recuperar();
    const { id } = await gerente.criar();
    expect((await terminar(id)).estado).toBe('pronta');
    expect(instancias.has(NOME)).toBe(true);
    expect(chamadas.filter(([operacao]) => operacao === 'delete')).toEqual([]);
  });

  it('instância sem user.api.estado conta como criando', async () => {
    const { gerente, instalar } = montar();
    instalar(NOME, { 'user.api.tempos': '{quebrado' });
    expect(await gerente.obter(ID)).toEqual({
      id: ID, projetoId: 'x', branch: '', commit: '', estado: 'criando', criadaEm: '', temposMs: {},
    });
    await expect(gerente.criar()).rejects.toBeInstanceOf(ErroDeSalaExistente);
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

  it('listarComEndereco traz salas e endereços numa listagem só, com endereço só na pronta', async () => {
    const { gerente, instalar, chamadas } = montar();
    instalar('sala-x-00000001', { ...configPronta, 'user.api.estado': 'criando' }, '10.77.0.8');
    instalar(NOME, configPronta, '10.77.0.9');
    const itens = await gerente.listarComEndereco();
    expect(itens.map(({ sala, endereco }) => [sala.id, endereco])).toEqual([
      ['00000001', undefined],
      [ID, { host: '10.77.0.9', porta: 5133 }],
    ]);
    expect(chamadas).toEqual([['list', '--format', 'json']]);
  });

  it('pausar grava pausada e chama pausar; retomar grava pronta e chama retomar', async () => {
    const { gerente, instalar, chamadas } = montar();
    instalar(NOME, { ...configPronta });
    await gerente.pausar(ID);
    expect((await gerente.obter(ID))?.estado).toBe('pausada');
    await gerente.retomar(ID);
    expect((await gerente.obter(ID))?.estado).toBe('pronta');
    expect(chamadas.filter(([operacao]) => operacao !== 'list')).toEqual([
      ['config', 'set', NOME, 'user.api.estado=pausada'],
      ['pause', NOME],
      ['resume', NOME],
      ['config', 'set', NOME, 'user.api.estado=pronta'],
    ]);
  });

  it('pausar ou retomar que falha no Incus mantém o estado anterior', async () => {
    const { gerente, instalar } = montar({
      interceptar: ([operacao]) => (operacao === 'pause' || operacao === 'resume' ? falha('ocupada') : undefined),
    });
    instalar(NOME, { ...configPronta });
    await expect(gerente.pausar(ID)).rejects.toThrow('ocupada');
    expect((await gerente.obter(ID))?.estado).toBe('pronta');
    instalar(NOME, { ...configPronta, 'user.api.estado': 'pausada' });
    await expect(gerente.retomar(ID)).rejects.toThrow('ocupada');
    expect((await gerente.obter(ID))?.estado).toBe('pausada');
  });

  it('só pausa sala pronta e só retoma sala pausada', async () => {
    const { gerente, instalar } = montar();
    await expect(gerente.pausar(ID)).rejects.toThrow(`A sala ${ID} não existe.`);
    instalar(NOME, { ...configPronta });
    await expect(gerente.retomar(ID)).rejects.toThrow('pronta');
    instalar(NOME, { ...configPronta, 'user.api.estado': 'falhou' });
    await expect(gerente.pausar(ID)).rejects.toThrow('falhou');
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
});
