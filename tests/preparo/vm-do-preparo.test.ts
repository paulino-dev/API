import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Projeto } from '../../src/projetos/projetos.js';
import { VmDoPreparo, type DependenciasDaVm } from '../../src/preparo/vm-do-preparo.js';
import type { Resultado } from '../../src/comando.js';
import { PREPARO_COMUM } from '../../src/salas/imagem-base.js';
import { AJUSTE, DEMONSTRACAO, SEM_RECARGA } from '../apoio/receitas-de-exemplo.js';
import { sucesso } from '../apoio/executor-falso.js';
import { erroEnorme, LIMITE_DO_ERRO_ENORME_MS } from '../apoio/chaves-inventadas.js';
import { incusFalso } from '../apoio/incus-falso.js';

const projeto: Projeto = {
  id: 'loja', nome: 'Loja', repositorio: 'https://exemplo.invalid/loja.git', branch: 'main', modelo: 'claude-x', tetoPorSalaUsd: 10, ativo: true,
} as Projeto;
const ID = '0a1b2c3d';
const NOME = `preparo-loja-${ID}`;
const MARCA = { 'user.api.preparo': '1' };
const SEGREDO = 'segredo-inventado-do-projeto';
const RECEITA = { ...SEM_RECARGA, ajuste: AJUSTE, variaveis: { MODO: 'dev' }, demonstracao: DEMONSTRACAO };
const falha = (erro: string): Resultado => ({ codigo: 1, saida: '', erro });

let pasta: string;
let interceptar: (argumentos: string[]) => Resultado | undefined;
let incus: ReturnType<typeof incusFalso>;
let pacotes: string[];
let responde: ReturnType<typeof vi.fn<(host: string, id: string) => Promise<boolean>>>;

