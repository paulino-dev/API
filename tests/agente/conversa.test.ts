import { appendFileSync, chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as esperar } from 'node:timers/promises';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Conversa, type OpcoesDaConversa } from '../../agente/src/conversa.ts';
import type { Evento, EventoGuardado } from '../../agente/src/protocolo.ts';

const CHAVE = 'sk-ant-api03-chave-secreta-0123456789';
const TOKEN = 'f00dfeed'.repeat(8);
const AVISO_DO_TETO = 'Esta sala chegou ao limite de gasto. Fale com a equipe para continuar.';
const AVISO_DE_CONFIGURACAO = 'O agente está indisponível. A equipe precisa conferir a configuração.';
const AVISO_DE_FALHA = 'Não consegui terminar este pedido. Tente de novo.';
const AVISO_DE_DESCARTE = 'Parte da mudança não ficou pronta e foi descartada.';
const AVISO_AO_MODELO =
  '[Aviso do sistema: o pedido anterior não terminou. O que não foi publicado foi descartado do rascunho. ' +
  'Confira os arquivos antes de continuar.]';

type Consulta = Parameters<OpcoesDaConversa['consultar']>[0];
type Roteiro = (consulta: Consulta & { interrompida: Promise<void> }) => AsyncGenerator<unknown>;

/** Como o de verdade: uma operação por vez, na ordem em que foi pedida. */
class PublicadorFalso {
  sobra = false;
  descartes = 0;
  fila: Promise<unknown> = Promise.resolve();
  emFila<T>(tarefa: () => T | Promise<T>): Promise<T> {
    const resultado = this.fila.then(tarefa);
    this.fila = resultado.catch(() => {});
    return resultado;
  }
  haMudancaNaoPublicada = () => this.emFila(() => this.sobra);
  descartarRascunho = () => this.emFila(() => { this.descartes++; this.sobra = false; });
  destravar = async () => {};
  interrupcoes = 0;
  interromper = () => void this.interrupcoes++;
}

let pasta: string;
let publicador: PublicadorFalso;
let consultas: Consulta[];
let roteiros: Roteiro[];
let interrupcoes: number;
let fechamentos: number;
let aoInterromper: ((parar: () => void) => Promise<void>) | undefined;
let registro: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  pasta = mkdtempSync(join(tmpdir(), 'conversa-'));
  publicador = new PublicadorFalso();
  consultas = [];
  roteiros = [];
  interrupcoes = 0;
  fechamentos = 0;
  aoInterromper = undefined;
  registro = vi.spyOn(console, 'error').mockImplementation(() => {});
});

afterEach(() => {
  vi.restoreAllMocks();
  rmSync(pasta, { recursive: true, force: true });
});

const consultar = ((consulta: Consulta) => {
  consultas.push(consulta);
  const roteiro = roteiros.shift();
  if (!roteiro) throw new Error('consulta inesperada');
  const { promise, resolve } = Promise.withResolvers<void>();
  return Object.assign(roteiro({ ...consulta, interrompida: promise }), {
    interrupt: async () => { interrupcoes++; await (aoInterromper ?? (async (parar) => parar()))(resolve); },
    close: () => { fechamentos++; resolve(); },
  });
}) as unknown as OpcoesDaConversa['consultar'];

const abrir = (opcoes: Partial<OpcoesDaConversa> = {}) =>
  Conversa.abrir({
    consultar,
    publicador: publicador as unknown as OpcoesDaConversa['publicador'],
    ferramentas: { type: 'sdk', name: 'sala' } as OpcoesDaConversa['ferramentas'],
    modelo: 'modelo-x', tetoAtingido: () => false, pastaDeEstado: pasta, instrucoes: 'INSTRUÇÕES',
    ambiente: { ANTHROPIC_AUTH_TOKEN: 'sala', PATH: '/bin' }, segredos: [CHAVE, TOKEN],
    ...opcoes,
  });

const inicio = (sessao = 's1') => ({ type: 'system', subtype: 'init', session_id: sessao });
const sucesso = (total: number, result = 'Pronto, mudei o título.') =>
  ({ type: 'result', subtype: 'success', is_error: false, total_cost_usd: total, result });
const erro = (subtype: string, total: number, extras = {}) =>
  ({ type: 'result', subtype, is_error: true, total_cost_usd: total, errors: ['detalhe técnico'], ...extras });
const fluxo = (event: unknown) => ({ type: 'stream_event', parent_tool_use_id: null, event });
const comecarTexto = fluxo({ type: 'content_block_start', content_block: { type: 'text', text: '' } });
const pedaco = (text: string) => fluxo({ type: 'content_block_delta', delta: { type: 'text_delta', text } });
const usar = (name: string) => fluxo({ type: 'content_block_start', content_block: { type: 'tool_use', name } });
const novaMensagem = fluxo({ type: 'message_start' });

const simples = (total: number, texto?: string, sessao?: string): Roteiro =>
  async function* () { yield inicio(sessao); yield sucesso(total, texto); };
const ateInterromper = (total?: number): Roteiro => async function* ({ interrompida }) {
  yield inicio();
  await interrompida;
  if (total !== undefined) yield erro('error_during_execution', total);
  throw new Error('Claude Code returned an error result');
};

function acompanhar(conversa: Conversa, desde = 0) {
  const eventos: Evento[] = [];
  const cancelar = conversa.assinar(desde, (evento) => eventos.push(evento));
  return { eventos, cancelar };
}
const doTipo = <T extends Evento['tipo']>(eventos: Evento[], tipo: T) =>
  eventos.filter((e): e is Extract<Evento, { tipo: T }> => e.tipo === tipo);
const guardados = (eventos: Evento[]) => eventos.filter((e): e is EventoGuardado => 'n' in e);
const historico = (conversa: Conversa) => guardados(acompanhar(conversa).eventos);

/** Faz o pedido e devolve o `fim` dele. */
async function pedir(conversa: Conversa, texto = 'mude o título', saldoUsd = 1) {
  const antes = doTipo(historico(conversa), 'fim').length;
  expect(conversa.pedir(texto, saldoUsd)).toBe('aceito');
  return terminar(conversa, antes);
}
async function terminar(conversa: Conversa, antes = 0) {
  await vi.waitFor(() => expect(doTipo(historico(conversa), 'fim').length).toBe(antes + 1), { timeout: 3000, interval: 5 });
  return doTipo(historico(conversa), 'fim').at(-1)!;
}

