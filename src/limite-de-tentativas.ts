const LIMITE_DE_ORIGENS = 10_000;

/** Falhas de login por origem, numa janela que desliza. */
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

  get tamanho(): number {
    return this.falhas.size;
  }

  private recentes(origem: string): number[] {
    const limite = this.agora() - this.janelaMs;
    return (this.falhas.get(origem) ?? []).filter((instante) => instante > limite);
  }
}
