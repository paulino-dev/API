import type { ServerResponse } from 'node:http';
import type { Evento } from '../../agente/src/protocolo.ts';
import type { AvisosDaTela } from './chat.js';

const INTERVALO_DO_SINAL_MS = 20_000; // mantém a conexão aberta no túnel e diz à tela que ela não morreu
const PRAZO_PARA_TERMINAR_MS = 5000;
const LIMITE_DO_PENDENTE = 1024 * 1024;

export const CABECALHOS_DO_SSE = {
  'Content-Type': 'text/event-stream; charset=utf-8',
  'Cache-Control': 'no-cache, no-transform',
  'X-Accel-Buffering': 'no',
};

/** Entrega a conversa à tela até ela sair, a sala acabar ou a sessão cair. Os guardados levam `id`, de onde o navegador retoma. */
export function transmitir(
  res: ServerResponse,
  assinar: (receber: (evento: Evento) => void, avisos: AvisosDaTela) => () => void,
  { queda, intervaloMs = INTERVALO_DO_SINAL_MS }: { queda?: AbortSignal; intervaloMs?: number } = {},
): void {
  // A reposição sai de uma vez e pode passar do limite sem que a tela esteja atrasada.
  let repondo = true;
  let folga = 0;
  let prazoParaTerminar: NodeJS.Timeout | undefined;
  const enviar = (bloco: string) => {
    if (res.destroyed || res.writableEnded) return;
    // Quem não acompanha é desligado; o navegador reconecta e recebe o que faltou.
    if (!repondo && res.writableLength > folga + LIMITE_DO_PENDENTE) return void res.destroy();
    res.write(`${bloco}\n\n`);
  };
  const terminar = () => {
    res.end();
    // Quem não lê nunca receberia o fim, e a conexão ficaria aberta.
    clearTimeout(prazoParaTerminar);
    prazoParaTerminar = setTimeout(() => res.destroy(), PRAZO_PARA_TERMINAR_MS).unref();
  };
  res.on('drain', () => (folga = 0));

  res.writeHead(200, CABECALHOS_DO_SSE);
  enviar(': conversa'); // o túnel só abre a resposta quando passa algo
  const cancelar = assinar(
    (evento) => enviar(`${'n' in evento ? `id: ${evento.n}\n` : ''}data: ${JSON.stringify(evento)}`),
    {
      conexao: (agente) => enviar(`event: conexao\ndata: ${JSON.stringify({ agente })}`),
      encerrar: terminar,
    },
  );
  queda?.addEventListener('abort', terminar);
  repondo = false;
  folga = res.writableLength;

  const temporizador = setInterval(() => enviar('event: vivo\ndata: {}'), intervaloMs).unref();
  res.on('close', () => {
    clearInterval(temporizador);
    clearTimeout(prazoParaTerminar);
    cancelar();
  });
}