it('anotar e consultar não aparecem para o cliente, em nenhum evento', async () => {
  roteiros = [async function* () {
    yield inicio();
    yield novaMensagem;
    for (const nome of ['anotar_produto', 'anotar_tecnico', 'consultar_conhecimento']) yield usar(`mcp__sala__${nome}`);
    yield sucesso(0.1, 'Pronto.');
  }];
  const conversa = await abrir();
  const { eventos } = acompanhar(conversa);
  await pedir(conversa);
  expect(eventos.map(({ tipo }) => tipo)).toEqual(['pedido', 'atividade', 'resposta', 'fim']);
  expect(JSON.stringify(eventos)).not.toMatch(/anota|consultar|conhecimento/);
});

describe('pedido', () => {
  it('guarda pedido, resposta e fim, com `n` sem buracos, e só entrega o que é passageiro', async () => {
    roteiros = [async function* () {
      yield inicio();
      yield novaMensagem;
      yield comecarTexto;
      yield pedaco('Vou mudar');
      yield usar('Read');
      yield usar('Edit');
      yield novaMensagem;
      yield sucesso(0.25);
    }];
    const conversa = await abrir();
    const { eventos } = acompanhar(conversa);
    const fim = await pedir(conversa);

    expect(eventos.map((e) => (e.tipo === 'atividade' ? e.atividade : e.tipo))).toEqual(
      ['pedido', 'pensando', 'parcial', 'alterando', 'pensando', 'resposta', 'fim']);
    expect(guardados(eventos).map((e) => e.n)).toEqual([1, 2, 3]);
    expect(eventos.at(-2)).toMatchObject({ tipo: 'resposta', texto: 'Pronto, mudei o título.' });
    expect(fim).toMatchObject({ situacao: 'concluido', custoUsd: 0.25, custoDaSalaUsd: 0.25 });
    expect(fim).not.toHaveProperty('aviso');
    expect(fim.duracaoMs).toBeGreaterThanOrEqual(0);
    expect(Date.parse(fim.quando)).toBeGreaterThan(0);

    const linhas = readFileSync(join(pasta, 'eventos.jsonl'), 'utf8').trimEnd().split('\n').map((l) => JSON.parse(l));
    expect(linhas).toEqual(guardados(eventos));
    expect(publicador.descartes).toBe(0);
  });

  it('configura o SDK como o desenho pede', async () => {
    roteiros = [simples(0.1)];
    await pedir(await abrir(), '/clientes está feio');
    expect(consultas[0]!.prompt).toBe('/clientes está feio');
    expect(consultas[0]!.options).toMatchObject({
      model: 'modelo-x', cwd: '/srv/rascunho', permissionMode: 'bypassPermissions', allowDangerouslySkipPermissions: true,
      settingSources: [], strictMcpConfig: true, includePartialMessages: true, verbatimPrompts: true, maxBudgetUsd: 1,
      systemPrompt: { type: 'preset', preset: 'claude_code', append: 'INSTRUÇÕES' },
      tools: ['Read', 'Glob', 'Grep', 'Edit', 'Write', 'Bash'],
      env: { ANTHROPIC_AUTH_TOKEN: 'sala', PATH: '/bin' }, mcpServers: { sala: { name: 'sala' } },
    });
    expect(consultas[0]!.options?.resume).toBeUndefined();
  });

  it('recusa o segundo pedido durante o primeiro', async () => {
    roteiros = [ateInterromper(0.1)];
    const conversa = await abrir();
    expect(conversa.pedir('um', 1)).toBe('aceito');
    expect(conversa.pedir('dois', 1)).toBe('ocupado');
    conversa.interromper();
    await terminar(conversa);
    expect(doTipo(historico(conversa), 'pedido').map((e) => e.texto)).toEqual(['um']);
  });

  it('retoma a sessão e cobra só a diferença do total', async () => {
    roteiros = [simples(0.25), simples(0.75), simples(0.5)];
    const conversa = await abrir();
    expect(await pedir(conversa)).toMatchObject({ custoUsd: 0.25, custoDaSalaUsd: 0.25 });
    expect(await pedir(conversa)).toMatchObject({ custoUsd: 0.5, custoDaSalaUsd: 0.75 });
    // Total menor que o anterior: a contagem recomeçou.
    expect(await pedir(conversa)).toMatchObject({ custoUsd: 0.5, custoDaSalaUsd: 1.25 });
    expect(consultas.map((c) => c.options?.resume)).toEqual([undefined, 's1', 's1']);
    expect(consultas.map((c) => c.options?.maxBudgetUsd)).toEqual([1, 1, 1]);
  });

  it('o total zerado de uma falha não faz cobrar a sessão inteira de novo', async () => {
    roteiros = [simples(0.25), async function* () { yield erro('error_during_execution', 0); }, simples(0.5)];
    const conversa = await abrir();
    await pedir(conversa);
    expect(await pedir(conversa)).toMatchObject({ situacao: 'falhou', custoUsd: 0 });
    expect(await pedir(conversa)).toMatchObject({ custoUsd: 0.25, custoDaSalaUsd: 0.5 });
  });

  it('se a sessão não existe mais, recomeça sem ela uma única vez', async () => {
    const perdida: Roteiro = async function* () {
      yield erro('error_during_execution', 0, { startup_failure_reason: 'resume_target_not_found' });
      throw new Error('No conversation found with session ID: s1');
    };
    roteiros = [simples(0.25), perdida, simples(0.125, 'De novo.', 's2'), simples(0.25, 'Ok.', 's2')];
    const conversa = await abrir();
    await pedir(conversa);
    expect(await pedir(conversa)).toMatchObject({ situacao: 'concluido', custoUsd: 0.125, custoDaSalaUsd: 0.375 });
    expect(await pedir(conversa)).toMatchObject({ custoUsd: 0.125, custoDaSalaUsd: 0.5 });
    expect(consultas.map((c) => c.options?.resume)).toEqual([undefined, 's1', undefined, 's2']);
  });
});

describe('pontos definidos', () => {
  it('quem escreveu o pedido vai no evento, e a lista chega a quem a guarda antes de o agente começar', async () => {
    const passos: unknown[] = [];
    roteiros = [async function* () { passos.push('começou'); yield inicio(); yield sucesso(0.1); }, simples(0.2)];
    const conversa = await abrir({ aoPedir: (pontos) => void passos.push(pontos) });
    const pontos = { lista: [], proximo: 4 };
    expect(conversa.pedir('um', 1, { pontos, autor: `Bia ${TOKEN}` })).toBe('aceito');
    await terminar(conversa);
    await pedir(conversa, 'dois');
    expect(passos).toEqual([pontos, 'começou', undefined]);
    const eventos = doTipo(historico(conversa), 'pedido');
    expect(eventos[0]).toMatchObject({ texto: 'um', autor: 'Bia [removido]' });
    expect(eventos[1]).not.toHaveProperty('autor');
    expect((await abrir()).pedidos).toEqual(eventos); // também depois de o serviço reiniciar
  });

  it('cada operação nova avisa a plataforma, sem ficar no histórico', async () => {
    const conversa = await abrir();
    const { eventos } = acompanhar(conversa);
    conversa.avisar('pontos');
    expect(eventos).toEqual([{ tipo: 'pontos' }]);
    expect(historico(conversa)).toEqual([]);
  });

  it('interromper e encerrar avisam uma vez quem espera por capturas', async () => {
    for (const acao of ['interromper', 'encerrar'] as const) {
      const aoParar = vi.fn();
      roteiros = [ateInterromper(0.1)];
      const conversa = await abrir({ aoParar });
      conversa.interromper(); // sem pedido em andamento, não há o que parar
      const antes = doTipo(historico(conversa), 'fim').length;
      conversa.pedir('um', 1);
      expect(aoParar).not.toHaveBeenCalled();
      void conversa[acao]();
      await terminar(conversa, antes);
      expect(aoParar).toHaveBeenCalledOnce();
    }
  });
});

