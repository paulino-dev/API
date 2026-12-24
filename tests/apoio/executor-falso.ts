import type { Executor, Resultado } from '../../src/comando.js';
import { ClienteIncus } from '../../src/salas/incus.js';

export const sucesso: Resultado = { codigo: 0, saida: '', erro: '' };

// Grava as chamadas e devolve as respostas na ordem; a última se repete.
export function executorFalso(...respostas: Resultado[]) {
  const chamadas: { programa: string; argumentos: string[] }[] = [];
  const limites: (number | undefined)[] = [];
  const executor: Executor = async (programa, argumentos, _ambiente, limiteMs) => {
    limites.push(limiteMs);
    chamadas.push({ programa, argumentos });
    return respostas[Math.min(chamadas.length, respostas.length) - 1] ?? sucesso;
  };
  return { cliente: new ClienteIncus(executor), chamadas, limites };
}

export function listagem(instancias: unknown[]): Resultado {
  return { codigo: 0, saida: JSON.stringify(instancias), erro: '' };
}
