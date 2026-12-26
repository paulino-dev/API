import { execFile } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PrazosDoAcompanhamento, Relogio } from '../../agente/src/acompanhamento.ts';
import { Publicador, type AmbienteDaPublicacao } from '../../agente/src/publicacao.ts';

const REINICIO = 'sudo systemctl restart api-app';
const REGISTRO = 'journalctl -u api-app -n 40 --no-pager -o cat';
const MIGRATION = 'src/Dados/Migrations/1_Campo.cs';
const SINAIS = { percebida: 'File updated', aplicada: 'changes applied|Application started', caiu: 'Exited with error code' };

type Resposta = { codigo: number; saida: string };
type Opcoes = Parameters<AmbienteDaPublicacao['executar']>[1];

let raiz: string;
let projeto: string;
let rascunho: string;
let inicio: string;
let chamadas: { comando: string; opcoes: Opcoes }[];
let simulados: Record<string, (opcoes: Opcoes) => Resposta | Promise<Resposta>>;
let responde: () => boolean | Promise<boolean>;
let sinais: () => string; // o que o registro mostra desde a mudança ou o reinício
let agora: number;
let aoRenovar: () => void; // antes de renovar as datas dos arquivos

const PUBLICADA = { situacao: 'publicada', commit: expect.stringMatching(/^[0-9a-f]{40}$/) };
const DESFEITA = { ...PUBLICADA, situacao: 'desfeita' };
const ok = (saida = ''): Resposta => ({ codigo: 0, saida });

function noShell(comando: string, { pasta, ambiente, limiteMs }: Opcoes): Promise<Resposta> {
  return new Promise((resolver) => {
    const opcoes = { cwd: pasta, env: { ...process.env, ...ambiente }, timeout: limiteMs };
    execFile('bash', ['-c', comando], opcoes, (falha, saida, erro) =>
      resolver({ codigo: falha ? Number(falha.code) || 1 : 0, saida: saida + erro }));
  });
}

async function git(pasta: string, argumentos: string): Promise<string> {
  const { codigo, saida } = await noShell(`git ${argumentos}`, { pasta, limiteMs: 10_000 });
  if (codigo !== 0) throw new Error(`git ${argumentos}: ${saida}`);
  return saida.trim();
}

const ler = (pasta: string, arquivo: string) => readFileSync(join(pasta, arquivo), 'utf8');
const existe = (pasta: string, arquivo: string) => existsSync(join(pasta, arquivo));

function gravar(pasta: string, arquivo: string, conteudo: string): void {
  mkdirSync(dirname(join(pasta, arquivo)), { recursive: true });
  writeFileSync(join(pasta, arquivo), conteudo);
}

/** Commit feito pelo agente, por conta própria, no rascunho. */
async function commitDoAgente(mensagem: string): Promise<void> {
  await git(rascunho, `add -A && git -c user.name=Agente -c user.email=a@exemplo.invalid commit -qm '${mensagem}'`);
}

const cabeca = (pasta: string) => git(pasta, 'rev-parse HEAD');
const situacaoDoGit = (pasta: string) => git(pasta, 'status --porcelain');
/** Faz falhar o que o git gravaria no projeto. */
const travarProjeto = () => gravar(projeto, '.git/index.lock', '');
const destravarProjeto = () => rmSync(join(projeto, '.git/index.lock'), { force: true });
const vezes = (comando: string) => chamadas.filter((c) => c.comando === comando).length;

const RECEITA: AmbienteDaPublicacao['receita'] = { compilar: 'compilar', reiniciarQuando: '/Migrations/', desfazerBanco: 'voltar-banco', sinais: SINAIS };

function criar(prazos: Partial<PrazosDoAcompanhamento> = {}, segredos?: Record<string, string>, receita = RECEITA, relogio?: Relogio): Publicador {
  const ambiente: AmbienteDaPublicacao = {
    projeto,
    rascunho,
    receita,
    segredos,
    async executar(comando, opcoes) {
      chamadas.push({ comando, opcoes });
      if (comando.includes('touch')) aoRenovar();
      if (comando.startsWith('journalctl') && comando.includes('--since')) return ok(sinais());
      return simulados[comando]?.(opcoes) ?? noShell(comando, opcoes);
    },
    responde: async () => responde(),
  };
  return new Publicador(ambiente, prazos, relogio ?? { agora: () => agora, esperar: async (ms: number) => void (agora += ms) });
}

async function tudoVoltouAo(commit: string): Promise<void> {
  for (const pasta of [projeto, rascunho]) {
    expect(await cabeca(pasta)).toBe(commit);
    expect(await situacaoDoGit(pasta)).toBe('');
  }
}

beforeEach(async () => {
  // As configurações pessoais do git não podem influir nos testes.
  vi.stubEnv('GIT_CONFIG_GLOBAL', '/dev/null');
  vi.stubEnv('GIT_CONFIG_NOSYSTEM', '1');
  raiz = mkdtempSync(join(tmpdir(), 'api-publicacao-'));
  projeto = join(raiz, 'projeto');
  rascunho = join(raiz, 'rascunho');
  await git(raiz, 'init -q -b do-cliente projeto');
  gravar(projeto, 'tela.txt', 'título\n');
  gravar(projeto, 'outra.txt', 'outra\n');
  gravar(projeto, '.gitignore', 'obj/\n');
  await git(projeto, 'add -A && git -c user.name=T -c user.email=t@exemplo.invalid commit -qm inicial');
  inicio = await cabeca(projeto);
  await git(projeto, `update-ref refs/sala/inicio ${inicio}`);
  await git(projeto, 'worktree add -q -b rascunho ../rascunho');
  chamadas = [];
  simulados = {
    compilar: () => ok(),
    [REINICIO]: () => ok(),
    'voltar-banco': () => ok(),
    [REGISTRO]: () => ok('linha do registro'),
  };
  responde = () => true;
  sinais = () => 'File updated: x\nchanges applied\nApplication started';
  agora = Date.now();
  aoRenovar = () => {};
  vi.spyOn(console, 'error').mockImplementation(() => {}); // o motivo de um desfazer que falha
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  rmSync(raiz, { recursive: true, force: true });
});

