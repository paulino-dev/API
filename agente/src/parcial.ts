import { setTimeout as esperar } from 'node:timers/promises';

const INTERVALO_MS = 100;

/** Junta os pedaços do trecho que o modelo está escrevendo e envia o acumulado, sem passar de um por intervalo. */
export class TextoParcial {
  private readonly enviar: (texto: string) => void;
  private texto = '';
  private trechoNovo = false;
  private ultimoEnvio = -Infinity;
  private temporizador: NodeJS.Timeout | undefined;

  constructor(enviar: (texto: string) => void) {
    this.enviar = enviar;
  }

  /** O trecho anterior só é esquecido quando o novo tem texto, para o fim dele ainda ser enviado. */
  comecarTrecho(): void {
    this.trechoNovo = true;
  }

  acrescentar(pedaco: string): void {
    if (this.trechoNovo) this.texto = '';
    this.trechoNovo = false;
    this.texto += pedaco;
    const falta = this.falta();
    if (falta <= 0) this.enviarAgora();
    else this.temporizador ??= setTimeout(() => this.enviarAgora(), falta);
  }

  /** Envia o que estiver esperando a vez. */
  async terminar(): Promise<void> {
    if (!this.temporizador) return;
    clearTimeout(this.temporizador);
    await esperar(Math.max(0, this.falta()));
    this.enviarAgora();
  }

  private falta(): number {
    return this.ultimoEnvio + INTERVALO_MS - performance.now();
  }

  private enviarAgora(): void {
    clearTimeout(this.temporizador);
    this.temporizador = undefined;
    this.ultimoEnvio = performance.now();
    this.enviar(this.texto);
  }
}
