import type { Banco } from '../banco/banco.js';
import { comLimite } from '../com-limite.js';
import { resumirFalha } from './configuracao-da-sala.js';
import type { EstadoDaSala, GerenteDeSalas } from './gerente.js';
import { ErroAoGuardar, type Salas } from './salas.js';

export interface Prazos { pausaAposMin: number; encerrarAposDias: number }

export interface DependenciasDoCiclo {
  salas: Pick<Salas, 'pausar' | 'encerrarPorPrazo'>;
  gerente: Pick<GerenteDeSalas, 'consultar' | 'arrumar'>;
  banco: Banco;
  prazos: Prazos;
  ocupada: (salaId: string) => boolean | undefined; // há um pedido do agente em andamento; `undefined` se não se sabe
  agora?: () => number;
}

const MINUTO_MS = 60_000;
const DIA_MS = 24 * 60 * MINUTO_MS;
// O que o agente diz vem da VM, que não é confiável: ocupado ou mudo, ele só adia a pausa até aqui, contando do último uso.
const ADIAMENTO_MAXIMO_MS = 2 * 60 * MINUTO_MS;
const CARENCIA_MS = 5 * MINUTO_MS; // depois de subir: quem voltou junto com a plataforma tem tempo de mostrar que está aqui
const PRAZO_POR_SALA_MS = 10 * MINUTO_MS; // uma VM presa não pode parar os prazos das outras

/**
 * Pausa a sala parada e encerra a abandonada. O último uso fica no banco, e por isso o tempo com a plataforma desligada
 * também conta.
 */
export class CicloDeVida {
  private readonly agora: () => number;
  private readonly usos = new Map<string, number>(); // o último de cada sala, que pode ainda não estar no banco
  private readonly gravados = new Map<string, number>();
  private readonly tentarDeNovoEm = new Map<string, number>(); // as que não puderam ser encerradas
  private readonly falhas = new Map<string, string>(); // a última de cada sala, para não a registrar a cada minuto
  private readonly naoGuardadas = new Map<string, string>(); // as vencidas que não puderam ser encerradas por isso
  private valeDesde = -Infinity;
  private conferencia?: Promise<void>;

  constructor(private readonly d: DependenciasDoCiclo) {
    this.agora = d.agora ?? Date.now;
  }

  /** Alguém usou a sala agora. No banco, no máximo uma vez por minuto. */
  usou(salaId: string): void {
    const agora = this.agora();
    this.usos.set(salaId, agora);
    this.naoGuardadas.delete(salaId); // deixou de estar vencida
    if (agora - (this.gravados.get(salaId) ?? -Infinity) < MINUTO_MS) return;
    this.gravados.set(salaId, agora);
    this.d.banco.consultar(
      'UPDATE salas SET usada_em = greatest(usada_em, $2) WHERE id = $1 AND encerrada_em IS NULL', [salaId, new Date(agora)],
    ).catch((erro: unknown) => {
      this.gravados.delete(salaId); // o próximo uso tenta de novo
      console.error('O uso da sala %s não pôde ser gravado: %s', salaId, resumirFalha(erro));
    });
  }

  /** Falta na sala que não venceu, ou que ainda não se tentou encerrar desde que a plataforma subiu. */
  porQueNaoGuardou(salaId: string): string | undefined {
    return this.naoGuardadas.get(salaId);
  }

  /** Nunca rejeita. Chamada durante outra, espera por ela. */
  conferir(): Promise<void> {
    this.conferencia ??= this.conferirTodas()
      .catch((erro: unknown) => console.error('Os prazos das salas não puderam ser conferidos: %s', resumirFalha(erro)))
      .finally(() => (this.conferencia = undefined));
    return this.conferencia;
  }

  /** Confere a cada minuto. Devolve como parar. */
  iniciar(): () => void {
    this.valeDesde = this.agora() + CARENCIA_MS;
    const intervalo = setInterval(() => void this.conferir(), MINUTO_MS);
    return () => clearInterval(intervalo);
  }

  private async conferirTodas(): Promise<void> {
    const { salas } = await this.d.gerente.consultar();
    const estados = new Map(salas.map(({ sala }) => [sala.id, sala.estado]));
    // A instância sem linha aberta não é de ninguém, e fica para o administrador.
    for (const [id, usadaEm] of await this.lerUsos()) {
      const estado = estados.get(id);
      if (!estado) continue;
      try {
        await comLimite(PRAZO_POR_SALA_MS, () => this.conferirUma(id, estado, usadaEm), () => {
          throw new Error('demorou demais');
        });
        this.falhas.delete(id);
      } catch (erro) {
        const falha = resumirFalha(erro);
        if (this.falhas.get(id) !== falha) console.error('O prazo da sala %s não pôde ser aplicado: %s', id, falha);
        this.falhas.set(id, falha);
      }
    }
    await this.d.gerente.arrumar();
  }

  private async conferirUma(id: string, estado: EstadoDaSala, gravadoEm: number): Promise<void> {
    if (this.agora() < this.valeDesde) return;
    const parada = () => this.agora() - Math.max(gravadoEm, this.usos.get(id) ?? 0);
    const limiteMs = this.d.prazos.encerrarAposDias * DIA_MS;
    if (parada() >= limiteMs && this.agora() >= (this.tentarDeNovoEm.get(id) ?? 0)) {
      try {
        await this.d.salas.encerrarPorPrazo(id, async () => {
          const gravado = (await this.lerUsos(id)).get(id);
          return gravado !== undefined && this.agora() - Math.max(gravado, this.usos.get(id) ?? 0) >= limiteMs;
        });
        this.naoGuardadas.delete(id);
        return;
      } catch (erro) {
        if (erro instanceof ErroAoGuardar && parada() >= limiteMs) this.naoGuardadas.set(id, resumirFalha(erro));
        else this.naoGuardadas.delete(id);
        this.tentarDeNovoEm.set(id, this.agora() + DIA_MS);
        throw erro;
      }
    }
    if (estado !== 'pronta' || parada() < this.d.prazos.pausaAposMin * MINUTO_MS) return;
    if (this.d.ocupada(id) !== false && parada() < ADIAMENTO_MAXIMO_MS) return;
    const inicio = this.agora();
    await this.d.salas.pausar(id, () => (this.usos.get(id) ?? 0) >= inicio);
  }

  private async lerUsos(id?: string): Promise<Map<string, number>> {
    const linhas = await this.d.banco.consultar<{ id: string; usadaEm: Date }>(
      'SELECT id, usada_em AS "usadaEm" FROM salas WHERE encerrada_em IS NULL AND ($1::text IS NULL OR id = $1) ORDER BY id', [id ?? null],
    );
    return new Map(linhas.map((linha) => [linha.id, linha.usadaEm.getTime()]));
  }
}
