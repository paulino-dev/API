import { setTimeout as esperar } from 'node:timers/promises';
import type { ClienteIncus } from '../salas/incus.js';

export interface OpcoesDaRemocao { valor?: string; prazoMs?: number; intervaloMs?: number }

const PRAZO_MS = 5 * 60_000;
const INTERVALO_MS = 3000;

/**
 * Só a que tem a `marca` da plataforma e, se vier, com este `valor`; a que não existe conta como removida. Insiste, porque o Incus recusa a remoção
 * enquanto outra operação mexe na instância, e a que ainda está sendo criada não mostra a marca.
 */
export async function removerInsistindo(
  incus: ClienteIncus, nome: string, marca: string, { valor, prazoMs = PRAZO_MS, intervaloMs = INTERVALO_MS }: OpcoesDaRemocao = {},
): Promise<void> {
  const prazo = performance.now() + prazoMs;
  for (;;) {
    try {
      const instancia = (await incus.listar()).find((item) => item.nome === nome);
      if (!instancia) return;
      const marcada = instancia.config?.[marca];
      if (instancia.config && (!marcada || (valor !== undefined && marcada !== valor))) return;
      if (!instancia.config) throw new Error(`O Incus ainda está criando ou removendo a VM ${nome}.`);
      return await incus.remover(nome, Math.max(1, prazo - performance.now()));
    } catch (erro) {
      if (performance.now() >= prazo) throw erro;
    }
    await esperar(intervaloMs);
  }
}