describe('interrupção', () => {
  it.each([['com resultado', 0.1], ['sem resultado', undefined]])(
    '%s: termina como interrompido, descarta o rascunho e o próximo pedido retoma', async (_caso, total) => {
      roteiros = [ateInterromper(total), simples(0.3)];
      const conversa = await abrir();
      conversa.pedir('um', 1);
      publicador.sobra = true;
      await esperar(5);
      conversa.interromper();
      conversa.interromper();
      const fim = await terminar(conversa);
      expect(fim).toMatchObject({ situacao: 'interrompido', custoUsd: total ?? 0 });
      expect(fim).not.toHaveProperty('aviso');
      expect(doTipo(historico(conversa), 'resposta')).toEqual([]);
      expect(interrupcoes).toBe(1);
      expect(publicador.descartes).toBe(1);
      expect(consultas).toHaveLength(1);

      await pedir(conversa);
      expect(consultas[1]!.options?.resume).toBe('s1');
    });

  it('antes de receber a sessão, mantém a que estava guardada', async () => {
    roteiros = [simples(0.1), async function* ({ interrompida }) { await interrompida; throw new Error('x'); }, simples(0.2)];
    const conversa = await abrir();
    await pedir(conversa);
    conversa.pedir('dois', 1);
    conversa.interromper();
    await terminar(conversa, 1);
    await pedir(conversa);
    expect(consultas[2]!.options?.resume).toBe('s1');
  });

  it('durante uma publicação, espera por ela antes de descartar e de terminar', async () => {
    roteiros = [ateInterromper(0.1)];
    const conversa = await abrir();
    const { eventos } = acompanhar(conversa);
    conversa.pedir('um', 1);
    const publicacao = Promise.withResolvers<void>();
    void publicador.emFila(() => publicacao.promise).then(() => conversa.avisar('publicada'));
    conversa.interromper();
    await esperar(30);
    expect(doTipo(eventos, 'fim')).toEqual([]);
    expect(publicador.descartes).toBe(0);
    expect(conversa.pedir('dois', 1)).toBe('ocupado');
    publicacao.resolve();
    await terminar(conversa);
    expect(guardados(eventos).map((e) => e.tipo)).toEqual(['pedido', 'publicada', 'fim']);
    expect(publicador.descartes).toBe(1);
  });

  it.each([
    [true, 'A última mudança não ficou pronta, e a versão anterior voltou.'],
    [false, 'Não foi possível voltar à versão anterior: a última mudança pode ter ficado, e a aplicação pode estar fora do ar. Fale com a equipe.'],
  ])('durante uma publicação, manda cortar a espera e diz como ficou (voltou: %s)', async (voltou, aviso) => {
    roteiros = [ateInterromper(0.1)];
    const conversa = await abrir();
    const { eventos } = acompanhar(conversa);
    conversa.pedir('um', 1);
    const publicacao = Promise.withResolvers<void>();
    void publicador.emFila(() => publicacao.promise).then(() => conversa.avisar({ voltou }));
    conversa.interromper();
    conversa.interromper();
    expect(publicador.interrupcoes).toBe(1);
    conversa.avisar('voltando');
    publicacao.resolve();
    expect(await terminar(conversa)).toMatchObject({ situacao: 'interrompido', aviso });
    expect(doTipo(eventos, 'atividade').at(-1)).toMatchObject({ atividade: 'voltando' });
    expect(guardados(eventos).map((e) => e.tipo)).toEqual(['pedido', 'fim']);
  });

  it('ao encerrar o serviço, não começa uma volta que não daria tempo de terminar', async () => {
    roteiros = [ateInterromper(0.1)];
    const conversa = await abrir();
    conversa.pedir('um', 1);
    await conversa.encerrar();
    expect(publicador.interrupcoes).toBe(0);
  });

  it('se a interrupção falha, fecha o agente na hora', async () => {
    aoInterromper = () => Promise.reject(new Error('sem conexão'));
    roteiros = [ateInterromper()];
    const conversa = await abrir();
    conversa.pedir('um', 1);
    conversa.interromper();
    expect(await terminar(conversa)).toMatchObject({ situacao: 'interrompido' });
    expect(fechamentos).toBe(1);
  });

  it('se o agente não para, fecha depois de 10 s', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      aoInterromper = async () => {}; // responde, mas não para
      roteiros = [ateInterromper()];
      const conversa = await abrir();
      conversa.pedir('um', 1);
      conversa.interromper();
      await vi.advanceTimersByTimeAsync(9_999);
      expect(fechamentos).toBe(0);
      expect(historico(conversa)).toHaveLength(1);
      await vi.advanceTimersByTimeAsync(1);
      expect(fechamentos).toBe(1);
      await conversa.encerrar();
      expect(historico(conversa).at(-1)).toMatchObject({ tipo: 'fim', situacao: 'interrompido' });
    } finally {
      vi.useRealTimers();
    }
  });

  it('sem pedido em andamento, não faz nada', async () => {
    const conversa = await abrir();
    conversa.interromper();
    expect(historico(conversa)).toEqual([]);
  });

  it('encerrar interrompe o pedido, espera por ele e não aceita outros', async () => {
    roteiros = [ateInterromper(0.1)];
    const conversa = await abrir();
    conversa.pedir('um', 1);
    await conversa.encerrar();
    expect(doTipo(historico(conversa), 'fim')[0]).toMatchObject({ situacao: 'interrompido' });
    expect(conversa.pedir('dois', 1)).toBe('ocupado');
  });
});

