import { EventEmitter } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { CapturaDoNavegador } from '../../agente/src/captura.ts';
import type { OpcoesDaConversa } from '../../agente/src/conversa.ts';
import type { criarFerramentas } from '../../agente/src/ferramentas.ts';

// O ponto de entrada inteiro, sem abrir porta, navegador nem o SDK.
const feitos = vi.hoisted(() => ({
  capturas: [] as unknown[], ferramentas: [] as unknown[][], conversas: [] as unknown[], servidores: [] as string[], portas: [] as string[],
}));
class ServidorFalso extends EventEmitter {
  listen() { queueMicrotask(() => this.emit('listening')); return this; }
  close() {}
  closeAllConnections() {}
}
vi.mock('../../agente/src/servidor.ts', () => ({
  PORTA_DO_AGENTE: 5190, criarServidorDoAgente: () => (feitos.servidores.push('conversa'), new ServidorFalso()),
}));
vi.mock('../../agente/src/portao.ts', () => ({ criarPortaLocal: async () => (feitos.portas.push('local'), { porta: 1, tetoAtingido: () => false, aceitar: () => {} }), ambienteDoSdk: () => ({}) }));
vi.mock('../../agente/src/prova.ts', () => ({ Prova: class {}, criarServidorDaProva: () => (feitos.servidores.push('prova'), new ServidorFalso()) }));
vi.mock('@anthropic-ai/claude-agent-sdk', () => ({ query: () => { throw new Error('o SDK não pode ser usado'); } }));
vi.mock('../../agente/src/captura.ts', () => ({
  lerDemonstracao: () => undefined,
  CapturaDoNavegador: class { constructor(opcoes: unknown) { feitos.capturas.push(opcoes); } },
}));
vi.mock('../../agente/src/ferramentas.ts', () => ({
  definirFerramentasDeConhecimento: () => [], criarFerramentas: (...argumentos: unknown[]) => (feitos.ferramentas.push(argumentos), { name: 'sala' }),
}));
vi.mock('../../agente/src/conversa.ts', () => ({ Conversa: { abrir: async (opcoes: unknown) => (feitos.conversas.push(opcoes), {}) } }));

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
  for (const lista of Object.values(feitos)) lista.length = 0;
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
  expect((feitos.ferramentas[0] as Parameters<typeof criarFerramentas>)[6]).toEqual(APOIO);
  const { instrucoes } = feitos.conversas[0] as OpcoesDaConversa;
  expect(instrucoes).toContain('`/api`, `/imagens`');
  expect(feitos).toMatchObject({ servidores: ['conversa'], portas: ['local'] }); // a prova só existe quando pedida
});

it('no modo de prova, só existe o serviço da prova: nem conversa, nem portão, nem ferramentas', async () => {
  vi.stubEnv('API_AGENTE_MODO', 'prova');
  await iniciar();
  expect(saidas).not.toHaveBeenCalled();
  expect(feitos).toMatchObject({ servidores: ['prova'], portas: [], conversas: [], ferramentas: [] });
});

it('um modo desconhecido impede o serviço de subir', async () => {
  vi.stubEnv('API_AGENTE_MODO', 'outro');
  await iniciar();
  expect(saidas).toHaveBeenCalledWith(1);
  expect(feitos.servidores).toEqual([]);
});