beforeEach(() => {
  pasta = mkdtempSync(join(tmpdir(), 'api-vm-'));
  interceptar = () => undefined;
  incus = incusFalso((argumentos) => interceptar(argumentos));
  pacotes = [];
  responde = vi.fn(async () => true);
  vi.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => {
  vi.restoreAllMocks();
  rmSync(pasta, { recursive: true, force: true });
});

const abrir = (extras: Partial<DependenciasDaVm> = {}) => new VmDoPreparo({
  incus: incus.cliente,
  async obterCodigo() {
    const arquivoTar = join(mkdtempSync(join(pasta, 'tar-')), 'x.tar.gz');
    writeFileSync(arquivoTar, 'código');
    pacotes.push(arquivoTar);
    return { arquivoTar, commit: 'a'.repeat(40) };
  },
  empacotarAgente: async (destino) => writeFileSync(destino, 'agente'),
  segredosDeTeste: async () => ({ SENHA_DO_PACOTE: SEGREDO }),
  token: (id) => `token-de-${id}`,
  responde,
  usarImagem: (_projetoId, usar) => usar(),
  lerReceita: async () => RECEITA,
  conhecimento: async () => ({ anotacoes: [{ assunto: 'Site em PHP' }] } as never),
  prazos: { intervaloMs: 1, servicoMs: 30, paradaMs: 30, remocaoMs: 30 },
  ...extras,
});
const comandos = () => incus.chamadas.filter(([operacao]) => operacao === 'exec').map((argumentos) => argumentos.at(-1)!);
const posicao = (trecho: string) => comandos().findIndex((comando) => comando.includes(trecho));
const enviado = (nome: string) => incus.enviados.find(({ destino }) => destino.endsWith(`/${nome}`))?.conteudo;

describe('criar', () => {
  it('parte do Ubuntu limpo, no perfil das salas e já com a marca; instala o que é comum, o código e o serviço', async () => {
    const mensagens: string[] = [];
    const feita = await abrir().criar(projeto, ID, { aoAvancar: (mensagem) => mensagens.push(mensagem) });
    expect(feita).toEqual({ host: '10.77.0.23', commit: 'a'.repeat(40) });
    const [lancamento] = incus.chamadas.filter(([operacao]) => operacao === 'launch');
    expect(lancamento).toEqual(expect.arrayContaining(['launch', 'images:ubuntu/24.04', NOME, '--vm', '--profile', 'api-sala', '--config', 'user.api.preparo=1']));
    expect(incus.chamadas.some(([operacao]) => operacao === 'copy')).toBe(false);
    for (const comando of PREPARO_COMUM) expect(comandos()).toContain(comando);
    const ordem = ['useradd', 'NOPASSWD: ALL', 'tar -xzf /tmp/projeto.tar.gz', 'worktree add', 'refs/sala/origem', 'npm ci', 'systemd-run --unit api-agente'].map(posicao);
    expect(ordem).not.toContain(-1);
    expect(ordem).toEqual([...ordem].sort((a, b) => a - b));
    expect(pacotes.some(existsSync)).toBe(false);
    expect(mensagens.length).toBeGreaterThan(3);
    expect(responde).toHaveBeenCalledWith('10.77.0.23', ID);
    expect(incus.instancias.get(NOME)).toMatchObject({ status: 'Running', config: MARCA, placas: { eth0: {
      type: 'nic', network: 'apibr0', name: 'eth0', 'security.port_isolation': 'true', 'security.mac_filtering': 'true', 'security.ipv4_filtering': 'true',
    } } });
  });

  it('o `sudo` completo é conferido antes de valer', async () => {
    await abrir().criar(projeto, ID);
    const comando = comandos()[posicao('NOPASSWD: ALL')]!;
    expect(comando).toMatch(/visudo -cf .*&& install -m 440 .* \/etc\/sudoers\.d\/api-preparo/);
    expect(() => execFileSync('bash', ['-n', '-c', comando])).not.toThrow();
  });

  it('o serviço sobe no modo de preparo, com os segredos de teste em arquivo e nenhuma chave', async () => {
    await abrir().criar(projeto, ID);
    const ambiente = enviado('api-agente.env')!;
    expect(ambiente).toMatch(/^API_AGENTE_MODO="preparo"$/m);
    expect(ambiente).toMatch(/^API_AGENTE_TOKEN="token-de-0a1b2c3d"$/m);
    expect(ambiente).toMatch(new RegExp(`^API_AGENTE_SEGREDO_SENHA_DO_PACOTE="${SEGREDO}"$`, 'm'));
    expect(ambiente).not.toContain('API_AGENTE_RECEITA');
    expect(enviado('api-app.env')).toMatch(new RegExp(`^SENHA_DO_PACOTE="${SEGREDO}"$`, 'm'));
    expect(enviado('conhecimento.json')).toContain('Site em PHP');
    expect(JSON.stringify(incus.chamadas)).not.toMatch(new RegExp(`${SEGREDO}|token-de-`));
    expect(JSON.stringify([incus.chamadas, incus.enviados])).not.toMatch(/ANTHROPIC|GITHUB|sk-ant|ghp_/);
  });

  it('leva os dados fictícios e os usuários de demonstração que o projeto já tem, com as senhas só em arquivo', async () => {
    const dadosFicticios = join(pasta, 'dados.sql');
    const demonstracao = join(pasta, 'demonstracao.json');
    writeFileSync(dadosFicticios, 'select 1;');
    writeFileSync(demonstracao, JSON.stringify(DEMONSTRACAO));
    await abrir().criar({ ...projeto, dadosFicticios, demonstracao }, ID);
    expect(enviado('dados-ficticios.sql')).toBe('select 1;');
    expect(comandos()[posicao('/srv/dados-ficticios.sql')]).toMatch(/install -m 600 -o sala -g sala/);
    expect(enviado('demonstracao.json')).toContain('senha-de-mentira-1');
    expect(enviado('api-montagem.env')).toMatch(/^DEMONSTRACAO_SENHA_1="senha-de-mentira-1"$/m);
    expect(enviado('api-agente.env')).toContain(String.raw`{\"dadosFicticios\":true,\"demonstracao\":true}`);
    expect(JSON.stringify(incus.chamadas)).not.toContain('senha-de-mentira-1');
  });

  it('sem o conhecimento, o preparo segue', async () => {
    await abrir({ conhecimento: async () => { throw new Error('banco fora'); } }).criar(projeto, ID);
    expect(enviado('conhecimento.json')).toBeUndefined();
    expect(incus.instancias.has(NOME)).toBe(true);
  });

  it.each([
    ['um comando', () => { interceptar = (a) => (a.at(-1)!.includes('npm ci') ? falha(`npm falhou com ${SEGREDO}`) : undefined); }, /npm falhou com \*\*\*/],
    ['o serviço', () => { responde.mockResolvedValue(false); }, /não respondeu/],
  ])('quando falha %s, apaga a VM e diz o motivo, sem segredos', async (_caso, preparar, motivo) => {
    preparar();
    const erro = await abrir().criar(projeto, ID).catch((e: unknown) => e) as Error;
    expect(erro.message).toMatch(motivo);
    expect(erro.message).not.toContain(SEGREDO);
    expect(incus.instancias.has(NOME)).toBe(false);
  });

  it('o erro enorme de um comando não prende a plataforma, e o segredo que o corte parte não aparece', async () => {
    interceptar = (a) => (a.at(-1)!.includes('npm ci') ? falha(erroEnorme(SEGREDO)) : undefined);
    const inicio = performance.now();
    const erro = await abrir().criar(projeto, ID).catch((e: unknown) => e) as Error;
    expect(performance.now() - inicio).toBeLessThan(LIMITE_DO_ERRO_ENORME_MS);
    expect(erro.message).toMatch(/a causa$/);
    expect(erro.message).not.toMatch(/segredo|inventado/);
  });

  it('quem desiste no meio não deixa a VM', async () => {
    const desistencia = new AbortController();
    interceptar = (a) => { if (a.at(-1)!.includes('worktree add')) desistencia.abort(); return undefined; };
    await expect(abrir().criar(projeto, ID, { desistir: desistencia.signal })).rejects.toThrow();
    expect(incus.instancias.has(NOME)).toBe(false);
    expect(posicao('npm ci')).toBe(-1);
  });

  it('o que impediria a criação é visto antes de haver uma VM', async () => {
    await expect(abrir().criar(projeto, 'x; rm')).rejects.toThrow();
    await expect(abrir().criar({ ...projeto, dadosFicticios: join(pasta, 'falta.sql') }, ID)).rejects.toThrow(/dados fictícios/);
    incus.armazenamento.usado = incus.armazenamento.total;
    await expect(abrir().criar(projeto, ID)).rejects.toThrow(/Falta espaço em disco/);
    expect(incus.chamadas.some(([operacao]) => operacao === 'launch' || operacao === 'delete')).toBe(false);
  });

  it('não toca numa instância que já existe com o nome, mesmo que seja da plataforma', async () => {
    for (const config of [{}, MARCA]) {
      incus.instancias.set(NOME, { status: 'Running', config });
      await expect(abrir().criar(projeto, ID)).rejects.toThrow(/Já existe/);
      expect(incus.instancias.has(NOME)).toBe(true);
    }
  });
});

describe('criarDaImagem', () => {
  beforeEach(() => void incus.instancias.set('api-base-loja', { status: 'Stopped', config: {}, snapshots: ['pronta'] }));

  it('copia a imagem com ela reservada, já com a marca, e leva o código, o ambiente e o agente', async () => {
    const passos: string[] = [];
    const feita = await abrir({
      async usarImagem(projetoId, usar) {
        passos.push(`reservou ${projetoId}`);
        const usado = await usar();
        passos.push(`copiou: ${incus.chamadas.some(([operacao]) => operacao === 'copy')}, ligou: ${incus.chamadas.some(([operacao]) => operacao === 'start')}`);
        return usado;
      },
    }).criarDaImagem(projeto, ID);
    expect(feita).toEqual({ host: '10.77.0.23', commit: 'a'.repeat(40), receita: RECEITA });
    expect(passos).toEqual(['reservou loja', 'copiou: true, ligou: false']);
    expect(incus.chamadas.find(([operacao]) => operacao === 'copy')).toEqual(expect.arrayContaining(['api-base-loja/pronta', NOME, 'user.api.preparo=1', 'eth0,security.ipv4_filtering=true']));
    expect(incus.chamadas.some(([operacao]) => operacao === 'launch')).toBe(false);
    expect(comandos()).not.toContain(PREPARO_COMUM[1]);
    const ordem = ['NOPASSWD: ALL', 'refs/sala/origem', 'systemd-run --unit api-agente'].map(posicao);
    expect(ordem).not.toContain(-1);
    expect(ordem).toEqual([...ordem].sort((a, b) => a - b));
    expect(enviado('ajuste.patch')).toBe(AJUSTE);
    expect(enviado('api-app.env')).toMatch(/^MODO="dev"$/m);
    expect(enviado('api-agente.env')).toMatch(/^API_AGENTE_MODO="preparo"$/m);
    expect(pacotes.some(existsSync)).toBe(false);
    expect(JSON.stringify(incus.chamadas)).not.toMatch(new RegExp(`${SEGREDO}|senha-de-mentira-1`));
  });

  it('sem usuários em arquivo, o agente recebe os que o preparo criou, para entrar na aplicação, e sabe que eles existem', async () => {
    await abrir().criarDaImagem(projeto, ID);
    expect(JSON.parse(enviado('demonstracao.json')!)).toEqual(DEMONSTRACAO);
    expect(enviado('api-agente.env')).toContain(String.raw`\"demonstracao\":true`);
    expect(enviado('api-montagem.env')).toMatch(/^DEMONSTRACAO_SENHA_1="senha-de-mentira-1"$/m);
    expect(JSON.stringify(incus.chamadas)).not.toContain('senha-de-mentira-1');
  });

  it('com usuários em arquivo, valem os dele; sem nenhum, o agente sabe que não há', async () => {
    const demonstracao = join(pasta, 'demonstracao.json');
    const doArquivo = { ...DEMONSTRACAO, usuarios: [{ perfil: 'Outro', usuario: 'outro', senha: 'senha-do-arquivo-9' }] };
    writeFileSync(demonstracao, JSON.stringify(doArquivo));
    await abrir().criarDaImagem({ ...projeto, demonstracao }, ID);
    expect(JSON.parse(enviado('demonstracao.json')!)).toEqual(doArquivo);
    incus.instancias.delete(NOME);
    incus.enviados.length = 0;
    await abrir({ lerReceita: async () => ({ ...RECEITA, demonstracao: undefined }) }).criarDaImagem(projeto, ID);
    expect(enviado('demonstracao.json')).toBeUndefined();
    expect(enviado('api-agente.env')).toContain(String.raw`\"demonstracao\":false`);
  });

  it('se falhar, apaga a cópia, e a mensagem sai sem as senhas; a imagem fica', async () => {
    interceptar = (a) => (a.at(-1)!.includes('NOPASSWD: ALL') ? falha('falhou com senha-de-mentira-1') : undefined);
    await expect(abrir().criarDaImagem(projeto, ID)).rejects.toThrow('falhou com ***');
    expect([...incus.instancias.keys()]).toEqual(['api-base-loja']);
  });
});

describe('ligar e desligar', () => {
  beforeEach(() => void incus.instancias.set(NOME, { status: 'Running', config: MARCA, ipv4: '10.77.0.40' }));

  it('desliga guardando o disco, e ao ligar sobe o serviço de novo e devolve o endereço atual', async () => {
    const vm = abrir();
    await vm.desligar('loja', ID);
    expect(incus.instancias.get(NOME)!.status).toBe('Stopped');
    await vm.desligar('loja', ID); // já está
    expect(incus.chamadas.filter(([operacao]) => operacao === 'stop')).toHaveLength(1);
    incus.instancias.get(NOME)!.ipv4 = '10.77.0.41';
    expect(await vm.ligar('loja', ID)).toBe('10.77.0.41');
    expect(comandos().at(-1)).toMatch(/systemctl is-active --quiet api-agente \|\|.*systemd-run --unit api-agente/s);
    expect(responde).toHaveBeenCalledWith('10.77.0.41', ID);
  });

  it('depois de uma espera, o agente recebe os segredos cadastrados nesse tempo; sem ela, nada é enviado', async () => {
    const vm = abrir();
    await vm.ligar('loja', ID);
    expect(incus.enviados).toEqual([]);
    await vm.ligar('loja', ID, undefined, { projeto, commit: 'c1' });
    expect(enviado('api-app.env')).toMatch(new RegExp(`^SENHA_DO_PACOTE="${SEGREDO}"$`, 'm'));
    expect(enviado('api-agente.env')).toContain('API_AGENTE_SEGREDO_SENHA_DO_PACOTE');
    expect(posicao('systemctl stop api-agente')).toBeLessThan(comandos().findLastIndex((comando) => comando.includes('systemd-run --unit api-agente')));
    expect(posicao('systemctl stop api-agente')).toBeGreaterThan(-1);
  });

  /** A VM ignora o pedido para desligar. `aoForcar`: o que acontece quando ela é forçada. */
  function prender(aoForcar: () => Resultado | undefined = () => undefined) {
    interceptar = (a) => (a[0] !== 'stop' ? undefined : a.includes('--force') ? aoForcar() : falha('Error: Failed shutting down instance'));
  }
  const ligacoes = () => incus.chamadas.map(([operacao]) => operacao!).filter((operacao) => operacao === 'stop' || operacao === 'start');

  it('a que não desliga sozinha é desligada à força, depois de gravar o disco', async () => {
    prender();
    await abrir().desligar('loja', ID);
    expect(incus.instancias.get(NOME)!.status).toBe('Stopped');
    expect(incus.chamadas.filter(([operacao]) => operacao === 'stop')).toEqual([['stop', NOME, '--timeout', '60'], ['stop', NOME, '--force']]);
    expect(comandos()).toEqual(['sync']);
  });

  it('só termina quando a VM parou de fato', async () => {
    let listagens = 0;
    interceptar = (a) => {
      if (a[0] === 'stop') return sucesso; // sem mudar o estado
      if (a[1]?.startsWith('/1.0/instances?') && ++listagens === 4) incus.instancias.get(NOME)!.status = 'Stopped';
      return undefined;
    };
    await abrir().desligar('loja', ID);
    expect(incus.instancias.get(NOME)!.status).toBe('Stopped');
    expect(incus.chamadas.some((a) => a.includes('--force'))).toBe(false);
  });

  it('se nem à força ela parar, lança: a vaga não está livre', async () => {
    prender(() => sucesso);
    await expect(abrir().desligar('loja', ID)).rejects.toThrow(/não desligou/);
  });

  it('se, enquanto espera, o nome passou a ser de outra, não força nada', async () => {
    interceptar = (a) => {
      if (a[0] !== 'stop') return undefined;
      incus.instancias.set(NOME, { status: 'Running', config: {} });
      return falha('Error: Failed shutting down instance');
    };
    await expect(abrir().desligar('loja', ID)).rejects.toThrow(/não foi criada pela plataforma/);
    expect(incus.chamadas.some((a) => a.includes('--force'))).toBe(false);
  });

  it('ligar durante o desligamento espera por ele, e liga de novo', async () => {
    prender();
    const vm = abrir();
    const [, host] = await Promise.all([vm.desligar('loja', ID), vm.ligar('loja', ID)]);
    expect(host).toBe('10.77.0.40');
    expect(ligacoes()).toEqual(['stop', 'stop', 'start']);
  });

  it.each<[string, (comando: string) => Resultado | undefined]>([
    ['diz que está desligando', (comando) => (comando.includes('is-system-running') ? { codigo: 1, saida: 'stopping\n', erro: '' } : undefined)],
    ['não responde mais', () => falha("Error: VM agent isn't currently running")],
  ])('a que consta como ligada mas %s é parada e ligada de novo', async (_caso, responder) => {
    interceptar = (a) => (a[0] === 'exec' && !ligacoes().includes('start') ? responder(a.at(-1)!) : undefined);
    await abrir({ prazos: { intervaloMs: 1, servicoMs: 30, remocaoMs: 30, vmMs: 1 } }).ligar('loja', ID);
    expect(ligacoes()).toEqual(['stop', 'start']);
    expect(incus.chamadas.find(([operacao]) => operacao === 'stop')).toContain('--force');
  });

  it('a que já está ligada não é ligada de novo', async () => {
    await abrir().ligar('loja', ID);
    expect(incus.chamadas.some(([operacao]) => operacao === 'start')).toBe(false);
  });

  it('se o serviço não responder, lança e deixa a VM', async () => {
    responde.mockResolvedValue(false);
    await expect(abrir().ligar('loja', ID)).rejects.toThrow(/não respondeu/);
    expect(incus.instancias.has(NOME)).toBe(true);
  });

  it('a que não existe, ou não tem a marca, não é tocada', async () => {
    incus.instancias.get(NOME)!.config = {};
    const vm = abrir();
    for (const id of [ID, 'ffffffff']) {
      await expect(vm.ligar('loja', id)).rejects.toThrow();
      await expect(vm.desligar('loja', id)).rejects.toThrow();
      await vm.remover('loja', id);
    }
    expect(incus.chamadas.every(([operacao]) => operacao === 'query')).toBe(true);
    expect(incus.instancias.has(NOME)).toBe(true);
  });
});

it('remove só a dela', async () => {
  incus.instancias.set(NOME, { status: 'Running', config: MARCA });
  incus.instancias.set('preparo-loja-ffffffff', { status: 'Running', config: MARCA });
  await abrir().remover('loja', ID);
  expect([...incus.instancias.keys()]).toEqual(['preparo-loja-ffffffff']);
});

it('lista só as que têm o nome e a marca, e as que o Incus ainda está criando', async () => {
  for (const [nome, status, config] of [
    [NOME, 'Running', MARCA], ['preparo-x-y-0a1b2c3d', 'Stopped', MARCA], ['preparo-loja-ffffffff', 'Stopped', null],
    ['preparo-loja-eeeeeeee', 'Running', {}], ['preparo-de-aula', 'Running', MARCA], ['sala-loja-0a1b2c3d', 'Running', MARCA], ['preparo-z-0a1b2c3d', 'Error', MARCA], ['prova-loja-0a1b2c3d', 'Running', MARCA],
  ] as const) incus.instancias.set(nome, { status, config: config && { ...config } });
  expect(await abrir().listar()).toEqual([
    { projetoId: 'loja', id: ID, ligada: true }, { projetoId: 'x-y', id: '0a1b2c3d', ligada: false },
    { projetoId: 'loja', id: 'ffffffff', ligada: false, emTransicao: true }, { projetoId: 'z', id: '0a1b2c3d', ligada: true },
  ]);
});