describe('teto e falhas', () => {
  it('sem saldo, recusa sem chamar o SDK; com ele de volta, atende na mesma sala', async () => {
    roteiros = [simples(1), simples(1.5)];
    const conversa = await abrir();
    await pedir(conversa);
    expect(conversa.pedir('mais um', 0.009)).toBe('teto');
    expect(consultas).toHaveLength(1);
    expect(historico(conversa)).toHaveLength(3);
    expect(await pedir(conversa, 'mais um', 2.5)).toMatchObject({ situacao: 'concluido' });
    expect(consultas[1]!.options?.maxBudgetUsd).toBe(2.5);
  });

  it.each([[true, 'teto', AVISO_DO_TETO], [false, 'falhou', AVISO_DE_FALHA]] as const)(
    'chamada recusada pela plataforma, por causa do teto: %s', async (atingido, situacao, aviso) => {
      roteiros = [async function* () {
        yield inicio();
        yield { type: 'assistant', parent_tool_use_id: null, error: 'unknown', message: { content: [{ type: 'text', text: 'API Error: 402' }] } };
        yield { ...sucesso(0.4, 'API Error: 402'), is_error: true };
        throw new Error('API Error: 402');
      }];
      const conversa = await abrir({ tetoAtingido: () => atingido });
      expect(await pedir(conversa)).toMatchObject({ situacao, aviso });
      expect(publicador.descartes).toBe(1);
    });

  it('o teto anotado numa chamada à parte não muda o fim de quem terminou, nem de quem falhou por outro motivo', async () => {
    roteiros = [simples(0.1), async function* () { yield inicio(); throw new Error('o processo morreu'); }];
    const conversa = await abrir({ tetoAtingido: () => true });
    expect(await pedir(conversa)).toMatchObject({ situacao: 'concluido' });
    expect(await pedir(conversa)).toMatchObject({ situacao: 'falhou' });
  });

  it('teto atingido no meio do pedido termina com o aviso e descarta', async () => {
    roteiros = [async function* () {
      yield inicio();
      yield erro('error_max_budget_usd', 1.01);
      throw new Error('Reached maximum budget');
    }];
    const conversa = await abrir();
    expect(await pedir(conversa)).toMatchObject({ situacao: 'teto', aviso: AVISO_DO_TETO, custoDaSalaUsd: 1.01 });
    expect(publicador.descartes).toBe(1);
  });

  it.each([
    ['authentication_failed', AVISO_DE_CONFIGURACAO], ['billing_error', AVISO_DE_CONFIGURACAO],
    ['rate_limit', AVISO_DE_FALHA], ['overloaded', AVISO_DE_FALHA],
  ])('%s vira aviso fixo, sem detalhe nem chave', async (error, aviso) => {
    const texto = `API Error: invalid x-api-key ${CHAVE}`;
    roteiros = [async function* () {
      yield inicio();
      yield { type: 'assistant', parent_tool_use_id: null, error, message: { content: [{ type: 'text', text: texto }] } };
      yield { ...sucesso(0, texto), is_error: true };
      throw new Error(texto);
    }];
    const conversa = await abrir();
    const { eventos } = acompanhar(conversa);
    expect(await pedir(conversa)).toMatchObject({ situacao: 'falhou', aviso });
    expect(JSON.stringify(eventos)).not.toContain(CHAVE);
    expect(JSON.stringify(eventos)).not.toContain('API Error');
    const log = registro.mock.calls.flat().join('\n');
    expect(log).toContain('API Error');
    expect(log).not.toContain(CHAVE);
  });

  it('chave recusada não espera as dez tentativas do SDK; sobrecarga espera', async () => {
    const tentar = (error: string): Roteiro => async function* () {
      yield inicio();
      for (let attempt = 1; attempt <= 10; attempt++) { tentativas++; yield { type: 'system', subtype: 'api_retry', error, attempt }; }
      yield sucesso(0.1);
    };
    let tentativas = 0;
    roteiros = [tentar('authentication_failed'), tentar('overloaded')];
    const conversa = await abrir();
    expect(await pedir(conversa)).toMatchObject({ situacao: 'falhou', aviso: AVISO_DE_CONFIGURACAO });
    expect(tentativas).toBe(3);
    expect(await pedir(conversa)).toMatchObject({ situacao: 'concluido' });
    expect(tentativas).toBe(13);
  });

  it('SDK que nem começa vira falha, e a conversa continua utilizável', async () => {
    const conversa = await abrir();
    expect(await pedir(conversa)).toMatchObject({ situacao: 'falhou', aviso: AVISO_DE_FALHA });
    roteiros = [simples(0.1)];
    expect(await pedir(conversa)).toMatchObject({ situacao: 'concluido' });
  });

  it('erro de que o próprio agente se recuperou não conta', async () => {
    const mensagem = (error?: string) => ({ type: 'assistant', parent_tool_use_id: null, error, message: { content: [] } });
    roteiros = [async function* () { yield inicio(); yield mensagem('max_output_tokens'); yield mensagem(); yield sucesso(0.1); }];
    expect(await pedir(await abrir())).toMatchObject({ situacao: 'concluido' });
  });
});

describe('falha de gravação', () => {
  // Falhas de verdade do sistema de arquivos: uma pasta no lugar do temporário, e um arquivo só de leitura.
  const impedirEstado = () => mkdirSync(join(pasta, 'estado.json.tmp'));
  const impedirEventos = (modo = 0o444) => chmodSync(join(pasta, 'eventos.jsonl'), modo);
  const doDisco = () => readFileSync(join(pasta, 'eventos.jsonl'), 'utf8').trimEnd().split('\n').map((l) => JSON.parse(l).n);

  it('em estado.json: o pedido segue até o fim, e reabrir recupera `n` e custo', async () => {
    roteiros = [simples(0.25), async function* () { yield inicio(); conversa.avisar('publicada'); yield sucesso(0.75); }];
    const conversa = await abrir();
    await pedir(conversa);
    impedirEstado();
    const { eventos } = acompanhar(conversa, 3);
    expect(await pedir(conversa)).toMatchObject({ situacao: 'concluido', custoUsd: 0.5, custoDaSalaUsd: 0.75 });
    expect(guardados(eventos).map((e) => e.tipo)).toEqual(['pedido', 'publicada', 'resposta', 'fim']);
    expect(registro).toHaveBeenCalled();

    const reaberta = await abrir();
    expect(historico(reaberta).map((e) => e.n)).toEqual([1, 2, 3, 4, 5, 6, 7]);
    roteiros = [simples(1)];
    expect(await pedir(reaberta)).toMatchObject({ custoDaSalaUsd: 1.5 }); // soma a 0,75, que só está nos eventos
  });

  it('em eventos.jsonl durante o pedido: tudo é emitido, e o que faltou é gravado depois, na ordem', async () => {
    roteiros = [async function* () {
      yield inicio();
      impedirEventos();
      expect(() => conversa.avisar('publicada')).not.toThrow();
      yield sucesso(0.25);
    }, simples(0.5)];
    const conversa = await abrir();
    const { eventos } = acompanhar(conversa);
    await pedir(conversa);
    expect(guardados(eventos).map((e) => [e.n, e.tipo])).toEqual([[1, 'pedido'], [2, 'publicada'], [3, 'resposta'], [4, 'fim']]);
    expect(doDisco()).toEqual([1]);

    impedirEventos(0o644);
    appendFileSync(join(pasta, 'eventos.jsonl'), '{"n":2,"ti'); // o que uma gravação pela metade deixaria
    await pedir(conversa);
    expect(doDisco()).toEqual([1, 2, 3, 4, 5, 6, 7]);
    expect(historico(await abrir()).map((e) => e.n)).toEqual([1, 2, 3, 4, 5, 6, 7]);
  });

  it('em eventos.jsonl ao pedir: recusa sem deixar rastro', async () => {
    roteiros = [simples(0.25), simples(0.5)];
    const conversa = await abrir();
    await pedir(conversa);
    const { eventos } = acompanhar(conversa, 3);
    impedirEventos();
    expect(() => conversa.pedir('perdido', 1)).toThrow();
    expect(eventos).toEqual([]);
    expect(historico(conversa)).toHaveLength(3);
    expect(consultas).toHaveLength(1);
    impedirEventos(0o644);
    await pedir(conversa, 'dois');
    expect(doDisco()).toEqual([1, 2, 3, 4, 5, 6]);
    expect(doTipo(historico(await abrir()), 'pedido').map((e) => e.texto)).toEqual(['mude o título', 'dois']);
  });
});

