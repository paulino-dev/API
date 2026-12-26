import { EventEmitter } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { CapturaDoNavegador } from '../../agente/src/captura.ts';
import type { OpcoesDaConversa } from '../../agente/src/conversa.ts';
import type { criarFerramentas } from '../../agente/src/ferramentas.ts';
import type { OpcoesDoServidor } from '../../agente/src/servidor.ts';

// O ponto de entrada inteiro, sem abrir porta, navegador nem o SDK.
const feitos = vi.hoisted(() => ({
  capturas: [] as unknown[], ferramentas: [] as unknown[][], conversas: [] as unknown[], servidores: [] as string[], portas: [] as string[],
  falsa: { pedidos: [] as unknown[], avisos: [] as unknown[] }, preparos: [] as unknown[], opcoesDoServidor: [] as unknown[], esquecidos: [] as true[],
}));
class ServidorFalso extends EventEmitter {
  listen() { queueMicrotask(() => this.emit('listening')); return this; }
  close() {}
  closeAllConnections() {}
}
vi.mock('../../agente/src/servidor.ts', () => ({
  PORTA_DO_AGENTE: 5190, criarServidorDoAgente: (_conversa: unknown, _token: string, opcoes: unknown) => (
    feitos.servidores.push('conversa'), feitos.opcoesDoServidor.push(opcoes), new ServidorFalso()),
}));
vi.mock('../../agente/src/portao.ts', () => ({ criarPortaLocal: async () => (feitos.portas.push('local'), { porta: 1, tetoAtingido: () => false, aceitar: () => {} }), ambienteDoSdk: () => ({}) }));
vi.mock('../../agente/src/prova.ts', () => ({ Prova: class {}, criarServidorDaProva: () => (feitos.servidores.push('prova'), new ServidorFalso()) }));
vi.mock('../../agente/src/preparo.ts', () => ({
  Preparo: class {
    desfecho = { tipo: 'pergunta', pergunta: 'Qual?' };
    constructor(opcoes: unknown) { feitos.preparos.push(opcoes); }
    esquecer() { feitos.esquecidos.push(true); }
  },
  CapturaDoPreparo: class {}, criarFerramentasDoPreparo: () => ({ name: 'preparo' }),
}));
vi.mock('@anthropic-ai/claude-agent-sdk', async (importar) => ({
  ...(await importar<object>()), query: () => { throw new Error('o SDK não pode ser usado'); },
}));
vi.mock('../../agente/src/captura.ts', () => ({
  lerDemonstracao: () => undefined,
  CapturaDoNavegador: class { constructor(opcoes: unknown) { feitos.capturas.push(opcoes); } },
}));
vi.mock('../../agente/src/ferramentas.ts', () => ({
  definirFerramentasDeConhecimento: () => [], criarFerramentas: (...argumentos: unknown[]) => (feitos.ferramentas.push(argumentos), { name: 'sala' }),
}));
vi.mock('../../agente/src/conversa.ts', () => ({ Conversa: { abrir: async (opcoes: unknown) => (feitos.conversas.push(opcoes), {
  get pedidos() { return feitos.falsa.pedidos; }, avisar: (aviso: unknown) => feitos.falsa.avisos.push(aviso),
}) } }));

const APOIO = [{ nome: 'api', porta: 3001, caminhos: ['/api', '/imagens'] }, { nome: 'fila', porta: 3002 }];
let pasta: string;
let saidas: ReturnType<typeof vi.spyOn>;
const sinais = () => ['SIGTERM', 'SIGINT'].map((sinal) => process.listeners(sinal as 'SIGTERM'));
let antes: ReturnType<typeof sinais>;

beforeEach(() => {
  pasta = mkdtempSync(join(tmpdir(), 'principal-'));
  antes = sinais();
  vi.spyOn(console, 'log').mockImplementation(() => {});
  vi.spyOn(console, 'error').mockImplementation(() => {});
  saidas = vi.spyOn(process, 'exit').mockImplementation((() => {}) as never);
  for (const [nome, valor] of Object.entries({
    API_AGENTE_TOKEN: 'token', API_AGENTE_MODELO: 'modelo', API_AGENTE_DADOS: pasta,
    API_AGENTE_RECEITA: JSON.stringify({ instrucoes: 'siga', porta: 5173, prontidao: { caminho: '/', status: 200 }, apoio: APOIO }),
  })) vi.stubEnv(nome, valor);
  for (const lista of Object.values(feitos)) if (Array.isArray(lista)) lista.length = 0;
  feitos.falsa = { pedidos: [], avisos: [] };
  vi.resetModules();
});
afterEach(() => {
  ['SIGTERM', 'SIGINT'].forEach((sinal, i) => {
    for (const ouvinte of process.listeners(sinal as 'SIGTERM')) if (!antes[i]!.includes(ouvinte)) process.off(sinal, ouvinte);
  });
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  rmSync(pasta, { recursive: true, force: true });
});

const iniciar = () => import('../../agente/src/principal.ts');