describe('publicar', () => {
  it('leva uma mudança simples ao projeto, sem reiniciar', async () => {
    gravar(rascunho, 'tela.txt', 'título novo\n');
    gravar(rascunho, 'nova.txt', 'nova\n');
    expect(await criar().publicar('Troca o título')).toEqual(PUBLICADA);
    expect(ler(projeto, 'tela.txt')).toBe('título novo\n');
    expect(ler(projeto, 'nova.txt')).toBe('nova\n');
    expect(await git(projeto, 'branch --show-current')).toBe('do-cliente');
    expect(await git(rascunho, 'branch --show-current')).toBe('rascunho');
    expect(await git(projeto, 'log -1 --format=%an/%cn/%s/%P')).toBe(`sala/sala/Troca o título/${inicio}`);
    await tudoVoltouAo(await cabeca(projeto));
    expect(vezes(REINICIO)).toBe(0);
    expect(chamadas.find((c) => c.comando === 'compilar')!.opcoes).toMatchObject({ pasta: rascunho, limiteMs: 180_000 });
    for (const { opcoes } of chamadas) expect(opcoes.limiteMs).toBeGreaterThan(0);
  });

  it('com migration, reinicia depois de levar o código', async () => {
    gravar(rascunho, MIGRATION, 'campo');
    let noReinicio = false;
    simulados[REINICIO] = () => {
      noReinicio = existe(projeto, MIGRATION);
      return ok();
    };
    expect(await criar().publicar('Campo novo')).toEqual(PUBLICADA);
    expect(vezes(REINICIO)).toBe(1);
    expect(noReinicio).toBe(true);
  });

  it('remover ou mover uma migration também reinicia', async () => {
    gravar(rascunho, MIGRATION, 'campo com conteúdo suficiente para o git ver que mudou de lugar\n');
    const publicador = criar();
    await publicador.publicar('Campo');
    await git(rascunho, `mv ${MIGRATION} fora.cs`);
    await publicador.publicar('Move');
    expect(vezes(REINICIO)).toBe(2);
  });

  it('se não compila, devolve os erros e não toca em nada', async () => {
    gravar(rascunho, 'tela.txt', 'quebrado');
    const erros = Array.from({ length: 25 }, (_, i) => `  Tela.cs(${i},1): error CS1002: falta ;`);
    simulados.compilar = () => ({ codigo: 1, saida: ['Compilando', ...erros, ...erros, '    25 Error(s)'].join('\r\n') });
    expect(await criar().publicar('Quebra')).toEqual({
      situacao: 'nao-compila',
      erros: erros.slice(0, 20).map((linha) => linha.trim()).join('\n'),
    });
    expect(await cabeca(projeto)).toBe(inicio);
    expect(ler(projeto, 'tela.txt')).toBe('título\n');
    expect(ler(rascunho, 'tela.txt')).toBe('quebrado');
  });

  it('se a compilação falha sem linha de erro, devolve o fim da saída', async () => {
    gravar(rascunho, 'tela.txt', 'x');
    simulados.compilar = () => ({ codigo: 1, saida: 'não terminou em 180 s\n' });
    expect(await criar().publicar('x')).toEqual({ situacao: 'nao-compila', erros: 'não terminou em 180 s' });
    simulados.compilar = () => ({ codigo: 137, saida: '' });
    expect(await criar().publicar('x')).toEqual({ situacao: 'nao-compila', erros: expect.stringContaining('137') });
  });

  it('publica só o que foi compilado; o que mudou durante a compilação continua no rascunho', async () => {
    gravar(rascunho, 'tela.txt', 'compilado');
    simulados.compilar = () => {
      gravar(rascunho, 'tela.txt', 'depois');
      gravar(rascunho, 'nova.txt', 'depois');
      return ok();
    };
    const publicador = criar();
    expect(await publicador.publicar('x')).toEqual(PUBLICADA);
    expect(ler(projeto, 'tela.txt')).toBe('compilado');
    expect(existe(projeto, 'nova.txt')).toBe(false);
    expect(ler(rascunho, 'tela.txt')).toBe('depois');
    expect(ler(rascunho, 'nova.txt')).toBe('depois');
    expect(await publicador.haMudancaNaoPublicada()).toBe(true);
  });

  it('sem mudança, não compila; arquivo ignorado não conta', async () => {
    gravar(rascunho, 'obj/saida.dll', 'x');
    expect(await criar().publicar('Nada')).toEqual({ situacao: 'sem-mudanca' });
    expect(vezes('compilar')).toBe(0);
    expect(await cabeca(projeto)).toBe(inicio);
  });

  it('junta os commits do agente e o que ficou sem commit numa publicação só', async () => {
    gravar(rascunho, MIGRATION, 'campo');
    await commitDoAgente('um');
    gravar(rascunho, 'tela.txt', 'dois');
    await commitDoAgente('dois');
    gravar(rascunho, 'nova.txt', 'três');
    const publicador = criar();
    expect(await publicador.publicar('Tudo')).toEqual(PUBLICADA);
    expect(await git(projeto, `log --format=%s ${inicio}..HEAD`)).toBe('Tudo');
    expect(vezes(REINICIO)).toBe(1);
    expect(await publicador.desfazer()).toEqual(DESFEITA);
    await tudoVoltouAo(inicio);
  });

  it('commits do agente que se anulam não são mudança', async () => {
    gravar(rascunho, 'tela.txt', 'x');
    await commitDoAgente('vai');
    gravar(rascunho, 'tela.txt', 'título\n');
    await commitDoAgente('volta');
    expect(await criar().publicar('Nada')).toEqual({ situacao: 'sem-mudanca' });
  });

  it('publica mesmo com um merge do agente pela metade', async () => {
    await git(rascunho, 'checkout -qb lado');
    gravar(rascunho, 'tela.txt', 'lado');
    await commitDoAgente('lado');
    await git(rascunho, 'checkout -q rascunho');
    gravar(rascunho, 'tela.txt', 'rascunho');
    await commitDoAgente('rascunho');
    await git(rascunho, 'merge lado').catch(() => {});
    gravar(rascunho, 'tela.txt', 'resolvido');
    expect(await criar().publicar('Junta')).toEqual(PUBLICADA);
    expect(ler(projeto, 'tela.txt')).toBe('resolvido');
    await tudoVoltouAo(await cabeca(projeto));
  });

  it('o resumo não é interpretado pelo shell e vira uma linha de até 200 caracteres', async () => {
    const publicador = criar();
    const resumo = `-m 'a' "b" $(touch ${raiz}/invasao) \`id\`\n\n; fim`;
    gravar(rascunho, 'tela.txt', '1');
    await publicador.publicar(resumo);
    expect(await git(projeto, 'log -1 --format=%B')).toBe(resumo.replace(/\s+/g, ' '));
    expect(existe(raiz, 'invasao')).toBe(false);
    gravar(rascunho, 'tela.txt', '2');
    await publicador.publicar('😀'.repeat(300));
    expect(await git(projeto, 'log -1 --format=%B')).toBe('😀'.repeat(200));
    gravar(rascunho, 'tela.txt', '3');
    expect(await publicador.publicar(' \n ')).toEqual(PUBLICADA);
    expect(await git(projeto, 'log -1 --format=%B')).not.toBe('');
  });

  it('com mudança local no projeto, falha sem perder nada', async () => {
    gravar(rascunho, 'tela.txt', 'do rascunho');
    gravar(projeto, 'outra.txt', 'local');
    const publicador = criar();
    await expect(publicador.publicar('x')).rejects.toThrow('mudança local');
    await expect(publicador.desfazer()).rejects.toThrow('mudança local');
    expect(ler(projeto, 'outra.txt')).toBe('local');
    expect(ler(rascunho, 'tela.txt')).toBe('do rascunho');
    expect(await cabeca(projeto)).toBe(inicio);
  });

  it('não sobrescreve um arquivo do projeto que o git não conhece', async () => {
    gravar(rascunho, 'nova.txt', 'do rascunho');
    gravar(projeto, 'nova.txt', 'local');
    const publicador = criar();
    await expect(publicador.publicar('x')).rejects.toThrow('nova.txt');
    expect(ler(projeto, 'nova.txt')).toBe('local');
    expect(ler(rascunho, 'nova.txt')).toBe('do rascunho');
    expect(await cabeca(projeto)).toBe(inicio);
    rmSync(join(projeto, 'nova.txt'));
    expect(await publicador.publicar('x')).toEqual(PUBLICADA);
  });
});