it('volta a gravar mesmo se nem criar eventos.jsonl tinha sido possível', async () => {
  roteiros = [simples(0.25)];
  const conversa = await abrir();
  chmodSync(pasta, 0o555);
  expect(() => conversa.pedir('perdido', 1)).toThrow();
  chmodSync(pasta, 0o755);
  expect(await pedir(conversa)).toMatchObject({ n: 3 });
  expect(historico(await abrir())).toHaveLength(3);
});

describe('anotação depois da resposta', () => {
  const RESPOSTA = 'Agora só o gerente cancela o pedido, e a tela mostra o motivo.';
  const mensagem = (...content: unknown[]) => ({ type: 'assistant', parent_tool_use_id: null, message: { content } });
  const escreveu = (text: string) => ({ type: 'text', text });
  const usou = (nome: string) => ({ type: 'tool_use', name: /^(anotar|consultar)|_pontos?$/.test(nome) ? `mcp__sala__${nome}` : nome });
  const roteiro = (total: number, resultado: string, ...mensagens: unknown[]): Roteiro => async function* () {
    yield inicio();
    yield* mensagens;
    yield sucesso(total, resultado);
  };
  const respostas = (conversa: Conversa) => doTipo(historico(conversa), 'resposta').map(({ texto }) => texto);

  it.each([
    ['vazia', '', [mensagem(escreveu(RESPOSTA), usou('anotar_produto'))]],
    ['curta', 'Pronto.', [mensagem(escreveu(RESPOSTA)), mensagem(usou('anotar_tecnico')), mensagem(escreveu('Pronto.'))]],
    ['vazia sem nada antes', ' ', [mensagem(usou('anotar_produto'))]],
    ['curta, com uma consulta depois da anotação', 'Pronto.', [mensagem(escreveu(RESPOSTA), usou('anotar_produto')), mensagem(usou('consultar_conhecimento'))]],
    ...['registrar_ponto', 'alterar_ponto', 'remover_ponto', 'ver_pontos'].map((nome): [string, string, unknown[]] =>
      [`curta, depois de ${nome}`, 'Registrei.', [mensagem(escreveu(RESPOSTA), usou(nome)), mensagem(escreveu('Registrei.'))]]),
  ])('a final %s é pedida de novo, e só a completa é guardada', async (_caso, resultado, mensagens) => {
    roteiros = [roteiro(0.1, resultado, ...mensagens), simples(0.2, RESPOSTA)];
    const conversa = await abrir();
    const fim = await pedir(conversa);
    expect(fim).toMatchObject({ situacao: 'concluido' });
    expect(fim).not.toHaveProperty('aviso');
    expect(respostas(conversa)).toEqual([RESPOSTA]);
    expect(consultas[1]!.prompt).toMatch(/anotação ou dos pontos[^]*resposta final[^]*registrou um ponto/);
    expect(consultas[1]!.options!.resume).toBe('s1');
    expect(doTipo(historico(conversa), 'pedido')).toHaveLength(1);
  });

  it.each([
    ['a consulta veio antes da resposta', [mensagem(escreveu('Vou ver o que já se sabe.'), usou('consultar_conhecimento')), mensagem(escreveu(RESPOSTA))]],
    ['a anotação veio antes da resposta', [mensagem(escreveu('Achei a regra.'), usou('anotar_produto')), mensagem(escreveu(RESPOSTA))]],
    ['o ponto foi registrado antes da resposta', [mensagem(escreveu('Vou registrar.'), usou('ver_pontos'), usou('registrar_ponto')), mensagem(escreveu(RESPOSTA))]],
    ['houve outra ferramenta depois dela', [mensagem(escreveu(RESPOSTA + RESPOSTA), usou('anotar_produto')), mensagem(usou('Read')), mensagem(escreveu(RESPOSTA))]],
    ['a final foi escrita de novo, com quase o mesmo tamanho', [mensagem(escreveu(`${RESPOSTA} É isso.`), usou('anotar_produto')), mensagem(escreveu(RESPOSTA))]],
    ['nada foi anotado', [mensagem(escreveu(RESPOSTA + RESPOSTA), usou('Read')), mensagem(escreveu(RESPOSTA))]],
  ])('não pede de novo quando %s', async (_caso, mensagens) => {
    roteiros = [roteiro(0.1, RESPOSTA, ...mensagens)];
    const conversa = await abrir();
    await pedir(conversa);
    expect(consultas).toHaveLength(1);
    expect(respostas(conversa)).toEqual([RESPOSTA]);
  });

  it('se pedir de novo não der certo, ou não houver saldo, vale o que veio, e nunca o texto intermediário', async () => {
    const intermediario = mensagem(escreveu('Raciocínio intermediário, que o cliente não deve receber.'), usou('anotar_produto'));
    roteiros = [roteiro(0.1, 'Pronto.', intermediario), async function* () { yield inicio(); yield erro('error_during_execution', 0.2); }];
    const conversa = await abrir();
    expect(await pedir(conversa)).toMatchObject({ situacao: 'concluido' });
    roteiros = [roteiro(0.6, '', intermediario)];
    expect(await pedir(conversa, 'outro', 0.4)).toMatchObject({ situacao: 'concluido', aviso: expect.stringContaining('sem escrever uma resposta') });
    expect(respostas(conversa)).toEqual(['Pronto.']);
    expect(consultas).toHaveLength(3);
  });
});

