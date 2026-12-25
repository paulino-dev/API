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

/** `esperaS`: a origem ou o e-mail já falhou demais, e nada foi conferido. Sem ele, `resultado` só falta se a senha estiver errada. */
export type Tentativa<T> = { esperaS: number } | { esperaS?: undefined; resultado: T | undefined };

/** Confere uma senha, contando as falhas pela origem e pelo e-mail. `conferir` devolve `undefined` se ela estiver errada. */
export async function conferirComLimite<T>(
  limite: LimiteDeTentativas, req: IncomingMessage, email: string, conferir: () => Promise<T | undefined>,
): Promise<Tentativa<T>> {
  const porOrigem = `origem ${origemDe(req)}`;
  const porEmail = `e-mail ${email}`;
  const esperaS = Math.max(limite.segundosDeEspera(porOrigem), limite.segundosDeEspera(porEmail));
  if (esperaS > 0) return { esperaS };
  // Conta antes de conferir, o que demora: senão, muitas tentativas simultâneas passariam juntas pelo limite.
  limite.falhou(porOrigem);
  limite.falhou(porEmail);
  let resultado: T | undefined;
  try {
    resultado = await conferir();
  } catch (erro) {
    limite.desfazer(porOrigem);
    limite.desfazer(porEmail);
    throw erro;
  }
  if (resultado !== undefined) {
    // As outras falhas da origem continuam: quem tem uma conta não pode zerá-las para testar as dos outros.
    limite.desfazer(porOrigem);
    limite.acertou(porEmail);
  }
  return { resultado };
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