describe('repositório git dentro do rascunho', () => {
  it.each([false, true])('com commit: %s, é recusado, conta como mudança e sai no descarte', async (comCommit) => {
    gravar(rascunho, 'copia/a.txt', 'a');
    await git(rascunho, 'init -q copia');
    if (comCommit) {
      await git(join(rascunho, 'copia'), 'add -A && git -c user.name=A -c user.email=a@exemplo.invalid commit -qm a');
    }
    const publicador = criar();
    await expect(publicador.publicar('x')).rejects.toThrow(/repositório git dentro do rascunho.*copia/);
    expect(vezes('compilar')).toBe(0);
    expect(await cabeca(projeto)).toBe(inicio);
    expect(ler(rascunho, 'copia/a.txt')).toBe('a');
    expect(await publicador.haMudancaNaoPublicada()).toBe(true);
    await publicador.descartarRascunho();
    expect(existe(rascunho, 'copia')).toBe(false);
    expect(await publicador.haMudancaNaoPublicada()).toBe(false);
    gravar(rascunho, 'tela.txt', 'x');
    expect(await publicador.publicar('x')).toEqual(PUBLICADA);
  });

  it('mesmo com commit do agente no rascunho; sem o .git de dentro, os arquivos são publicados', async () => {
    gravar(rascunho, 'copia/a.txt', 'a');
    await git(rascunho, 'init -q copia');
    await git(join(rascunho, 'copia'), 'add -A && git -c user.name=A -c user.email=a@exemplo.invalid commit -qm a');
    await commitDoAgente('com a cópia');
    const publicador = criar();
    await expect(publicador.publicar('x')).rejects.toThrow('copia');
    rmSync(join(rascunho, 'copia/.git'), { recursive: true });
    expect(await publicador.publicar('x')).toEqual(PUBLICADA);
    expect(ler(projeto, 'copia/a.txt')).toBe('a');
    await tudoVoltouAo(await cabeca(projeto));
  });
});

describe('chegada à aplicação', () => {
  it('se a mudança derruba a aplicação, volta sem tentar reiniciar a quebrada', async () => {
    gravar(rascunho, 'tela.txt', 'x');
    sinais = () => (ler(projeto, 'tela.txt') === 'x' ? 'File updated: x\nExited with error code 134' : 'Application started');
    responde = () => ler(projeto, 'tela.txt') !== 'x';
    let noReinicio: string | undefined;
    simulados[REINICIO] = () => ((noReinicio = ler(projeto, 'tela.txt')), ok());
    expect(await criar().publicar('x')).toEqual({ situacao: 'nao-subiu', registro: 'linha do registro', voltou: true });
    expect(vezes(REINICIO)).toBe(1);
    expect(noReinicio).toBe('título\n');
    await tudoVoltouAo(inicio);
  });

  it('acompanha o registro desde antes de mudar o código', async () => {
    gravar(rascunho, 'tela.txt', 'x');
    const antes = agora;
    await criar().publicar('x');
    const leitura = chamadas.find((c) => c.comando.includes('--since'))!;
    expect(leitura.comando).toBe(`journalctl -u api-app --since @${(antes / 1000).toFixed(3)} --no-pager -o cat`);
    expect(leitura.opcoes.pasta).toBe(projeto);
  });

  it('antes de reiniciar na volta, renova a data dos arquivos restaurados, seja qual for o nome', async () => {
    const estranhos = ['-rf.txt', `com espaço "e' $(id) \n ação.txt`];
    const antiga = new Date('2020-01-01');
    const publicador = criar();
    for (const nome of estranhos) gravar(rascunho, nome, 'antes');
    await publicador.publicar('antes');
    for (const nome of estranhos) gravar(rascunho, nome, 'quebrado');
    gravar(rascunho, 'nova.txt', 'quebrado');
    responde = () => ler(projeto, '-rf.txt') === 'antes';
    // Faz de conta que uma compilação em andamento gravou depois de os arquivos serem restaurados.
    aoRenovar = () => {
      for (const nome of estranhos) utimesSync(join(projeto, nome), antiga, antiga);
    };
    let renovados: boolean[] = [];
    simulados[REINICIO] = () => {
      renovados = estranhos.map((nome) => statSync(join(projeto, nome)).mtime > antiga);
      return ok();
    };
    expect(await publicador.publicar('quebra')).toMatchObject({ situacao: 'nao-subiu', voltou: true });
    expect(renovados).toEqual([true, true]);
    expect(existe(projeto, 'nova.txt')).toBe(false);
    expect(await situacaoDoGit(projeto)).toBe('');
  });
});

