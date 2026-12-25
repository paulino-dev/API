import { parentPort } from 'node:worker_threads';
import { prepararCorpo } from './corpo.ts';

parentPort!.on('message', ({ recebido, modeloDaSala }: { recebido: Uint8Array; modeloDaSala: string }) => {
  const resultado = prepararCorpo(recebido, modeloDaSala);
  parentPort!.postMessage(resultado, 'corpo' in resultado ? [resultado.corpo.buffer as ArrayBuffer] : []);
});
