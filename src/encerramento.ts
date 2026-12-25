import type { Server } from 'node:http';
import type { Banco } from './banco/banco.js';
import { comLimite } from './com-limite.js';
import type { ConexoesDasSalas } from './portao/conexoes.js';
import type { Portao } from './portao/portao.js';

export interface OQueEncerrar {
  pararPrazos: () => void;
  servidor: Server;
  conexoes: Pick<ConexoesDasSalas, 'pararTodas'>;
  portao: Pick<Portao, 'encerrar'>;
  banco: Pick<Banco, 'fechar'>;
  prazoMs?: number; // para as contas; o banco tem o mesmo para fechar
}

const PRAZO_MS = 4000;

/** Num pedido para parar, o gasto das chamadas em andamento é gravado antes de sair. As salas continuam no ar. */
export function encerrarComSinal(d: OQueEncerrar): void {
  let encerrando = false;
  for (const sinal of ['SIGTERM', 'SIGINT'] as const) {
    process.on(sinal, () => {
      if (encerrando) return; // com Ctrl+C, o terminal e o npm mandam cada um o seu
      encerrando = true;
      void encerrar(d).then(() => process.exit());
    });
  }
}

async function encerrar({ pararPrazos, servidor, conexoes, portao, banco, prazoMs = PRAZO_MS }: OQueEncerrar): Promise<void> {
  pararPrazos();
  servidor.close();
  servidor.closeAllConnections();
  try {
    const contas = portao.encerrar(prazoMs); // antes: ele precisa saber que foi a plataforma que parou
    conexoes.pararTodas();
    await contas;
    await comLimite(prazoMs, () => banco.fechar(), () => { throw new Error('o banco não fechou a tempo'); });
  } catch (erro) {
    console.error('A plataforma não parou como devia: %s', erro instanceof Error ? erro.message : String(erro));
    process.exitCode = 1;
  }
}
