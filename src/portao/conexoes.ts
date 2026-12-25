import { request } from 'node:http';
import type { Socket } from 'node:net';
import { setTimeout as esperar } from 'node:timers/promises';
import type { Endereco } from '../salas/gerente.js';

export interface OpcoesDasConexoes {
  endereco: Endereco; // o do serviço do agente
  token: string;
  receber: (socket: Socket) => void;
  quantas?: number;
  esperaInicialMs?: number;
  esperaMaximaMs?: number;
}

const QUANTAS = 4; // é também o máximo de chamadas ao mesmo tempo: as outras esperam na sala
const ESPERA_INICIAL_MS = 1000;
const ESPERA_MAXIMA_MS = 10_000;
const PAUSA_MINIMA_MS = 100; // uma sala com defeito não pode ocupar a plataforma com conexões sem fim
const PRAZO_PARA_ABRIR_MS = 10_000;
const PROVA_DE_VIDA_MS = 10_000;

/** A sala não alcança a plataforma: é daqui que saem as conexões por onde ela faz as chamadas. Devolve como parar. */
export function manterConexoes(opcoes: OpcoesDasConexoes): () => void {
  const parada = new AbortController();
  let avisou = false;
  const aoRecusar = (status: number | undefined) => {
    if (!avisou) console.error('O serviço do agente em %s recusou a conexão do portão (%d).', opcoes.endereco.host, status);
    avisou = true;
  };
  for (let i = 0; i < (opcoes.quantas ?? QUANTAS); i++) void manterUma(opcoes, parada.signal, aoRecusar);
  return () => parada.abort();
}

async function manterUma(opcoes: OpcoesDasConexoes, parada: AbortSignal, aoRecusar: (status?: number) => void): Promise<void> {
  const inicial = opcoes.esperaInicialMs ?? ESPERA_INICIAL_MS;
  let espera = inicial;
  while (!parada.aborted) {
    const inicio = performance.now();
    const fim = await abrirUma(opcoes, parada, aoRecusar);
    if (fim !== 'falhou') espera = inicial;
    const pausa = fim === 'usada' ? inicio + PAUSA_MINIMA_MS - performance.now() : espera;
    if (pausa > 0) await esperar(pausa, undefined, { signal: parada }).catch(() => {});
    if (fim !== 'usada') espera = Math.min(espera * 2, opcoes.esperaMaximaMs ?? ESPERA_MAXIMA_MS);
  }
}

/** Termina quando a conexão acaba, por qualquer motivo. Nunca rejeita. */
function abrirUma(
  { endereco: { host, porta }, token, receber }: OpcoesDasConexoes, parada: AbortSignal, aoRecusar: (status?: number) => void,
): Promise<'usada' | 'parada' | 'falhou'> {
  return new Promise((resolver) => {
    let conexao: Socket | undefined;
    const pedido = request({
      host, port: porta, path: '/portao', agent: false,
      headers: { connection: 'Upgrade', upgrade: 'portao', authorization: `Bearer ${token}` },
    });
    const derrubar = () => {
      pedido.destroy();
      conexao?.destroy();
    };
    const terminar = (fim: 'usada' | 'parada' | 'falhou') => {
      clearTimeout(prazo);
      parada.removeEventListener('abort', derrubar);
      resolver(fim);
    };
    const prazo = setTimeout(derrubar, PRAZO_PARA_ABRIR_MS);
    parada.addEventListener('abort', derrubar);
    pedido.on('error', () => {});
    pedido.on('close', () => conexao ?? terminar('falhou'));
    pedido.on('response', (resposta) => {
      aoRecusar(resposta.statusCode);
      pedido.destroy();
    });
    pedido.on('upgrade', (_resposta, socket: Socket, cabeca: Buffer) => {
      clearTimeout(prazo);
      conexao = socket;
      const lidos = socket.bytesRead - cabeca.length;
      if (cabeca.length > 0) socket.unshift(cabeca);
      socket.on('error', () => {});
      socket.once('close', () => terminar(socket.bytesRead > lidos ? 'usada' : 'parada'));
      socket.setKeepAlive(true, PROVA_DE_VIDA_MS); // a VM que some sem avisar não fecha a conexão
      receber(socket);
    });
    pedido.end();
  });
}

/** As de cada sala: começam quando se sabe onde ela está, e param quando ela acaba. Podem voltar depois. */
export class ConexoesDasSalas {
  private readonly mantidas = new Map<string, { endereco: Endereco; parar: () => void }>();

  constructor(private readonly abrir: (salaId: string, endereco: Endereco) => () => void) {}

  manter(salaId: string, endereco: Endereco): void {
    const atual = this.mantidas.get(salaId);
    if (atual && mesmoEndereco(atual.endereco, endereco)) return;
    this.parar(salaId);
    this.ocupar(salaId, endereco);
    this.mantidas.set(salaId, { endereco, parar: this.abrir(salaId, endereco) });
  }

  /** O endereço agora é da VM desta sala: o de uma sala apagada por fora pode ser entregue a outra. */
  ocupar(salaId: string, endereco: Endereco): void {
    for (const [id, mantida] of this.mantidas) if (id !== salaId && mesmoEndereco(mantida.endereco, endereco)) this.parar(id);
  }

  pararTodas(): void {
    for (const salaId of [...this.mantidas.keys()]) this.parar(salaId);
  }

  parar(salaId: string): void {
    this.mantidas.get(salaId)?.parar();
    this.mantidas.delete(salaId);
  }
}

const mesmoEndereco = (um: Endereco, outro: Endereco) => um.host === outro.host && um.porta === outro.porta;
