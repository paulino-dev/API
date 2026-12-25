type Registrar = (salaId: string, usd: number) => Promise<void>;
interface Pagina { pendenteUsd: number; fila: Promise<unknown>; proxima?: NodeJS.Timeout; esperaMs: number }

const ESPERA_INICIAL_MS = 1000;
const ESPERA_MAXIMA_MS = 30_000;

/**
 * O gasto de cada sala a caminho do banco. O que não pôde ser gravado fica aqui, conta no saldo e é tentado de novo.
 * Gravações e leituras de uma sala vão em fila: um valor nunca é lido no banco e somado de novo como pendente.
 */
export class Livro {
  private readonly paginas = new Map<string, Pagina>();

  constructor(private readonly registrar: Registrar, private readonly esperaInicialMs = ESPERA_INICIAL_MS) {}

  /** Termina com a tentativa de gravar, e nunca rejeita. O valor é negativo quando corrige uma estimativa. */
  async somar(salaId: string, usd: number): Promise<void> {
    if (!Number.isFinite(usd) || usd === 0) return;
    const pagina = this.pagina(salaId);
    pagina.pendenteUsd += usd;
    await this.naFila(pagina, () => this.gravar(salaId, pagina));
  }

  /** O que `consultar` trouxer do banco, com o que falta gravar já no gasto. */
  ler<T extends { gastoUsd: number }>(salaId: string, consultar: () => Promise<T | undefined>): Promise<T | undefined> {
    const pagina = this.pagina(salaId);
    return this.naFila(pagina, async () => {
      const conta = await consultar();
      return conta && { ...conta, gastoUsd: conta.gastoUsd + pagina.pendenteUsd };
    });
  }

  /** Mais uma tentativa de gravar tudo o que falta, sem esperar a próxima. */
  async esvaziar(): Promise<void> {
    await Promise.all([...this.paginas].map(([salaId, pagina]) => this.naFila(pagina, () => this.gravar(salaId, pagina))));
  }

  private async gravar(salaId: string, pagina: Pagina): Promise<void> {
    const usd = pagina.pendenteUsd;
    if (usd === 0) return; // foi com a gravação anterior
    clearTimeout(pagina.proxima);
    pagina.pendenteUsd = 0;
    try {
      await this.registrar(salaId, usd);
      pagina.esperaMs = this.esperaInicialMs;
    } catch (erro) {
      pagina.pendenteUsd += usd;
      const motivo = erro instanceof Error ? erro.message : String(erro);
      console.error('O gasto da sala %s ainda não foi gravado (US$ %s): %s', salaId, pagina.pendenteUsd.toFixed(6), motivo);
      pagina.proxima = setTimeout(() => void this.naFila(pagina, () => this.gravar(salaId, pagina)), pagina.esperaMs).unref();
      pagina.esperaMs = Math.min(pagina.esperaMs * 2, ESPERA_MAXIMA_MS);
    }
  }

  private pagina(salaId: string): Pagina {
    let pagina = this.paginas.get(salaId);
    if (!pagina) this.paginas.set(salaId, (pagina = { pendenteUsd: 0, fila: Promise.resolve(), esperaMs: this.esperaInicialMs }));
    return pagina;
  }

  private naFila<T>(pagina: Pagina, tarefa: () => Promise<T>): Promise<T> {
    const vez = pagina.fila.then(tarefa);
    pagina.fila = vez.catch(() => {});
    return vez;
  }
}
