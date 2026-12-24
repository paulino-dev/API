import type { ServerResponse } from 'node:http';

export function responderJson(res: ServerResponse, status: number, dados: unknown, cabecalhos: Record<string, string> = {}): void {
  const corpo = JSON.stringify(dados);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(corpo),
    'Cache-Control': 'no-store',
    ...cabecalhos,
  });
  res.end(corpo);
}