it('os processos de apoio chegam à captura, ao registro que o agente lê e às instruções', async () => {
  await iniciar();
  expect(saidas).not.toHaveBeenCalled();
  expect(feitos.capturas).toEqual([expect.objectContaining({ porta: 5173, apoio: APOIO } satisfies Partial<ConstructorParameters<typeof CapturaDoNavegador>[0]>)]);
  expect((feitos.ferramentas[0] as Parameters<typeof criarFerramentas>)[7]).toEqual(APOIO);
  const { instrucoes } = feitos.conversas[0] as OpcoesDaConversa;
  expect(instrucoes).toContain('`/api`, `/imagens`');
  expect(feitos).toMatchObject({ servidores: ['conversa'], portas: ['local'], preparos: [] }); // a prova e o preparo só existem quando pedidos
  expect(feitos.conversas[0]).toMatchObject({ ferramentas: { name: 'sala' }, publicador: expect.anything() });
  expect(feitos.opcoesDoServidor[0]).not.toHaveProperty('desfecho');
});

it('numa sala, os pontos ligam o pedido, as ferramentas, a conversa e as rotas', async () => {
  await iniciar();
  const [, , , , mudancas, outras] = feitos.ferramentas[0] as Parameters<typeof criarFerramentas>;
  expect(outras.map(({ name }) => name)).toContain('registrar_ponto');
  const { aoPedir, aoParar } = feitos.conversas[0] as OpcoesDaConversa;
  const { pontos, imagem } = feitos.opcoesDoServidor[0] as OpcoesDoServidor;
  feitos.falsa.pedidos = [{ texto: 'mais um telefone', autor: 'Bia' }];
  aoPedir!(undefined); // de uma plataforma que não manda a lista
  expect(await mudancas.comecar([]).terminar('c1', 'Telefone')).toBe(1);
  expect(mudancas.desfeita('c1')).toEqual([]);
  expect(pontos!(0)).toEqual([
    { n: 1, tipo: 'mudanca', numero: 1, commit: 'c1', resumo: 'Telefone', pedido: 'mais um telefone', pedidoDe: 'Bia', telas: [] }, { n: 2, tipo: 'desfeita', commit: 'c1' }]);
  expect(feitos.falsa.avisos).toEqual(['pontos', 'pontos']);
  expect(imagem!(1, 0, 'antes')).toBeUndefined();
  aoPedir!({ lista: [], proximo: 6 });
  const registrar = outras.find(({ name }) => name === 'registrar_ponto')!;
  await registrar.handler({ titulo: 't', descricao: 'd', frase: 'telefone' } as never, undefined);
  expect(pontos!(2)).toMatchObject([{ tipo: 'registrar', numero: 6 }]);
  expect(() => aoParar!()).not.toThrow();
});

it('no modo de prova, só existe o serviço da prova: nem conversa, nem portão, nem ferramentas', async () => {
  vi.stubEnv('API_AGENTE_MODO', 'prova');
  await iniciar();
  expect(saidas).not.toHaveBeenCalled();
  expect(feitos).toMatchObject({ servidores: ['prova'], portas: [], conversas: [], ferramentas: [], preparos: [] });
});

it('no modo de preparo, a conversa é a do preparo, sem nada do que é de uma sala', async () => {
  vi.stubEnv('API_AGENTE_MODO', 'preparo');
  vi.stubEnv('API_AGENTE_RECEITA', undefined);
  vi.stubEnv('API_AGENTE_PREPARO', '{"dadosFicticios":true,"demonstracao":false}');
  vi.stubEnv('API_AGENTE_SEGREDO_SENHA_DO_PACOTE', 'valor-de-teste-inventado');
  await iniciar();
  expect(saidas).not.toHaveBeenCalled();
  expect(feitos).toMatchObject({ servidores: ['conversa'], portas: ['local'], ferramentas: [], capturas: [] });
  expect(feitos.preparos).toEqual([expect.objectContaining({ projeto: '/srv/projeto', pastaDeDados: pasta, tem: { dadosFicticios: true, demonstracao: false } })]);
  const { publicador, aoPedir, ferramentas, pastaDeTrabalho, instrucoes, ambiente, segredos } = feitos.conversas[0] as OpcoesDaConversa;
  expect(publicador).toBeUndefined();
  expect([ferramentas.name, pastaDeTrabalho]).toEqual(['preparo', '/srv/projeto']);
  expect(instrucoes).toContain('`SENHA_DO_PACOTE`');
  expect(instrucoes).toContain('/srv/dados-ficticios.sql');
  expect(segredos).toEqual(expect.arrayContaining(['token', 'valor-de-teste-inventado']));
  expect(ambiente).toMatchObject({ BASH_DEFAULT_TIMEOUT_MS: '600000', BASH_MAX_TIMEOUT_MS: '1800000' });
  aoPedir!();
  expect(feitos.esquecidos).toEqual([true]);
  for (const daSala of ['pontos', 'imagem']) expect(feitos.opcoesDoServidor[0]).not.toHaveProperty(daSala);
  const { desfecho, limiteDoTexto } = feitos.opcoesDoServidor[0] as OpcoesDoServidor;
  expect(desfecho!()).toEqual({ tipo: 'pergunta', pergunta: 'Qual?' });
  expect(limiteDoTexto).toBe(16_000);
});

it('um modo desconhecido impede o serviço de subir', async () => {
  vi.stubEnv('API_AGENTE_MODO', 'outro');
  await iniciar();
  expect(saidas).toHaveBeenCalledWith(1);
  expect(feitos.servidores).toEqual([]);
});
