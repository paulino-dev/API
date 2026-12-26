import { once } from 'node:events';
import type { AddressInfo, Server, Socket } from 'node:net';
import type { Evento, EventoGuardado } from '../../agente/src/protocolo.ts';
import { criarServidorDoAgente, type ConversaDoServico, type ExtrasDoPedido } from '../../agente/src/servidor.ts';
import type { Endereco } from '../../src/salas/gerente.js';

export const pedido = (n: number, texto = `pedido ${n}`): EventoGuardado => ({
  n, quando: '2026-12-24T12:00:00.000Z', tipo: 'pedido', texto,
});

/** A parte da conversa que o servidor do agente usa, sem o modelo. */
export class ConversaFalsa implements ConversaDoServico {
  eventos: EventoGuardado[] = [];
  passageiros: Evento[] = []; // os atuais, que vão depois dos guardados
  desdes: number[] = [];
  pedidos: string[] = [];
  saldos: number[] = [];
  extras: (ExtrasDoPedido | undefined)[] = [];
  interrupcoes = 0;
  resposta: 'aceito' | 'ocupado' | 'teto' = 'aceito';
  readonly assinantes = new Set<(evento: Evento) => void>();

  pedir(texto: string, saldoUsd: number, extras?: ExtrasDoPedido) {
    this.pedidos.push(texto);
    this.extras.push(extras);
    this.saldos.push(saldoUsd);
    return this.resposta;
  }
  interromper() { this.interrupcoes++; }
  assinar(desde: number, receber: (evento: Evento) => void) {
    this.desdes.push(desde);
    for (const evento of this.eventos) if (evento.n > desde) receber(evento);
    this.passageiros.forEach(receber);
    this.assinantes.add(receber);
    return () => void this.assinantes.delete(receber);
  }

  emitir(...eventos: Evento[]) {
    for (const evento of eventos) {
      if ('n' in evento) this.eventos.push(evento);
      for (const receber of this.assinantes) receber(evento);
    }
  }
}

/** A conta das salas, sem portão: `fecharConta` espera `fechando`. */
export class ContasFalsas {
  tetoUsd = 10;
  gastoUsd = 0;
  fechando: Promise<unknown> = Promise.resolve();
  conta = async (_salaId: string) => ({ tetoUsd: this.tetoUsd, gastoUsd: this.gastoUsd });
  fecharConta = async (salaId: string) => {
    await this.fechando;
    return this.conta(salaId);
  };
}

/** Escuta numa porta livre, ou na indicada, e sabe cair com as conexões abertas. */
export async function escutar(servidor: Server, porta = 0): Promise<{ endereco: Endereco; derrubar(): void; parar(): Promise<void> }> {
  const abertos = new Set<Socket>();
  servidor.on('connection', (socket: Socket) => {
    abertos.add(socket);
    socket.on('close', () => abertos.delete(socket));
  });
  servidor.listen(porta, '127.0.0.1');
  await once(servidor, 'listening');
  const derrubar = () => abertos.forEach((socket) => socket.destroy());
  return {
    endereco: { host: '127.0.0.1', porta: (servidor.address() as AddressInfo).port },
    derrubar,
    async parar() {
      const fechado = once(servidor, 'close');
      servidor.close();
      derrubar();
      await fechado;
    },
  };
}

export const TOKEN = 'token-de-teste';
export const subirServico = (conversa: ConversaDoServico, porta = 0) => escutar(criarServidorDoAgente(conversa, TOKEN), porta);
