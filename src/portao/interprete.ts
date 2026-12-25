import { once } from 'node:events';
import { Worker } from 'node:worker_threads';
import type { CorpoPronto, Recusa } from './corpo.ts';

const MEMORIA_MB = 512; // o maior corpo ocupa perto de 200
const PRAZO_MS = 10_000;

/** Confere os corpos noutra linha de execução: um de 32 MB travaria todas as salas por centenas de milissegundos. */
export class Interprete {
  private trabalhador?: Worker;
  private fila: Promise<unknown> = Promise.resolve();
  private readonly fechado = new AbortController();

  /** `recebido` precisa ser dono da própria memória, que é entregue e deixa de valer aqui. Um corpo por vez. */
  preparar(recebido: Uint8Array<ArrayBuffer>, modeloDaSala: string): Promise<CorpoPronto | Recusa> {
    const vez = this.fila.then(() => this.enviar(recebido, modeloDaSala));
    this.fila = vez.catch(() => {});
    return vez;
  }

  /** O que estiver sendo conferido é rejeitado, e nada mais é aceito. */
  fechar(): void {
    this.fechado.abort(new Error('a plataforma está parando'));
    this.descartarTrabalhador();
  }

  private descartarTrabalhador(): void {
    void this.trabalhador?.terminate();
    this.trabalhador = undefined;
  }

  private async enviar(recebido: Uint8Array<ArrayBuffer>, modeloDaSala: string): Promise<CorpoPronto | Recusa> {
    this.fechado.signal.throwIfAborted();
    const trabalhador = (this.trabalhador ??= this.criar());
    trabalhador.ref();
    try {
      trabalhador.postMessage({ recebido, modeloDaSala }, [recebido.buffer]);
      const [resultado] = await once(trabalhador, 'message', {
        signal: AbortSignal.any([this.fechado.signal, AbortSignal.timeout(PRAZO_MS)]),
      });
      return resultado as CorpoPronto | Recusa;
    } catch (erro) {
      this.fechado.signal.throwIfAborted();
      // Sem memória ou sem tempo: o próximo corpo começa com um trabalhador novo.
      console.error('Um pedido não pôde ser conferido: %s', (erro as Error).message);
      this.descartarTrabalhador();
      return { status: 413, tipo: 'request_too_large', motivo: 'O pedido é complexo demais.' };
    } finally {
      trabalhador.unref();
    }
  }

  private criar(): Worker {
    const trabalhador = new Worker(new URL('./interprete-worker.ts', import.meta.url), {
      resourceLimits: { maxOldGenerationSizeMb: MEMORIA_MB }, env: {}, // sem as senhas da plataforma
    });
    return trabalhador.on('error', () => {}).on('exit', () => {
      if (this.trabalhador === trabalhador) this.trabalhador = undefined;
    });
  }
}