describe('volta automática', () => {
  it('desfaz o banco antes do código, volta os dois e reinicia', async () => {
    gravar(rascunho, MIGRATION, 'campo');
    responde = () => !existe(projeto, MIGRATION);
    let noBanco: unknown;
    simulados['voltar-banco'] = ({ pasta, ambiente }) => {
      noBanco = { pasta, ambiente, codigoNovo: existe(rascunho, MIGRATION) && existe(projeto, MIGRATION) };
      return ok();
    };
    expect(await criar().publicar('Campo')).toEqual({ situacao: 'nao-subiu', registro: 'linha do registro', voltou: true });
    expect(noBanco).toEqual({ pasta: rascunho, ambiente: { COMMIT_ANTERIOR: inicio }, codigoNovo: true });
    await tudoVoltouAo(inicio);
    const ordem = chamadas.map((c) => c.comando).filter((c) => c in simulados);
    expect(ordem).toEqual(['compilar', REINICIO, REGISTRO, 'voltar-banco', REINICIO]);
  });

  it('sem migration, não mexe no banco', async () => {
    gravar(rascunho, 'tela.txt', 'x');
    responde = () => ler(projeto, 'tela.txt') !== 'x';
    expect(await criar().publicar('x')).toEqual({ situacao: 'nao-subiu', registro: 'linha do registro', voltou: true });
    expect(vezes('voltar-banco')).toBe(0);
    expect(vezes(REINICIO)).toBe(2); // o de reserva, na ida, e o da volta
    await tudoVoltouAo(inicio);
  });

  it('se o banco não volta, mantém o código e diz isso no registro', async () => {
    gravar(rascunho, MIGRATION, 'campo');
    responde = () => false;
    simulados['voltar-banco'] = () => ({ codigo: 1, saida: 'banco recusou' });
    const resultado = await criar().publicar('Campo');
    expect(resultado).toMatchObject({
      situacao: 'nao-subiu', voltou: false, registro: expect.stringContaining('linha do registro'),
    });
    expect(resultado).toMatchObject({ registro: expect.stringMatching(/fora do ar[^]*banco não pôde ser desfeito[^]*banco recusou/) });
    const ordem = chamadas.map((c) => c.comando).filter((c) => c in simulados);
    expect(ordem.slice(-2)).toEqual(['voltar-banco', REINICIO]); // reaplica as migrations
    expect(existe(projeto, MIGRATION)).toBe(true);
    expect(existe(rascunho, MIGRATION)).toBe(true);
  });

  it('se o banco não volta, mas a aplicação responde depois do reinício, diz isso', async () => {
    gravar(rascunho, MIGRATION, 'campo');
    responde = () => vezes(REINICIO) > 1;
    simulados['voltar-banco'] = () => ({ codigo: 1, saida: '' });
    expect(await criar().publicar('Campo')).toMatchObject({
      situacao: 'nao-subiu', voltou: false, registro: expect.stringContaining('está respondendo'),
    });
  });

  it('se o git falha depois do banco, reinicia para refazer o banco e diz o motivo', async () => {
    gravar(rascunho, MIGRATION, 'campo');
    responde = () => vezes(REINICIO) > 1;
    simulados['voltar-banco'] = () => (travarProjeto(), ok());
    const resultado = await criar().publicar('Campo');
    destravarProjeto();
    expect(resultado).toMatchObject({
      situacao: 'nao-subiu',
      voltou: false,
      registro: expect.stringMatching(/^linha do registro[^]*está respondendo[^]*index\.lock/),
    });
    expect(vezes(REINICIO)).toBe(2);
    expect(existe(projeto, MIGRATION)).toBe(true);
    await tudoVoltouAo(await cabeca(projeto));
  });

  it('com mudança local no projeto, não toca no banco', async () => {
    gravar(rascunho, MIGRATION, 'campo');
    responde = () => false;
    simulados[REGISTRO] = () => (gravar(projeto, 'outra.txt', 'local'), ok('linha do registro'));
    expect(await criar().publicar('Campo')).toMatchObject({
      situacao: 'nao-subiu', voltou: false, registro: expect.stringMatching(/fora do ar[^]*mudança local/),
    });
    expect(vezes('voltar-banco')).toBe(0);
    expect(ler(projeto, 'outra.txt')).toBe('local');
  });

  it('avisa se nem a versão anterior responde', async () => {
    gravar(rascunho, 'tela.txt', 'x');
    responde = () => false;
    expect(await criar().publicar('x')).toMatchObject({
      situacao: 'nao-subiu', voltou: false, registro: expect.stringContaining('versão anterior'),
    });
    await tudoVoltouAo(inicio);
  });
});

