/** O que uma sessão mantém aberto com uma sala: um WebSocket, a conversa ou uma resposta da aplicação que não termina. */
export interface Conexao {
  readonly queda: AbortSignal; // a sala acabou, foi pausada (o motivo é `PAUSADA`) ou deixou de ser a da sessão
  usar(salaId: string): void;
  fechar(): void;
}

export const PAUSADA = 'pausada';

interface Aberta { token: string; salaId?: string; trocouPara?: string; queda: AbortController }

export class Conexoes {
  private readonly abertas = new Set<Aberta>();
  private readonly encerradas = new Set<string>(); // os ids não se repetem

  /** Peça antes de ler a sessão: a troca que acontecesse entre a leitura e o registro não derrubaria ninguém. */
  abrir(token: string): Conexao {
    const aberta: Aberta = { token, queda: new AbortController() };
    this.abertas.add(aberta);
    return {
      queda: aberta.queda.signal,
      usar: (salaId) => {
        aberta.salaId = salaId;
        const jaTrocou = aberta.trocouPara !== undefined && aberta.trocouPara !== salaId;
        if (jaTrocou || this.encerradas.has(salaId)) aberta.queda.abort();
      },
      fechar: () => void this.abertas.delete(aberta),
    };
  }

  get quantas(): number {
    return this.abertas.size;
  }

  /** A sessão entrou em outra sala. */
  trocou(token: string, salaId: string): void {
    for (const aberta of this.abertas) {
      if (aberta.token !== token) continue;
      aberta.trocouPara = salaId;
      if (aberta.salaId !== undefined && aberta.salaId !== salaId) aberta.queda.abort();
    }
  }

  /** Só as que estão abertas: ao ser retomada, a sala volta a tê-las. */
  pausou(salaId: string): void {
    for (const aberta of this.abertas) if (aberta.salaId === salaId) aberta.queda.abort(PAUSADA);
  }

  encerrou(salaId: string): void {
    this.encerradas.add(salaId);
    for (const aberta of this.abertas) if (aberta.salaId === salaId) aberta.queda.abort();
  }
}
