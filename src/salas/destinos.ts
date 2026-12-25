import type { Endereco, SalaPronta } from './gerente.js';

type Consultar = (salaId: string) => Promise<SalaPronta | undefined>;
interface Registro { pronta?: SalaPronta; consulta?: Promise<SalaPronta | undefined>; venceEm: number }

const VALIDADE_MS = 1000;

/**
 * Onde a aplicação de cada sala responde. Compartilha a consulta em andamento e guarda o resultado por `validadeMs`.
 * Vencido o prazo, o que se sabia continua valendo enquanto é conferido em segundo plano, e só o resultado de uma
 * consulta concluída o troca: com o Incus lento ou fora do ar, a aplicação da sala segue acessível.
 */
export class Destinos {
  private readonly registros = new Map<string, Registro>();
  private readonly ocupados = new Map<string, string>(); // host → a sala cuja VM o recebeu por último
  private readonly encerradas = new Set<string>(); // os ids não se repetem
  private readonly suspensas = new Set<string>();

  constructor(private readonly consultar: Consultar, private readonly validadeMs = VALIDADE_MS) {}

  async obter(salaId: string): Promise<SalaPronta | undefined> {
    if (this.fora(salaId)) return undefined;
    const registro = this.registros.get(salaId) ?? { venceEm: 0 };
    this.registros.set(salaId, registro);
    if (!registro.consulta && performance.now() >= registro.venceEm) {
      registro.consulta = this.atualizar(salaId, registro);
      registro.consulta.catch(() => {}); // em segundo plano, ninguém espera por ela
    }
    return this.seForDela(salaId, registro.pronta ?? (await registro.consulta));
  }

  /** Consulta de novo. Enquanto isso, e se a consulta falhar, o que já se sabia continua valendo. */
  async renovar(salaId: string): Promise<SalaPronta | undefined> {
    if (this.fora(salaId)) return undefined;
    const registro: Registro = { pronta: this.registros.get(salaId)?.pronta, venceEm: 0 };
    this.registros.set(salaId, registro);
    registro.consulta = this.atualizar(salaId, registro);
    return this.seForDela(salaId, await registro.consulta);
  }

  /** O endereço passou a ser da VM desta sala: o de uma sala apagada por fora pode ser entregue a outra. */
  ocupar(salaId: string, { host }: Endereco): void {
    this.ocupados.set(host, salaId);
  }

  /** A sala vai ser pausada: até ser reativada, ninguém é levado a ela, nem por uma consulta de antes. */
  suspender(salaId: string): void {
    this.suspensas.add(salaId);
    this.registros.delete(salaId);
  }

  reativar(pronta: SalaPronta): void {
    this.suspensas.delete(pronta.sala.id);
    this.registros.set(pronta.sala.id, { pronta, venceEm: performance.now() + this.validadeMs });
  }

  suspensa(salaId: string): boolean {
    return this.suspensas.has(salaId);
  }

  /** A sala acabou. */
  esquecer(salaId: string): void {
    this.encerradas.add(salaId);
    this.suspensas.delete(salaId);
    this.registros.delete(salaId);
    for (const [host, id] of this.ocupados) if (id === salaId) this.ocupados.delete(host);
  }

  private fora(salaId: string): boolean {
    return this.encerradas.has(salaId) || this.suspensas.has(salaId);
  }

  /** Conferido na hora de entregar: durante a consulta, a sala pode ter acabado, ou o endereço, mudado de dono. */
  private seForDela(salaId: string, pronta: SalaPronta | undefined): SalaPronta | undefined {
    if (!pronta || this.fora(salaId)) return undefined;
    return (this.ocupados.get(pronta.endereco.host) ?? salaId) === salaId ? pronta : undefined;
  }

  private async atualizar(salaId: string, registro: Registro): Promise<SalaPronta | undefined> {
    try {
      registro.pronta = await this.consultar(salaId);
      registro.venceEm = performance.now() + this.validadeMs;
      return registro.pronta;
    } catch (erro) {
      // Sem endereço conhecido, o próximo pedido já tenta de novo.
      registro.venceEm = registro.pronta ? performance.now() + this.validadeMs : 0;
      throw erro;
    } finally {
      registro.consulta = undefined;
    }
  }
}