it('resposta vazia termina com um aviso', async () => {
  roteiros = [simples(0.1, ' ')];
  const conversa = await abrir();
  expect(await pedir(conversa)).toMatchObject({
    situacao: 'concluido', aviso: 'O agente terminou sem escrever uma resposta. Confira a tela ou pergunte de novo.',
  });
  expect(doTipo(historico(conversa), 'resposta')).toEqual([]);
});

describe('mudança sem publicar', () => {
  const deixarSobra = (total: number, texto?: string): Roteiro =>
    async function* () { yield inicio(); publicador.sobra = true; yield sucesso(total, texto); };

  it('pede uma vez ao agente e fica com a resposta que vem depois', async () => {
    roteiros = [deixarSobra(0.1, 'Mudei.'), async function* () { publicador.sobra = false; yield sucesso(0.2, 'Mudei e publiquei.'); }];
    const conversa = await abrir();
    const fim = await pedir(conversa);
    expect(fim).toMatchObject({ situacao: 'concluido', custoUsd: 0.2 });
    expect(fim).not.toHaveProperty('aviso');
    expect(consultas[1]!.prompt).toMatch(/publi/i);
    expect(consultas[1]!.options).toMatchObject({ resume: 's1', maxBudgetUsd: 0.9 }); // o que sobrou do saldo
    expect(historico(conversa).map((e) => e.tipo)).toEqual(['pedido', 'resposta', 'fim']);
    expect(doTipo(historico(conversa), 'resposta')[0]!.texto).toBe('Mudei e publiquei.');
    expect(publicador.descartes).toBe(0);
  });

  it('se ainda sobra, descarta e avisa, sem pedir de novo', async () => {
    roteiros = [deixarSobra(0.1), deixarSobra(0.2)];
    const conversa = await abrir();
    expect(await pedir(conversa)).toMatchObject({ situacao: 'concluido', aviso: AVISO_DE_DESCARTE });
    expect(consultas).toHaveLength(2);
    expect(publicador.descartes).toBe(1);
  });

  it('sem saldo para o pedido extra, descarta e avisa', async () => {
    roteiros = [deixarSobra(1)];
    expect(await pedir(await abrir())).toMatchObject({ situacao: 'concluido', aviso: AVISO_DE_DESCARTE });
    expect(consultas).toHaveLength(1);
    expect(publicador.descartes).toBe(1);
  });

  it('git que falha ao descartar não prende a conversa', async () => {
    roteiros = [ateInterromper(0.1)];
    publicador.descartarRascunho = () => Promise.reject(new Error('git'));
    const conversa = await abrir();
    conversa.pedir('um', 1);
    conversa.interromper();
    expect(await terminar(conversa)).toMatchObject({ situacao: 'interrompido' });
  });
});

describe('aviso ao modelo depois de um descarte', () => {
  const semComecar: Roteiro = async function* () { throw new Error('o processo não abriu'); };
  const avisado = (texto: string) => `${AVISO_AO_MODELO}\n\n${texto}`;
  const prompts = () => consultas.map((c) => c.prompt);

  it('vai uma vez no pedido seguinte, e nunca no evento que a pessoa vê', async () => {
    roteiros = [ateInterromper(0.1), simples(0.2), simples(0.3)];
    const conversa = await abrir();
    conversa.pedir('um', 1);
    await esperar(5);
    conversa.interromper();
    await terminar(conversa);
    await pedir(conversa, 'dois');
    await pedir(conversa, 'três');
    expect(prompts()).toEqual(['um', avisado('dois'), 'três']);
    expect(doTipo(historico(conversa), 'pedido').map((e) => e.texto)).toEqual(['um', 'dois', 'três']);
    expect(readFileSync(join(pasta, 'eventos.jsonl'), 'utf8')).not.toContain('Aviso do sistema');
  });

  it('sobrevive ao reinício e só sai quando uma consulta começa de fato', async () => {
    roteiros = [semComecar, semComecar, simples(0.1), simples(0.2)];
    await pedir(await abrir(), 'um');
    const conversa = await abrir();
    await pedir(conversa, 'dois');
    await pedir(conversa, 'três');
    await pedir(conversa, 'quatro');
    expect(prompts()).toEqual(['um', avisado('dois'), avisado('três'), 'quatro']);
  });

  it('interrompido antes de a consulta começar, o pedido não gasta o aviso', async () => {
    roteiros = [semComecar, async function* ({ interrompida }) { await interrompida; throw new Error('x'); }, simples(0.1)];
    const conversa = await abrir();
    await pedir(conversa, 'um');
    conversa.pedir('dois', 1);
    conversa.interromper();
    await terminar(conversa, 1);
    await pedir(conversa, 'três');
    expect(prompts().at(-1)).toBe(avisado('três'));
  });

  it('vale para o pedido que ficou pela metade quando o serviço caiu', async () => {
    roteiros = [simples(0.25), simples(0.5)];
    await pedir(await abrir(), 'um');
    appendFileSync(join(pasta, 'eventos.jsonl'),
      `${JSON.stringify({ n: 4, quando: new Date().toISOString(), tipo: 'pedido', texto: 'x' })}\n`);
    await pedir(await abrir(), 'dois');
    expect(prompts()).toEqual(['um', avisado('dois')]);
  });

  it('vale também quando o pedido termina, mas a sobra é descartada', async () => {
    roteiros = [async function* () { yield inicio(); publicador.sobra = true; yield sucesso(0.9999); }, simples(1)];
    const conversa = await abrir();
    expect(await pedir(conversa, 'um')).toMatchObject({ situacao: 'concluido', aviso: AVISO_DE_DESCARTE });
    const outra = await abrir();
    await pedir(outra, 'dois');
    expect(prompts()).toEqual(['um', avisado('dois')]);
  });
});

