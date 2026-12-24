import { get } from 'node:http';
import type { Endereco } from './salas/gerente.js';

const PRAZO_MS = 10_000;

/**
 * Status HTTP da aplicação, sem seguir redirecionamento, ou `undefined` se ela não respondeu.
 * Nunca rejeita. O prazo é do total, incluindo a conexão e o corpo, que é descartado.
 */
export function verificarProntidao(
  { host, porta }: Endereco,
  caminho: string,
  prazoMs = PRAZO_MS,
): Promise<number | undefined> {
  return new Promise((resolver) => {
    try {
      const pedido = get({ host, port: porta, path: caminho, agent: false, signal: AbortSignal.timeout(prazoMs) });
      pedido.on('response', (resposta) => {
        resolver(resposta.statusCode);
        resposta.on('error', () => {}); // queda ou fim do prazo durante o corpo
        resposta.resume();
      });
      // Toda falha termina em 'close'; sem ouvinte, 'error' derrubaria o processo.
      pedido.on('error', () => {});
      pedido.on('close', () => resolver(undefined));
    } catch {
      resolver(undefined); // caminho que o cliente HTTP recusa
    }
  });
}