describe('desfazer', () => {
  it('desfaz de trás para frente, até o começo da sala', async () => {
    const publicador = criar();
    gravar(rascunho, 'tela.txt', 'um');
    await publicador.publicar('um');
    const primeira = await cabeca(projeto);
    gravar(rascunho, MIGRATION, 'campo');
    await publicador.publicar('dois');
    chamadas = [];

    expect(await publicador.desfazer()).toEqual(DESFEITA);
    await tudoVoltouAo(primeira);
    expect(existe(projeto, MIGRATION)).toBe(false);
    expect(chamadas.find((c) => c.comando === 'voltar-banco')!.opcoes.ambiente).toEqual({ COMMIT_ANTERIOR: primeira });
    expect(vezes(REINICIO)).toBe(1);

    expect(await publicador.desfazer()).toEqual(DESFEITA);
    await tudoVoltouAo(inicio);
    expect(vezes('voltar-banco')).toBe(1);
    expect(vezes(REINICIO)).toBe(1);

    expect(await publicador.desfazer()).toEqual({ situacao: 'nada-a-desfazer' });
    await tudoVoltouAo(inicio);
  });

  it('diz o commit que saiu, mesmo com outra publicação à frente na fila', async () => {
    const publicador = criar();
    gravar(rascunho, 'tela.txt', 'um');
    const publicacao = publicador.publicar('um');
    const desfeita = publicador.desfazer();
    const { commit } = (await publicacao) as { commit: string };
    expect(await desfeita).toEqual({ situacao: 'desfeita', commit });
  });

  it('no início, não há o que desfazer, e o rascunho fica como está', async () => {
    gravar(rascunho, 'tela.txt', 'em andamento');
    expect(await criar().desfazer()).toEqual({ situacao: 'nada-a-desfazer' });
    expect(ler(rascunho, 'tela.txt')).toBe('em andamento');
  });

  it('descarta o rascunho antes de desfazer o banco', async () => {
    const publicador = criar();
    gravar(rascunho, MIGRATION, 'campo');
    await publicador.publicar('Campo');
    gravar(rascunho, 'tela.txt', 'não compila');
    await commitDoAgente('por conta própria');
    gravar(rascunho, 'nova.txt', 'não compila');
    let sujeira: string | undefined;
    simulados['voltar-banco'] = async () => {
      sujeira = await git(rascunho, 'status --porcelain && git diff do-cliente');
      return ok();
    };
    expect(await publicador.desfazer()).toEqual(DESFEITA);
    expect(sujeira).toBe('');
    await tudoVoltouAo(inicio);
  });

  it('se o banco não volta, nada muda, nem o que estava no rascunho', async () => {
    const publicador = criar();
    gravar(rascunho, MIGRATION, 'campo');
    await publicador.publicar('Campo');
    const publicado = await cabeca(projeto);
    gravar(rascunho, 'tela.txt', 'em andamento');
    gravar(rascunho, 'nova.txt', 'em andamento');
    rmSync(join(rascunho, 'outra.txt'));
    chamadas = [];
    simulados['voltar-banco'] = () => ({ codigo: 1, saida: '' });
    expect(await publicador.desfazer()).toEqual({ situacao: 'falhou' });
    expect(await cabeca(projeto)).toBe(publicado);
    expect(await situacaoDoGit(projeto)).toBe('');
    expect(ler(rascunho, 'tela.txt')).toBe('em andamento');
    expect(ler(rascunho, 'nova.txt')).toBe('em andamento');
    expect(existe(rascunho, 'outra.txt')).toBe(false);
    expect(vezes(REINICIO)).toBe(1); // reaplica as migrations que tenham sido revertidas
  });

  it.each([
    ['falhou', true],
    ['fora-do-ar', false],
  ])('se o git falha depois do banco, reinicia e devolve %s', async (esperado, volta) => {
    const publicador = criar();
    gravar(rascunho, MIGRATION, 'campo');
    await publicador.publicar('Campo');
    const publicado = await cabeca(projeto);
    gravar(rascunho, 'nova.txt', 'em andamento');
    chamadas = [];
    simulados['voltar-banco'] = () => (travarProjeto(), ok());
    responde = () => volta;
    expect(await publicador.desfazer()).toEqual({ situacao: esperado });
    destravarProjeto();
    expect(vezes(REINICIO)).toBe(1);
    expect(await cabeca(projeto)).toBe(publicado);
    expect(await situacaoDoGit(projeto)).toBe('');
    expect(ler(rascunho, 'nova.txt')).toBe('em andamento');
    expect(existe(rascunho, MIGRATION)).toBe(true);
  });

  it('se o git falha sem ter mexido no banco, não reinicia a aplicação que responde', async () => {
    const publicador = criar();
    gravar(rascunho, 'tela.txt', 'x');
    await publicador.publicar('x');
    travarProjeto();
    expect(await publicador.desfazer()).toEqual({ situacao: 'falhou' });
    destravarProjeto();
    expect(vezes(REINICIO)).toBe(0);
    await tudoVoltouAo(await cabeca(projeto));
  });

  it('se o banco não volta e a aplicação não responde, devolve fora-do-ar', async () => {
    const publicador = criar();
    gravar(rascunho, MIGRATION, 'campo');
    await publicador.publicar('Campo');
    simulados['voltar-banco'] = () => ({ codigo: 1, saida: '' });
    responde = () => false;
    expect(await publicador.desfazer()).toEqual({ situacao: 'fora-do-ar' });
  });

  it('se nenhuma das duas versões sobe, devolve fora-do-ar', async () => {
    const publicador = criar();
    gravar(rascunho, 'tela.txt', 'x');
    await publicador.publicar('x');
    const publicado = await cabeca(projeto);
    responde = () => false;
    expect(await publicador.desfazer()).toEqual({ situacao: 'fora-do-ar' });
    await tudoVoltouAo(publicado);
  });

  it('se a publicada não pode ser refeita, devolve fora-do-ar', async () => {
    const publicador = criar();
    gravar(rascunho, MIGRATION, 'campo');
    await publicador.publicar('Campo');
    gravar(rascunho, 'nova.txt', 'em andamento');
    responde = () => false;
    simulados[REINICIO] = () => (travarProjeto(), ok());
    expect(await publicador.desfazer()).toEqual({ situacao: 'fora-do-ar' });
    destravarProjeto();
    expect(ler(rascunho, 'nova.txt')).toBe('em andamento');
  });

  it('se algo lança no meio, restaura o rascunho antes de relançar', async () => {
    const publicador = criar();
    gravar(rascunho, MIGRATION, 'campo');
    await publicador.publicar('Campo');
    gravar(rascunho, 'nova.txt', 'em andamento');
    simulados[REINICIO] = () => Promise.reject(new Error('caiu'));
    await expect(publicador.desfazer()).rejects.toThrow('caiu');
    expect(ler(rascunho, 'nova.txt')).toBe('em andamento');
  });

  it('se a versão anterior não sobe, volta à publicada e devolve falhou', async () => {
    const publicador = criar();
    gravar(rascunho, MIGRATION, 'campo');
    await publicador.publicar('Campo');
    const publicado = await cabeca(projeto);
    gravar(rascunho, 'nova.txt', 'em andamento');
    responde = () => existe(projeto, MIGRATION);
    chamadas = [];
    expect(await publicador.desfazer()).toEqual({ situacao: 'falhou' });
    expect(await cabeca(projeto)).toBe(publicado);
    expect(await situacaoDoGit(projeto)).toBe('');
    expect(await cabeca(rascunho)).toBe(publicado);
    expect(ler(rascunho, 'nova.txt')).toBe('em andamento');
    expect(vezes(REINICIO)).toBe(2);
  });
});