describe('descarte que falha', () => {
  /** Os primeiros `falhas` descartes falham; os outros, não. */
  const falharDescartes = (falhas: number) => {
    const descartar = publicador.descartarRascunho;
    let tentativas = 0;
    publicador.descartarRascunho = () => (++tentativas <= falhas ? Promise.reject(new Error('git')) : descartar());
    return () => tentativas;
  };

  it('é refeito antes de o pedido seguinte chamar o modelo, também depois de um reinício', async () => {
    const tentativas = falharDescartes(1);
    roteiros = [async function* () { yield inicio(); throw new Error('caiu'); }, async function* () {
      expect(publicador.descartes).toBe(1);
      yield inicio();
      yield sucesso(0.1);
    }];
    expect(await pedir(await abrir(), 'um')).toMatchObject({ situacao: 'falhou' });
    expect(publicador.descartes).toBe(0);
    expect(await pedir(await abrir(), 'dois')).toMatchObject({ situacao: 'concluido' });
    expect(tentativas()).toBe(2);
    expect(consultas[1]!.prompt).toBe(`${AVISO_AO_MODELO}\n\ndois`);
  });

  it('se falha de novo, o pedido falha sem chamar o modelo, e o seguinte tenta outra vez', async () => {
    const tentativas = falharDescartes(2);
    roteiros = [async function* () { yield inicio(); throw new Error('caiu'); }, simples(0.1), simples(0.2)];
    const conversa = await abrir();
    await pedir(conversa, 'um');
    expect(await pedir(conversa, 'dois')).toMatchObject({ situacao: 'falhou', aviso: AVISO_DE_FALHA, custoUsd: 0 });
    expect(consultas).toHaveLength(1);
    expect(tentativas()).toBe(2);
    expect(await pedir(conversa, 'três')).toMatchObject({ situacao: 'concluido' });
    await pedir(conversa, 'quatro');
    expect(tentativas()).toBe(3);
    expect(consultas.map((c) => c.prompt)).toEqual(['um', `${AVISO_AO_MODELO}\n\ntrês`, 'quatro']);
  });
});

describe('textos parciais', () => {
  it('leva o texto acumulado do trecho, no máximo um a cada 100 ms, e sempre o último', async () => {
    roteiros = [async function* () {
      yield inicio();
      yield comecarTexto;
      for (let i = 0; i < 30; i++) { yield pedaco(`${i} `); await esperar(8); }
      yield usar('Read');
      yield comecarTexto;
      yield pedaco('Outro');
      yield pedaco(' trecho');
      yield sucesso(0.1);
    }];
    const conversa = await abrir();
    const parciais: { texto: string; em: number }[] = [];
    conversa.assinar(0, (e) => { if (e.tipo === 'parcial') parciais.push({ texto: e.texto, em: performance.now() }); });
    await pedir(conversa);
    const primeiroTrecho = Array.from({ length: 30 }, (_, i) => `${i} `).join('');
    for (const { texto } of parciais.slice(0, 3)) expect(primeiroTrecho.startsWith(texto)).toBe(true);
    expect(parciais.at(-1)!.texto).toBe('Outro trecho');
    for (let i = 1; i < parciais.length; i++) expect(parciais[i]!.em - parciais[i - 1]!.em).toBeGreaterThan(95);
  });

  it('tira também o segredo de teste com espaços nas pontas ou escapado num JSON, partido em qualquer lugar', async () => {
    const segredo = ' se"nha inventada\\1 ';
    const escapado = JSON.stringify({ segredo });
    for (const corte of [1, 4, 7, 10, 14]) {
      const onde = escapado.indexOf('se\\"nha') + corte;
      roteiros.push(async function* () {
        yield inicio();
        yield comecarTexto;
        for (const parte of [escapado.slice(0, onde), escapado.slice(onde), ` e ${segredo}`]) { yield pedaco(parte); await esperar(110); }
        yield sucesso(0.1, `${escapado} e ${segredo}.`);
      });
      const conversa = await abrir({ segredos: [segredo], pastaDeEstado: mkdtempSync(join(pasta, 'c-')) });
      const { eventos } = acompanhar(conversa);
      await pedir(conversa, 'x');
      const textos = [...doTipo(eventos, 'parcial'), ...doTipo(eventos, 'resposta')].map(({ texto }) => texto);
      expect(textos).toHaveLength(4);
      expect(textos.join('\n'), String(corte)).not.toMatch(/inventada|se\\"nha |se"nha i/);
    }
  });

  it('a resposta final que termina como um segredo começa chega inteira; o pedaço que ainda está chegando, não', async () => {
    roteiros = [async function* () {
      yield inicio();
      yield comecarTexto;
      yield pedaco('Vou fazer um teste');
      yield sucesso(0.1, 'Vou fazer um teste');
    }];
    const conversa = await abrir({ segredos: ['teste12345'] });
    const { eventos } = acompanhar(conversa);
    await pedir(conversa, 'faça um teste');
    expect(doTipo(eventos, 'pedido')[0]!.texto).toBe('faça um teste');
    expect(doTipo(eventos, 'parcial').at(-1)!.texto).toBe('Vou fazer um [removido]');
    expect(doTipo(eventos, 'resposta')[0]!.texto).toBe('Vou fazer um teste');
  });

  it('tira a chave e o token de tudo, mesmo em pedaços', async () => {
    roteiros = [async function* () {
      yield inicio();
      yield comecarTexto;
      yield pedaco('A chave é ');
      for (const parte of CHAVE.match(/.{1,6}/g)!) { yield pedaco(parte); await esperar(60); }
      yield pedaco('!');
      yield sucesso(0.1, `Chave ${CHAVE} e token ${TOKEN}.`);
    }];
    const conversa = await abrir();
    const { eventos } = acompanhar(conversa);
    await pedir(conversa, `minha chave é ${CHAVE}`);
    expect(doTipo(eventos, 'pedido')[0]!.texto).toBe('minha chave é [removido]');
    expect(doTipo(eventos, 'resposta')[0]!.texto).toBe('Chave [removido] e token [removido].');
    const parciais = doTipo(eventos, 'parcial').map((e) => e.texto);
    expect(parciais.length).toBeGreaterThan(3);
    expect(parciais.at(-1)).toBe('A chave é [removido]!');
    expect(parciais.join('\n')).not.toContain(CHAVE.slice(0, 8));
    expect(readFileSync(join(pasta, 'eventos.jsonl'), 'utf8')).not.toContain(CHAVE);
    expect(consultas[0]!.prompt).toContain(CHAVE);
  });
});

describe('assinatura', () => {
  it('entrega os guardados na hora, depois a atividade e o parcial atuais, e então os novos', async () => {
    const continuar = Promise.withResolvers<void>();
    roteiros = [simples(0.1), async function* () {
      yield inicio(); yield comecarTexto; yield pedaco('Vou ver'); yield usar('Bash');
      await continuar.promise;
      yield sucesso(0.2);
    }];
    const conversa = await abrir();
    await pedir(conversa);
    conversa.pedir('dois', 1);
    await esperar(20);

    const { eventos, cancelar } = acompanhar(conversa, 2);
    expect(eventos.map((e) => ('n' in e ? e.n : e))).toEqual(
      [3, 4, { tipo: 'atividade', atividade: 'alterando' }, { tipo: 'parcial', texto: 'Vou ver' }]);
    const outra = acompanhar(conversa, 4);
    cancelar();
    continuar.resolve();
    await terminar(conversa, 1);
    expect(eventos).toHaveLength(4);
    expect(guardados(outra.eventos).map((e) => e.n)).toEqual([5, 6]);
    expect(acompanhar(conversa, 6).eventos).toEqual([]); // sem pedido, nada de passageiro
  });

  it('assinante que lança não atrapalha a conversa', async () => {
    roteiros = [simples(0.1)];
    const conversa = await abrir();
    conversa.assinar(0, () => { throw new Error('tela'); });
    expect(await pedir(conversa)).toMatchObject({ situacao: 'concluido' });
  });
});

