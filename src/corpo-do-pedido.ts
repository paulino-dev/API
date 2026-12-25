import type { IncomingMessage } from 'node:http';

const LIMITE_DO_CORPO = 64 * 1024;

/** Devolve `undefined` se passar do limite; lê até o fim mesmo assim, para o cliente receber a resposta. */
export async function lerCorpo(req: IncomingMessage): Promise<string | undefined> {
  const partes: Buffer[] = [];
  let tamanho = 0;
  for await (const parte of req as AsyncIterable<Buffer>) {
    tamanho += parte.length;
    if (tamanho <= LIMITE_DO_CORPO) partes.push(parte);
  }
  return tamanho > LIMITE_DO_CORPO ? undefined : Buffer.concat(partes).toString();
}