describe('rascunho', () => {
  it('descartar remove o que é novo e o que mudou, mas mantém o ignorado', async () => {
    gravar(rascunho, 'tela.txt', 'x');
    await commitDoAgente('por conta própria');
    gravar(rascunho, 'outra.txt', 'x');
    gravar(rascunho, 'pasta/nova.txt', 'x');
    gravar(rascunho, 'obj/saida.dll', 'compilado');
    await criar().descartarRascunho();
    await tudoVoltouAo(inicio);
    expect(ler(rascunho, 'tela.txt')).toBe('título\n');
    expect(existe(rascunho, 'pasta')).toBe(false);
    expect(ler(rascunho, 'obj/saida.dll')).toBe('compilado');
  });

  it('diz se há mudança não publicada', async () => {
    const publicador = criar();
    expect(await publicador.haMudancaNaoPublicada()).toBe(false);
    gravar(rascunho, 'obj/saida.dll', 'x');
    expect(await publicador.haMudancaNaoPublicada()).toBe(false);
    gravar(rascunho, 'nova.txt', 'x');
    expect(await publicador.haMudancaNaoPublicada()).toBe(true);
    await commitDoAgente('por conta própria');
    expect(await publicador.haMudancaNaoPublicada()).toBe(true);
    await publicador.publicar('x');
    expect(await publicador.haMudancaNaoPublicada()).toBe(false);
  });
});

describe('index.lock deixado por um git encerrado', () => {
  const travas = () => [join(projeto, '.git/index.lock'), join(raiz, 'projeto/.git/worktrees/rascunho/index.lock')];
  const travar = () => { for (const trava of travas()) writeFileSync(trava, ''); };
  const restantes = () => travas().filter((trava) => existsSync(trava));

  it('ao abrir, sai das duas árvores, e nada mais muda', async () => {
    gravar(rascunho, 'tela.txt', 'título novo\n');
    travar();
    const publicador = criar();
    await expect(publicador.publicar('Troca')).rejects.toThrow('index.lock');
    await publicador.destravar();
    expect(restantes()).toEqual([]);
    expect(ler(rascunho, 'tela.txt')).toBe('título novo\n');
    expect(await publicador.publicar('Troca')).toEqual(PUBLICADA);
  });

  it('sem trava, não faz nada', async () => {
    await criar().destravar();
    await tudoVoltouAo(inicio);
    expect(console.error).not.toHaveBeenCalled();
  });

  it('depois de um git encerrado pelo prazo, a operação falha, e a seguinte funciona', async () => {
    gravar(rascunho, 'tela.txt', 'título novo\n');
    let encerrar = true;
    simulados['git add -A'] = (opcoes) => {
      if (!encerrar) return noShell('git add -A', opcoes);
      encerrar = false;
      travar();
      return { codigo: 124, saida: 'O comando não terminou em 60 s e foi encerrado.' };
    };
    const publicador = criar();
    await expect(publicador.publicar('Troca')).rejects.toThrow('não terminou');
    expect(restantes()).toEqual([]);
    expect(await publicador.publicar('Troca')).toEqual(PUBLICADA);
  });

  it('o git que falha por outro motivo não tira a trava, que pode ser de um git em andamento', async () => {
    travar();
    await expect(criar().descartarRascunho()).rejects.toThrow('index.lock');
    expect(restantes()).toHaveLength(2);
  });
});

describe('fila', () => {
  it('uma chamada só começa quando a anterior termina, mesmo que ela falhe', async () => {
    const publicador = criar();
    gravar(rascunho, 'tela.txt', 'x');
    let liberar!: () => void;
    const compilando = new Promise<void>((avisar) => {
      simulados.compilar = () => {
        avisar();
        return new Promise((_, rejeitar) => (liberar = () => rejeitar(new Error('caiu'))));
      };
    });
    const publicacao = publicador.publicar('x');
    const descarte = publicador.descartarRascunho();
    const desfeita = publicador.desfazer();
    await compilando;
    const antes = chamadas.length;
    await new Promise((resolver) => setTimeout(resolver, 50));
    expect(chamadas.length).toBe(antes);
    expect(ler(rascunho, 'tela.txt')).toBe('x');
    liberar();
    await expect(publicacao).rejects.toThrow('caiu');
    await descarte;
    expect(await desfeita).toEqual({ situacao: 'nada-a-desfazer' });
    expect(ler(rascunho, 'tela.txt')).toBe('título\n');
  });
});

describe('com segredos de teste', () => {
  const SEGREDOS = { SENHA_DO_PACOTE: 'senha-inventada-123', CURTO: 'abc' };

  it('eles chegam só aos comandos da receita, e não ao git', async () => {
    simulados.compilar = () => ok();
    responde = () => false;
    gravar(rascunho, MIGRATION, 'x');
    await criar({}, SEGREDOS).publicar('x');
    const ambientes = (comando: string) => chamadas.filter((c) => c.comando === comando).map(({ opcoes }) => opcoes.ambiente);
    expect(ambientes('compilar')).toEqual([SEGREDOS]);
    expect(ambientes('voltar-banco')).toEqual([{ ...SEGREDOS, COMMIT_ANTERIOR: inicio }]);
    for (const { comando, opcoes } of chamadas) {
      if (!['compilar', 'voltar-banco'].includes(comando)) expect(JSON.stringify(opcoes.ambiente ?? {})).not.toContain('inventada');
    }
  });

  it('o valor não volta nos erros da compilação nem no registro', async () => {
    gravar(rascunho, 'tela.txt', 'outro\n');
    simulados.compilar = () => ({ codigo: 1, saida: 'x: error: recusada a senha-inventada-123 abc' });
    expect(await criar({}, SEGREDOS).publicar('x')).toEqual({ situacao: 'nao-compila', erros: 'x: error: recusada a [removido] abc' });

    simulados.compilar = () => ok();
    simulados[REGISTRO] = () => ok('usou senha-inventada-123 e caiu');
    responde = () => false;
    expect(await criar({}, SEGREDOS).publicar('x')).toMatchObject({ situacao: 'nao-subiu', registro: expect.stringContaining('usou [removido] e caiu') });
  });

  it('nem no motivo de o banco não ter sido desfeito', async () => {
    const registrar = vi.spyOn(console, 'error').mockImplementation(() => {});
    gravar(rascunho, MIGRATION, 'x');
    simulados['voltar-banco'] = () => ({ codigo: 1, saida: 'a senha-inventada-123 foi recusada' });
    responde = () => false;
    const resultado = await criar({}, SEGREDOS).publicar('x');
    expect(JSON.stringify(resultado)).toContain('a [removido] foi recusada');
    expect(JSON.stringify([resultado, registrar.mock.calls])).not.toContain('inventada');
    registrar.mockRestore();
  });
});

