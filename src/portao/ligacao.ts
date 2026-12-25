import type { Socket } from 'node:net';
import type { Salas } from '../salas/salas.js';
import { ConexoesDasSalas, manterConexoes } from './conexoes.js';

export interface DependenciasDaLigacao {
  salas: Pick<Salas, 'aoEncerrar'>;
  token: (salaId: string) => string;
  receber: (socket: Socket, salaId: string) => void;
}

/** As conexões do portão seguem as salas: cada uma tem as suas enquanto existe, e só no endereço que é dela. */
export function ligarPortao({ salas, token, receber }: DependenciasDaLigacao): ConexoesDasSalas {
  const conexoes = new ConexoesDasSalas((salaId, endereco) => manterConexoes({
    endereco, token: token(salaId), receber: (socket) => receber(socket, salaId),
  }));
  salas.aoEncerrar((id) => conexoes.parar(id));
  return conexoes;
}
