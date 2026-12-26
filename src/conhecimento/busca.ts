import { setTimeout as esperar } from 'node:timers/promises';
import type { Banco } from '../banco/banco.js';
import type { ClienteDoAgente } from '../chat/cliente-do-agente.js';
import { comLimite } from '../com-limite.js';
import { resumirFalha } from '../salas/configuracao-da-sala.js';
import type { Conhecimento } from './conhecimento.js';

export interface DependenciasDaBusca {
  banco: Banco;
  conhecimento: Pick<Conhecimento, 'receber'>;
  cliente: (salaId: string) => Pick<ClienteDoAgente, 'anotacoes'> | undefined; // só com a sala ligada
  intervaloMs?: number;
}

const INTERVALO_MS = 2000; // entre uma parte e a seguinte, da mesma sala
const PARTES_POR_BUSCA = 10; // a VM pode inventar anotações sem parar

/** Traz para o banco o que os agentes anotaram nas salas. Uma falha só vai para o registro: o cliente não é afetado. */
export class BuscaDeAnotacoes {
  private readonly andamentos = new Map<string, { deNovo: boolean }>();
  private readonly parada = new AbortController();

  constructor(private readonly d: DependenciasDaBusca) {}

  /** Em segundo plano. Os pedidos que chegam durante uma busca viram uma só, depois dela. */
  buscar(salaId: string): void {
    const andamento = this.andamentos.get(salaId);
    if (andamento) andamento.deNovo = true;
    else void this.trabalhar(salaId);
  }

  /** Antes de a VM ser destruída. Nunca rejeita nem passa do prazo. */
  async terminar(salaId: string, prazoMs: number): Promise<void> {
    const desistencia = new AbortController();
    try {
      await comLimite(prazoMs, () => this.trazer(salaId, desistencia.signal, 0), () => {
        console.error('As últimas anotações da sala %s não chegaram em %d s.', salaId, Math.round(prazoMs / 1000));
      });
    } finally {
      desistencia.abort();
    }
  }

  parar(): void {
    this.parada.abort();
  }

  private async trabalhar(salaId: string): Promise<void> {
    const andamento = { deNovo: true };
    this.andamentos.set(salaId, andamento);
    const { signal } = this.parada;
    const intervaloMs = this.d.intervaloMs ?? INTERVALO_MS;
    while (andamento.deNovo && !signal.aborted) {
      andamento.deNovo = false;
      await this.trazer(salaId, signal, intervaloMs);
      await pausar(intervaloMs, signal);
    }
    this.andamentos.delete(salaId);
  }

  /** Quem diz o que é novo é o cursor do banco, que muda junto com as anotações: outra busca ao mesmo tempo não as repete. */
  private async trazer(salaId: string, desistir: AbortSignal, intervaloMs: number): Promise<void> {
    try {
      for (let parte = 0; parte < PARTES_POR_BUSCA; parte++) {
        if (parte > 0) await pausar(intervaloMs, desistir);
        const cliente = this.d.cliente(salaId);
        if (!cliente || desistir.aborted) return;
        const [sala] = await this.d.banco.consultar<{ projetoId: string; branch: string; commit: string; ultima: number }>(
          'SELECT projeto_id AS "projetoId", branch, commit, ultima_anotacao AS ultima FROM salas WHERE id = $1', [salaId],
        );
        if (!sala) return;
        const { ultima, ...origem } = sala;
        const anotacoes = await cliente.anotacoes(ultima, desistir);
        if (anotacoes.length === 0 || desistir.aborted) return;
        const { recusadas } = await this.d.conhecimento.receber({ ...origem, salaId }, anotacoes);
        if (recusadas.length > 0) {
          const motivos = [...new Set(recusadas.map(({ motivo }) => motivo))].join(' ');
          console.error('Sala %s: anotações recusadas: %d. %s', salaId, recusadas.length, motivos);
        }
      }
    } catch (erro) {
      if (!desistir.aborted) console.error('As anotações da sala %s não puderam ser buscadas: %s', salaId, resumirFalha(erro));
    }
  }
}

async function pausar(ms: number, desistir: AbortSignal): Promise<void> {
  if (ms > 0) await esperar(ms, undefined, { signal: desistir, ref: false }).catch(() => {});
}
