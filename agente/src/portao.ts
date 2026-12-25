import { once } from 'node:events';
import { createServer, request, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo, Socket } from 'node:net';
import { buffer } from 'node:stream/consumers';
import { pipeline } from 'node:stream/promises';

export interface PortaLocal {
  porta: number;
  /** Uma conexão que a plataforma abriu até aqui. Serve para uma chamada. */
  aceitar(socket: Socket): void;
  /** A última chamada foi recusada porque a sala chegou ao teto. */
  tetoAtingido(): boolean;
  fechar(): void;
}

const PRAZO_DA_CONEXAO_MS = 30_000;
const PROVA_DE_VIDA_MS = 10_000;

/**
 * Para o SDK, é a API da Anthropic. A VM não alcança a plataforma, que é quem abre as conexões e quem tem a chave: aqui
 * só se leva o pedido até ela. Uma chamada nunca é repetida, porque pode já ter sido cobrada; quem insiste é o SDK.
 */
export async function criarPortaLocal({ prazoDaConexaoMs = PRAZO_DA_CONEXAO_MS } = {}): Promise<PortaLocal> {
  const livres = new Set<Socket>();
  const espera: ((socket: Socket) => void)[] = [];
  let teto = false;

  function aceitar(socket: Socket): void {
    socket.on('error', () => {});
    socket.setKeepAlive(true, PROVA_DE_VIDA_MS);
    const proximo = espera.shift();
    if (proximo) return proximo(socket);
    livres.add(socket);
    // Parada, ela só tem a dizer que acabou.
    socket.on('end', () => livres.has(socket) && socket.destroy());
    socket.once('close', () => livres.delete(socket));
    socket.resume();
  }

  function pegar(res: ServerResponse): Socket | Promise<Socket | undefined> {
    for (const socket of livres) {
      livres.delete(socket);
      if (!socket.destroyed) return socket;
    }
    return new Promise((resolver) => {
      const desistir = () => {
        const posicao = espera.indexOf(receber);
        if (posicao >= 0) espera.splice(posicao, 1);
        terminar(undefined);
      };
      const prazo = setTimeout(desistir, prazoDaConexaoMs);
      const terminar = (socket: Socket | undefined) => {
        clearTimeout(prazo);
        res.off('close', desistir);
        resolver(socket);
      };
      const receber = (socket: Socket) => terminar(socket);
      res.once('close', desistir);
      espera.push(receber);
    });
  }

  async function atender(req: IncomingMessage, res: ServerResponse): Promise<void> {
    teto = false;
    // Inteiro, antes de ocupar a conexão: a plataforma só aceita o corpo com o tamanho anunciado.
    const corpo = await buffer(req).catch(() => undefined);
    if (!corpo) return;
    const { 'transfer-encoding': _, ...cabecalhos } = req.headers;
    const socket = await pegar(res);
    if (!socket) return recusar(res, 503, 'A plataforma não está conectada a esta sala.');
    if (res.destroyed) return void aceitar(socket);
    const pedido = request({
      createConnection: () => socket, method: req.method, path: req.url,
      headers: { ...cabecalhos, 'content-length': corpo.length, connection: 'close' },
    });
    pedido.on('error', () => {});
    // Quem desistiu não quer mais a resposta: a plataforma percebe a queda e cancela a chamada.
    res.once('close', () => !res.writableFinished && pedido.destroy());
    pedido.end(corpo);
    let resposta: IncomingMessage;
    try {
      [resposta] = (await once(pedido, 'response')) as [IncomingMessage];
    } catch {
      return recusar(res, 502, 'A conexão com a plataforma caiu.');
    }
    teto = resposta.statusCode === 402 && resposta.headers['x-portao'] === 'teto';
    res.writeHead(resposta.statusCode!, resposta.headers);
    res.flushHeaders();
    await pipeline(resposta, res).catch(() => res.destroy()); // com a resposta pela metade, só a queda diz a verdade
  }

  const servidor = createServer((req, res) => void atender(req, res));
  servidor.listen(0, '127.0.0.1');
  await once(servidor, 'listening');
  return {
    porta: (servidor.address() as AddressInfo).port,
    aceitar,
    tetoAtingido: () => teto,
    fechar() {
      servidor.close();
      servidor.closeAllConnections();
      for (const socket of livres) socket.destroy();
    },
  };
}

/** A credencial não vale nada fora daqui: a plataforma a troca pela chave da sala. */
export function ambienteDoSdk(herdado: Record<string, string>, porta: number): Record<string, string> {
  return {
    ...herdado,
    ANTHROPIC_BASE_URL: `http://127.0.0.1:${porta}`,
    ANTHROPIC_AUTH_TOKEN: 'sala',
    CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
  };
}

/** No formato de erro da Anthropic: num 5xx, o SDK tenta de novo. */
function recusar(res: ServerResponse, status: number, message: string): void {
  if (res.destroyed) return;
  res.writeHead(status, { 'content-type': 'application/json', connection: 'close' });
  res.end(JSON.stringify({ type: 'error', error: { type: 'api_error', message } }));
}
