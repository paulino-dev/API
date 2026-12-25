import type { IncomingMessage } from 'node:http';
import { isIPv6 } from 'node:net';

const LIMITE_DE_ORIGENS = 10_000;

/** Falhas de login por origem, ou pelo que mais identificar quem tenta, numa janela que desliza. */
export class LimiteDeTentativas {
  // Os instantes das falhas ainda na janela. A ordem do mapa é a da última falha de cada origem.
  private readonly falhas = new Map<string, number[]>();

  constructor(
    private readonly maximo = 10,
    private readonly janelaMs = 300_000,
    private readonly agora: () => number = () => performance.now(),
  ) {}

  bloqueado(origem: string): boolean {
    return this.recentes(origem).length >= this.maximo;
  }

  /** Quanto falta para a origem poder tentar de novo; 0 se já pode. */
  segundosDeEspera(origem: string): number {
    const recentes = this.recentes(origem);
    if (recentes.length < this.maximo) return 0;
    return Math.ceil((recentes.at(-this.maximo)! + this.janelaMs - this.agora()) / 1000);
  }

  falhou(origem: string): void {
    const recentes = [...this.recentes(origem), this.agora()].slice(-this.maximo);
    this.falhas.delete(origem);
    this.falhas.set(origem, recentes);
    // As mais antigas vêm primeiro: saem as vencidas e, se ainda forem muitas, as que passarem do limite.
    for (const antiga of this.falhas.keys()) {
      if (this.recentes(antiga).length > 0 && this.falhas.size <= LIMITE_DE_ORIGENS) break;
      this.falhas.delete(antiga);
    }
  }

  acertou(origem: string): void {
    this.falhas.delete(origem);
  }

  /** Tira a falha mais recente: a tentativa foi contada antes de se saber o resultado. */
  desfazer(origem: string): void {
    const restantes = this.recentes(origem).slice(0, -1);
    if (restantes.length > 0) this.falhas.set(origem, restantes);
    else this.falhas.delete(origem);
  }

  get tamanho(): number {
    return this.falhas.size;
  }

  private recentes(origem: string): number[] {
    const limite = this.agora() - this.janelaMs;
    return (this.falhas.get(origem) ?? []).filter((instante) => instante > limite);
  }
}

/**
 * O último endereço de X-Forwarded-For é o que o túnel acrescentou; os anteriores, quem pede escolhe. Só dá para
 * confiar nele porque a plataforma escuta em 127.0.0.1: de fora, ninguém chega aqui sem passar pelo túnel.
 */
export function origemDe({ headers, socket }: IncomingMessage): string {
  return redeDe(String(headers['x-forwarded-for'] ?? '').split(',').at(-1)!.trim() || (socket.remoteAddress ?? ''));
}

/** Um IPv6 conta pelo prefixo /64: é o que cada casa ou aparelho recebe, com endereços de sobra para trocar. */
export function redeDe(ip: string): string {
  const semZona = ip.replace(/%.*$/, '');
  if (!isIPv6(semZona)) return ip;
  // A URL deixa uma escrita só: minúsculas, sem zeros à esquerda e com o IPv4 embutido em hexadecimal.
  const [antes, depois] = new URL(`http://[${semZona}]`).hostname.slice(1, -1).split('::').map((parte) => parte.split(':').filter(Boolean));
  const grupos = depois ? [...antes!, ...Array<string>(8 - antes!.length - depois.length).fill('0'), ...depois] : antes!;
  if (grupos.slice(0, 6).join(':') === '0:0:0:0:0:ffff') {
    return grupos.slice(6).flatMap((grupo) => [parseInt(grupo, 16) >> 8, parseInt(grupo, 16) & 255]).join('.');
  }
  return `${grupos.slice(0, 4).join(':')}::/64`;
}