describe('reabertura', () => {
  it('destrava o git antes de descartar o que ficou pela metade, e só ao abrir', async () => {
    writeFileSync(join(pasta, 'eventos.jsonl'),
      `${JSON.stringify({ n: 1, quando: new Date().toISOString(), tipo: 'pedido', texto: 'x' })}\n`);
    const descartesAoDestravar: number[] = [];
    publicador.destravar = async () => void descartesAoDestravar.push(publicador.descartes);
    roteiros = [simples(0.1)];
    await pedir(await abrir());
    expect(descartesAoDestravar).toEqual([0]);
    expect(publicador.descartes).toBe(1);
  });

  it('mantém `n`, custo e sessão', async () => {
    roteiros = [simples(0.25), simples(0.75)];
    await pedir(await abrir());
    const conversa = await abrir();
    expect(historico(conversa).map((e) => e.n)).toEqual([1, 2, 3]);
    expect(await pedir(conversa)).toMatchObject({ n: 6, custoUsd: 0.5, custoDaSalaUsd: 0.75 });
    expect(consultas[1]!.options).toMatchObject({ resume: 's1', maxBudgetUsd: 1 });
    expect(existsSync(join(pasta, 'estado.json.tmp'))).toBe(false);
  });

  it('termina como falha o pedido que ficou pela metade e descarta o rascunho', async () => {
    roteiros = [simples(0.25)];
    await pedir(await abrir());
    appendFileSync(join(pasta, 'eventos.jsonl'),
      `${JSON.stringify({ n: 4, quando: new Date().toISOString(), tipo: 'pedido', texto: 'x' })}\n`);
    const conversa = await abrir();
    expect(historico(conversa).at(-1)).toMatchObject(
      { n: 5, tipo: 'fim', situacao: 'falhou', aviso: AVISO_DE_FALHA, custoUsd: 0, custoDaSalaUsd: 0.25 });
    expect(publicador.descartes).toBe(1);
    await abrir();
    expect(publicador.descartes).toBe(1);
  });

  it('tolera a última linha cortada, sem estragar as próximas', async () => {
    roteiros = [simples(0.25), simples(0.5)];
    await pedir(await abrir());
    appendFileSync(join(pasta, 'eventos.jsonl'), '{"n":4,"tipo":"ped');
    await pedir(await abrir());
    expect(historico(await abrir()).map((e) => e.n)).toEqual([1, 2, 3, 4, 5, 6]);
  });

  it('sem um estado legível, conta o custo pelos eventos', async () => {
    roteiros = [simples(1), simples(1.5, undefined, 's2')];
    await pedir(await abrir());
    writeFileSync(join(pasta, 'estado.json'), '{');
    expect(await pedir(await abrir())).toMatchObject({ custoDaSalaUsd: 2.5 });
  });
});

describe('no preparo, em que não há rascunho', () => {
  const noPreparo = (mais: Partial<OpcoesDaConversa> = {}) => abrir({ publicador: undefined, pastaDeTrabalho: '/srv/projeto', ...mais });

  it('trabalha na pasta do projeto, não confere nem descarta nada, e não avisa da falta de resposta', async () => {
    roteiros = [simples(0.1, '')];
    const conversa = await noPreparo();
    const fim = await pedir(conversa);
    expect(consultas[0]!.options!.cwd).toBe('/srv/projeto');
    expect(fim).toMatchObject({ situacao: 'concluido' });
    expect(fim).not.toHaveProperty('aviso');
    expect(publicador.descartes).toBe(0);
  });

  it('a anotação feita por último não gasta outra consulta', async () => {
    roteiros = [async function* () {
      yield inicio();
      yield { type: 'assistant', parent_tool_use_id: null, message: { content: [{ type: 'text', text: 'Vou anotar isto agora.' }, { type: 'tool_use', name: 'mcp__preparo__anotar_tecnico' }] } };
      yield sucesso(0.1, '');
    }];
    await pedir(await noPreparo());
    expect(consultas).toHaveLength(1);
  });

  it('depois de um pedido que não terminou, o aviso não fala em rascunho', async () => {
    roteiros = [async function* () { yield inicio(); throw new Error('o processo morreu'); }, simples(0.1)];
    const conversa = await noPreparo();
    expect(await pedir(conversa)).toMatchObject({ situacao: 'falhou' });
    await pedir(conversa, 'continue');
    expect(consultas[1]!.prompt).toMatch(/^\[Aviso do sistema: o pedido anterior não terminou\./);
    expect(consultas[1]!.prompt).not.toMatch(/rascunho|publicado/);
  });

  it('interromper para o agente', async () => {
    roteiros = [ateInterromper()];
    const conversa = await noPreparo();
    conversa.pedir('prepare', 1);
    await vi.waitFor(() => expect(consultas).toHaveLength(1));
    conversa.interromper();
    expect(await terminar(conversa)).toMatchObject({ situacao: 'interrompido' });
  });
});

describe('o aviso de que um pedido começou', () => {
  it('só vem depois de ele ser guardado: o que não pôde ser aceito não apaga nada', async () => {
    const aoPedir = vi.fn(() => expect(historico(conversa)).toMatchObject([{ tipo: 'pedido', texto: 'mude' }]));
    roteiros = [ateInterromper()];
    const conversa = await abrir({ aoPedir });
    expect(conversa.pedir('sem saldo', 0)).toBe('teto');
    chmodSync(pasta, 0o555);
    expect(() => conversa.pedir('sem disco', 1)).toThrow();
    expect(aoPedir).not.toHaveBeenCalled();
    chmodSync(pasta, 0o755);
    expect(conversa.pedir('mude', 1)).toBe('aceito');
    expect(conversa.pedir('outro', 1)).toBe('ocupado');
    expect(aoPedir).toHaveBeenCalledOnce();
    conversa.interromper();
    await terminar(conversa);
  });

  it('se falhar, o pedido termina como falho, sem chamar o modelo', async () => {
    const conversa = await abrir({ aoPedir: () => { throw new Error('disco cheio'); } });
    expect(await pedir(conversa)).toMatchObject({ situacao: 'falhou' });
    expect(consultas).toHaveLength(0);
  });
});