describe('receita sem sinais', () => {
  const semRecarga = (receita: AmbienteDaPublicacao['receita'] = {}) => criar({}, undefined, receita);
  beforeEach(() => {
    simulados['systemctl show -p ActiveState --value api-app'] = () => ok('active');
    sinais = () => expect.unreachable();
  });

  it('toda publicação reinicia, sem compilar, e espera a prontidão', async () => {
    gravar(rascunho, 'tela.txt', 'novo');
    let segundos = 0;
    responde = () => ++segundos > 20;
    expect(await semRecarga().publicar('x')).toEqual(PUBLICADA);
    expect(segundos).toBeGreaterThan(20);
    expect(chamadas.map((c) => c.comando).filter((c) => c in simulados && !c.startsWith('systemctl'))).toEqual([REINICIO]);
    expect(ler(projeto, 'tela.txt')).toBe('novo');
  });

  it('se não subir, volta atrás e reinicia de novo', async () => {
    gravar(rascunho, 'tela.txt', 'quebrado');
    responde = () => ler(projeto, 'tela.txt') !== 'quebrado';
    expect(await semRecarga().publicar('x')).toEqual({ situacao: 'nao-subiu', registro: 'linha do registro', voltou: true });
    expect(vezes(REINICIO)).toBe(2);
    await tudoVoltouAo(inicio);
  });

  it('desfazer também reinicia, e desfaz o banco quando a receita diz como', async () => {
    for (const receita of [{}, { desfazerBanco: 'voltar-banco' }]) {
      const publicador = semRecarga(receita);
      gravar(rascunho, 'tela.txt', 'novo');
      await publicador.publicar('x');
      chamadas = [];
      expect(await publicador.desfazer()).toEqual(DESFEITA);
      expect([vezes(REINICIO), vezes('voltar-banco')]).toEqual([1, 'desfazerBanco' in receita ? 1 : 0]);
      await tudoVoltouAo(inicio);
    }
  });

  it('sem comando para o banco, a volta que falha não diz que mexeu nele', async () => {
    gravar(rascunho, 'tela.txt', 'novo');
    const publicador = semRecarga();
    await publicador.publicar('x');
    travarProjeto();
    const antes = vezes(REINICIO);
    expect(await publicador.desfazer().finally(destravarProjeto)).toEqual({ situacao: 'falhou' });
    expect(vezes(REINICIO)).toBe(antes);
  });
});

it('o registro da versão que não subiu reúne os processos de apoio', async () => {
  simulados['journalctl -u api-app -u api-app-api -n 40 --no-pager -o cat'] = () => ok('erro da api');
  gravar(rascunho, 'tela.txt', 'x');
  responde = () => ler(projeto, 'tela.txt') !== 'x';
  const publicador = criar({}, undefined, { ...RECEITA, apoio: [{ nome: 'api' }] });
  expect(await publicador.publicar('x')).toMatchObject({ registro: 'erro da api', voltou: true });
});

it.each([['com sinais', { sinais: SINAIS, reiniciarQuando: 'tela' }], ['sem sinais', {}]])('%s, a aplicação que leva mais de 120 s, dentro do prazo da receita, é publicada, desfeita e volta de uma falha', async (_qual, receita) => {
  simulados['systemctl show -p ActiveState --value api-app'] = () => ok('active');
  let subiuEm = 0;
  simulados[REINICIO] = () => { subiuEm = Date.now() + 300_000; return ok(); };
  responde = () => Date.now() >= subiuEm && ler(projeto, 'tela.txt') !== 'quebrado';
  vi.useFakeTimers({ toFake: ['Date'] });
  const relogio = { agora: () => Date.now(), esperar: async (ms: number) => void vi.setSystemTime(Date.now() + ms) };
  const publicador = criar({}, undefined, { ...receita, prontidao: { limiteSegundos: 400 } }, relogio);
  gravar(rascunho, 'tela.txt', 'novo');
  expect(await publicador.publicar('x')).toEqual(PUBLICADA);
  gravar(rascunho, 'tela.txt', 'quebrado');
  expect(await publicador.publicar('y')).toMatchObject({ situacao: 'nao-subiu', voltou: true });
  expect(await publicador.desfazer()).toEqual(DESFEITA);
  vi.useRealTimers();
});

