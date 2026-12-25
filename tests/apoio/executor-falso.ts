import type { Executor, Resultado } from '../../src/comando.js';
import { ClienteIncus } from '../../src/salas/incus.js';

export const sucesso: Resultado = { codigo: 0, saida: '', erro: '' };

export const CONSULTA = ['query', '/1.0/instances?recursion=1'];

// Grava as chamadas e devolve as respostas na ordem; a última se repete. O estado de cada instância, que é pedido à parte,
// sai da última listagem.
export function executorFalso(...respostas: Resultado[]) {
  const chamadas: { programa: string; argumentos: string[] }[] = [];
  const limites: (number | undefined)[] = [];
  const estados: string[] = []; // de quem foi pedido
  const executor: Executor = async (programa, argumentos, _ambiente, limiteMs) => {
    const [, nome] = /^\/1\.0\/instances\/(.+)\/state$/.exec(argumentos[1] ?? '') ?? [];
    if (nome) {
      estados.push(nome);
      const lista = JSON.parse(respostas[Math.min(chamadas.length, respostas.length) - 1]!.saida) as { name: string; state: unknown }[];
      return { ...sucesso, saida: JSON.stringify(lista.find(({ name }) => name === nome)!.state) };
    }
    limites.push(limiteMs);
    chamadas.push({ programa, argumentos });
    return respostas[Math.min(chamadas.length, respostas.length) - 1] ?? sucesso;
  };
  return { cliente: new ClienteIncus(executor), chamadas, limites, estados };
}

export function listagem(instancias: unknown[]): Resultado {
  return { codigo: 0, saida: JSON.stringify(instancias), erro: '' };
}
