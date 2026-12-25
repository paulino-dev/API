import type { Socket } from 'node:net';
import type { Salas } from '../salas/salas.js';
import { ConexoesDasSalas, manterConexoes } from './conexoes.js';

export interface DependenciasDaLigacao {
  salas: Pick<Salas, 'aoEncerrar' | 'aoPausar'>;
  token: (salaId: string) => string;
  receber: (socket: Socket, salaId: string) => void;
}

/**
 * As conexões do portão seguem as salas: cada uma tem as suas enquanto existe e não está pausada, e só no endereço que é
 * dela. As da retomada voltam com a conversa.
 */
export function ligarPortao({ salas, token, receber }: DependenciasDaLigacao): ConexoesDasSalas {
  const conexoes = new ConexoesDasSalas((salaId, endereco) => manterConexoes({
    endereco, token: token(salaId), receber: (socket) => receber(socket, salaId),
  }));
  salas.aoEncerrar((id) => conexoes.parar(id));
  salas.aoPausar((id) => conexoes.parar(id));
  return conexoes;
}
