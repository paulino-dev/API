import type { Server } from 'node:http';
import type { Banco } from './banco/banco.js';
import { comLimite } from './com-limite.js';
import type { ConexoesDasSalas } from './portao/conexoes.js';
import type { FilaDeIssues } from './pontos/fila.js';
import type { Portao } from './portao/portao.js';
import type { Preparos } from './preparo/preparos.js';
import type { Espelho } from './salas/espelho.js';
import { ocultarSegredos } from './seguranca/ocultar.js';

export interface OQueEncerrar {
  pararPrazos: () => void;
  servidor: Server;
  conexoes: Pick<ConexoesDasSalas, 'pararTodas'>;
  portao: Pick<Portao, 'encerrar'>;
  espelho: Pick<Espelho, 'parar'>;
  fila: Pick<FilaDeIssues, 'parar'>;
  preparos: Pick<Preparos, 'parar'>;
  banco: Pick<Banco, 'fechar'>;
  prazoMs?: number; // para as contas e os envios; o banco tem o mesmo para fechar
}

const PRAZO_MS = 4000;
const FOLGA_MS = 1000;

/**
 * Num pedido para parar, o gasto das chamadas em andamento é gravado antes de sair. As salas continuam no ar. Uma falha que
 * ninguém tratou encerra do mesmo jeito, com código 1: depois dela, não se sabe em que estado a plataforma ficou.
 */
export function encerrarComSinal(d: OQueEncerrar): void {
  let encerrando = false;
  const sair = () => {
    if (encerrando) return; // com Ctrl+C, o terminal e o npm mandam cada um o seu
    encerrando = true;
    setTimeout(() => process.exit(1), 2 * (d.prazoMs ?? PRAZO_MS) + FOLGA_MS); // o que não respeitar os prazos não segura a saída
    encerrar(d).catch(naoParouComoDevia).finally(() => process.exit());
  };
  for (const sinal of ['SIGTERM', 'SIGINT'] as const) process.on(sinal, sair);
  for (const falha of ['unhandledRejection', 'uncaughtException'] as const) {
    process.on(falha, (erro: unknown) => {
      process.exitCode = 1;
      console.error('A plataforma vai parar por uma falha inesperada: %s', descrever(erro));
      sair();
    });
  }
}

/** A mensagem e onde foi. Outras propriedades do erro, como os parâmetros de uma consulta, ficam de fora. */
function descrever(erro: unknown): string {
  return ocultarSegredos(erro instanceof Error ? erro.stack ?? `${erro.name}: ${erro.message}` : String(erro));
}

function naoParouComoDevia(erro: unknown): void {
  console.error('A plataforma não parou como devia: %s', erro instanceof Error ? erro.message : String(erro));
  process.exitCode = 1;
}

async function encerrar({ pararPrazos, servidor, conexoes, portao, espelho, fila, preparos, banco, prazoMs = PRAZO_MS }: OQueEncerrar): Promise<void> {
  pararPrazos();
  servidor.close();
  servidor.closeAllConnections();
  try {
    const contas = portao.encerrar(prazoMs); // antes: ele precisa saber que foi a plataforma que parou
    conexoes.pararTodas();
    // O envio ou a issue que não terminar a tempo é retomado na próxima subida, e o preparo é dado como interrompido nela.
    await Promise.all([contas, ...[espelho, fila, preparos].map((parte) => comLimite<void>(prazoMs, () => parte.parar(), () => {}))]);
    await comLimite(prazoMs, () => banco.fechar(), () => { throw new Error('o banco não fechou a tempo'); });
  } catch (erro) {
    naoParouComoDevia(erro);
  }
}
