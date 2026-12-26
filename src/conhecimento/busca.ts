import { setTimeout as esperar } from 'node:timers/promises';
import type { Banco } from '../banco/banco.js';
import { RespostaInvalida, type ClienteDoAgente } from '../chat/cliente-do-agente.js';
import { comLimite } from '../com-limite.js';
import { resumirFalha } from '../salas/configuracao-da-sala.js';
import type { Conhecimento } from './conhecimento.js';

export interface DependenciasDaBusca {
  banco: Banco;
  conhecimento: Pick<Conhecimento, 'receber'>;
  cliente: (salaId: string) => Pick<ClienteDoAgente, 'anotacoes'> | undefined; // só com a sala ligada
  intervaloMs?: number;
  esperasMs?: number[];
}

interface Andamento {
  buscando: boolean;
  deNovo: boolean;
  falhas: number; // seguidas
  relogio?: NodeJS.Timeout; // da nova tentativa
}

const INTERVALO_MS = 2000; // entre uma parte e a seguinte, da mesma sala
const ESPERAS_MS = [5000, 30_000, 120_000, 300_000]; // depois de cada falha seguida; a última se repete
const PARTES_POR_BUSCA = 10; // a VM pode inventar anotações sem parar

/** Traz para o banco o que os agentes anotaram nas salas. Uma falha só vai para o registro: o cliente não é afetado. */
export class BuscaDeAnotacoes {
  private readonly andamentos = new Map<string, Andamento>();
  private readonly parada = new AbortController();

  constructor(private readonly d: DependenciasDaBusca) {}

  /** Em segundo plano. Os pedidos que chegam durante uma busca viram uma só, depois dela. */
  buscar(salaId: string): void {
    let andamento = this.andamentos.get(salaId);
    if (!andamento) this.andamentos.set(salaId, (andamento = { buscando: false, deNovo: false, falhas: 0 }));
    clearTimeout(andamento.relogio); // não espera a hora da nova tentativa
    andamento.deNovo = true;
    if (!andamento.buscando) void this.trabalhar(salaId, andamento);
  }

  /** A sala acabou. */
  esquecer(salaId: string): void {
    clearTimeout(this.andamentos.get(salaId)?.relogio);
    this.andamentos.delete(salaId);
  }

  /** Antes de a VM ser destruída. Nunca rejeita nem passa do prazo. */
  async terminar(salaId: string, prazoMs: number): Promise<void> {
    if (!this.d.cliente(salaId)) {
      if (this.andamentos.get(salaId)?.falhas) {
        console.error('Sala %s: a última busca de anotações falhou, e não há mais ligação com o agente: pode haver anotações perdidas.', salaId);
      }
      return;
    }
    const desistencia = new AbortController();
    try {
      await comLimite(prazoMs, async () => void (await this.trazer(salaId, desistencia.signal, 0)), () => {
        console.error('As últimas anotações da sala %s não chegaram em %d s.', salaId, Math.round(prazoMs / 1000));
      });
    } finally {
      desistencia.abort();
    }
  }

  parar(): void {
    this.parada.abort();
    for (const { relogio } of this.andamentos.values()) clearTimeout(relogio);
  }

  private async trabalhar(salaId: string, andamento: Andamento): Promise<void> {
    andamento.buscando = true;
    const { signal } = this.parada;
    const intervaloMs = this.d.intervaloMs ?? INTERVALO_MS;
    while (andamento.deNovo && !signal.aborted) {
      andamento.deNovo = false;
      const resultado = await this.trazer(salaId, signal, intervaloMs);
      if (resultado === 'feita') andamento.falhas = 0;
      else if (resultado === 'falhou') andamento.falhas++;
      await pausar(intervaloMs, signal);
    }
    andamento.buscando = false;
    if (signal.aborted || this.andamentos.get(salaId) !== andamento) return;
    if (andamento.falhas === 0) this.andamentos.delete(salaId);
    else if (this.d.cliente(salaId)) this.tentarDepois(salaId, andamento); // sem ligação, a próxima traz o que faltou
  }

  private tentarDepois(salaId: string, andamento: Andamento): void {
    const esperas = this.d.esperasMs ?? ESPERAS_MS;
    const esperaMs = esperas[Math.min(andamento.falhas, esperas.length) - 1]!;
    andamento.relogio = setTimeout(() => {
      if (this.d.cliente(salaId)) this.buscar(salaId);
    }, esperaMs).unref();
  }

  /** Quem diz o que é novo é o cursor do banco, que muda junto com as anotações: outra busca ao mesmo tempo não as repete. */
  private async trazer(salaId: string, desistir: AbortSignal, intervaloMs: number): Promise<'feita' | 'falhou' | 'sem-ligacao'> {
    try {
      for (let parte = 0; parte < PARTES_POR_BUSCA; parte++) {
        if (parte > 0) await pausar(intervaloMs, desistir);
        const cliente = this.d.cliente(salaId);
        if (!cliente || desistir.aborted) return 'sem-ligacao';
        const [sala] = await this.d.banco.consultar<{ projetoId: string; branch: string; commit: string; ultima: number }>(
          'SELECT projeto_id AS "projetoId", branch, commit, ultima_anotacao AS ultima FROM salas WHERE id = $1', [salaId],
        );
        if (!sala) return 'feita';
        const { ultima, ...origem } = sala;
        const anotacoes = await cliente.anotacoes(ultima, desistir);
        if (anotacoes.length === 0) return 'feita';
        if (desistir.aborted) return 'sem-ligacao';
        const { recusadas } = await this.d.conhecimento.receber({ ...origem, salaId }, anotacoes);
        if (recusadas.length > 0) {
          const motivos = [...new Set(recusadas.map(({ motivo }) => motivo))].join(' ');
          console.error('Sala %s: anotações recusadas: %d. %s', salaId, recusadas.length, motivos);
        }
      }
      return 'feita';
    } catch (erro) {
      if (desistir.aborted) return 'sem-ligacao';
      console.error('As anotações da sala %s não puderam ser buscadas: %s', salaId, resumirFalha(erro));
      return erro instanceof RespostaInvalida ? 'feita' : 'falhou';
    }
  }
}

async function pausar(ms: number, desistir: AbortSignal): Promise<void> {
  if (ms > 0) await esperar(ms, undefined, { signal: desistir, ref: false }).catch(() => {});
}