describe('interromper', () => {
  const REINICIA = { ...RECEITA, prontidao: { limiteSegundos: 600 } };
  const segundosDesde = (comeco: number) => (agora - comeco) / 1000;

  it('com a aplicação travada, corta a espera e volta na hora, avisando antes', async () => {
    gravar(rascunho, MIGRATION, 'trava');
    const eventos: string[] = [];
    sinais = () => (existe(projeto, MIGRATION) ? '' : 'Application started'); // travada, não dá sinal nenhum
    const publicador = criar({}, undefined, REINICIA);
    let consultas = 0;
    const comSinais = sinais;
    sinais = () => {
      if (existe(projeto, MIGRATION) && ++consultas === 3) publicador.interromper();
      return comSinais();
    };
    const comeco = agora;
    expect(await publicador.publicar('x', { aoVoltar: () => eventos.push('voltando') })).toEqual({ situacao: 'interrompida', volta: 'voltou' });
    expect(eventos).toEqual(['voltando']);
    expect(segundosDesde(comeco)).toBeLessThan(15);
    await tudoVoltouAo(inicio);
  });

  it('antes de mexer no banco, tira do ar a versão nova, que ainda podia aplicar a migration', async () => {
    gravar(rascunho, MIGRATION, 'trava');
    const publicador = criar({}, undefined, REINICIA);
    sinais = () => {
      if (existe(projeto, MIGRATION)) publicador.interromper();
      return existe(projeto, MIGRATION) ? '' : 'Application started';
    };
    const passos: string[] = [];
    simulados[REINICIO] = () => (passos.push(existe(projeto, MIGRATION) ? 'sobe a nova' : 'sobe a anterior'), ok());
    simulados['voltar-banco'] = ({ ambiente }) => {
      // O comando da receita precisa da versão nova no rascunho para saber o que desfazer.
      passos.push(`banco, com a nova ${existe(rascunho, MIGRATION) ? 'no rascunho' : 'fora'} e ${existe(projeto, MIGRATION) ? 'no projeto' : 'a anterior no projeto'}`);
      expect(ambiente).toMatchObject({ COMMIT_ANTERIOR: inicio });
      return ok();
    };
    expect(await publicador.publicar('x')).toEqual({ situacao: 'interrompida', volta: 'voltou' });
    expect(passos).toEqual(['sobe a nova', 'sobe a anterior', 'banco, com a nova no rascunho e a anterior no projeto', 'sobe a anterior']);
    await tudoVoltouAo(inicio);
  });

  it('se o banco não volta, o código também não: fica tudo na versão nova', async () => {
    gravar(rascunho, MIGRATION, 'trava');
    const publicador = criar({}, undefined, REINICIA);
    let interrompida = false;
    sinais = () => {
      if (!interrompida) publicador.interromper();
      interrompida = true;
      return 'Application started';
    };
    simulados['voltar-banco'] = () => ({ codigo: 1, saida: 'sem conexão' });
    expect(await publicador.publicar('x')).toEqual({ situacao: 'interrompida', volta: 'nao-voltou', registro: expect.stringContaining('sem conexão') });
    expect(existe(projeto, MIGRATION)).toBe(true);
    expect(await cabeca(rascunho)).toBe(await cabeca(projeto));
    expect(chamadas.filter((c) => c.comando === REINICIO)).toHaveLength(3); // a última já é da versão nova
  });

  it('corta a compilação em andamento, que ainda não mudou nada', async () => {
    gravar(rascunho, 'tela.txt', 'novo');
    const publicador = criar();
    simulados.compilar = ({ desistir }) => new Promise((resolver) => {
      desistir!.addEventListener('abort', () => resolver({ codigo: 137, saida: '' }));
      publicador.interromper();
    });
    expect(await publicador.publicar('x')).toEqual({ situacao: 'interrompida', volta: 'nada-mudou' });
    expect(await cabeca(projeto)).toBe(inicio);
  });

  it('a mudança que não chegou a sair do rascunho não é publicada', async () => {
    gravar(rascunho, 'tela.txt', 'novo');
    const publicador = criar();
    simulados.compilar = () => (publicador.interromper(), ok());
    const voltou = vi.fn();
    expect(await publicador.publicar('x', { aoVoltar: voltou })).toEqual({ situacao: 'interrompida', volta: 'nada-mudou' });
    expect(voltou).not.toHaveBeenCalled();
    expect(await cabeca(projeto)).toBe(inicio);
    expect(vezes(REINICIO)).toBe(0);
  });

  it('vale para a que ainda espera a vez, e não para as de depois', async () => {
    gravar(rascunho, 'tela.txt', 'novo');
    const publicador = criar();
    const primeira = publicador.publicar('x');
    publicador.interromper();
    expect(await primeira).toEqual({ situacao: 'interrompida', volta: 'nada-mudou' });
    expect(await publicador.publicar('x')).toEqual(PUBLICADA);
  });

  it('a espera pela versão anterior não é cortada', async () => {
    gravar(rascunho, 'tela.txt', 'trava');
    const publicador = criar({}, undefined, { prontidao: { limiteSegundos: 600 } });
    let subindo = 0;
    simulados['systemctl show -p ActiveState --value api-app'] = () => ok('active');
    responde = () => {
      publicador.interromper();
      return ler(projeto, 'tela.txt') !== 'trava' && ++subindo > 60;
    };
    expect(await publicador.publicar('x')).toEqual({ situacao: 'interrompida', volta: 'voltou' });
    expect(subindo).toBeGreaterThan(60);
    await tudoVoltouAo(inicio);
  });
});

describe('antes de trocar a versão', () => {
  const naTela = () => ler(projeto, 'tela.txt');
  beforeEach(() => gravar(rascunho, 'tela.txt', 'x'));
  afterEach(() => vi.useRealTimers());

  it('roda depois de compilar, com o projeto ainda na versão anterior, e a publicação espera por ele', async () => {
    const passos: string[] = [];
    simulados.compilar = () => (passos.push('compilou'), ok());
    const publicador = criar();
    const resultado = await publicador.publicar('x', { antesDeTrocar: async () => {
      passos.push(naTela());
      await new Promise((resolver) => setTimeout(resolver, 20));
      passos.push(naTela());
    } });
    expect(passos).toEqual(['compilou', 'título\n', 'título\n']);
    expect(resultado).toEqual({ situacao: 'publicada', commit: await cabeca(projeto) });
    expect(naTela()).toBe('x');
  });

  it.each([['lançar', () => { throw new Error('navegador caiu'); }], ['rejeitar', async () => { throw new Error('navegador caiu'); }]])(
    'se ele %s, a publicação segue', async (_caso, antesDeTrocar) => {
      expect(await criar().publicar('x', { antesDeTrocar: antesDeTrocar as () => Promise<void> })).toEqual(PUBLICADA);
      expect(console.error).toHaveBeenCalledWith(expect.any(String), 'navegador caiu');
    });

  it('se passar de 45 s, é avisado de que acabou o tempo, e a publicação segue', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    let avisado: AbortSignal | undefined;
    const antesDeTrocar = (desistir: AbortSignal) => {
      avisado = desistir;
      vi.advanceTimersByTime(44_999);
      expect(desistir.aborted).toBe(false);
      vi.advanceTimersByTime(1);
      return new Promise<void>(() => {});
    };
    expect(await criar().publicar('x', { antesDeTrocar })).toEqual(PUBLICADA);
    expect(avisado?.aborted).toBe(true);
  });

  it('não roda se não compilar nem se não houver mudança', async () => {
    const antesDeTrocar = vi.fn(async () => {});
    simulados.compilar = () => ({ codigo: 1, saida: 'x: error' });
    await criar().publicar('x', { antesDeTrocar });
    gravar(rascunho, 'tela.txt', 'título\n');
    await criar().publicar('x', { antesDeTrocar });
    expect(antesDeTrocar).not.toHaveBeenCalled();
  });

  it('interrompida durante ele, nada muda, e ninguém espera ele terminar', async () => {
    const publicador = criar();
    let avisado: AbortSignal | undefined;
    const antesDeTrocar = (desistir: AbortSignal) => {
      avisado = desistir;
      publicador.interromper();
      return new Promise<void>(() => {});
    };
    expect(await publicador.publicar('x', { antesDeTrocar })).toEqual({ situacao: 'interrompida', volta: 'nada-mudou' });
    expect(avisado?.aborted).toBe(true);
    expect(await cabeca(projeto)).toBe(inicio);
    expect(ler(rascunho, 'tela.txt')).toBe('x');
  });
});
