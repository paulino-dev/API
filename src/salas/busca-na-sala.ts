import { setTimeout as esperar } from 'node:timers/promises';
import { RespostaInvalida } from '../chat/cliente-do-agente.js';
import { comLimite } from '../com-limite.js';
import { resumirFalha } from './configuracao-da-sala.js';

export interface OpcoesDaBusca<C> {
  cliente: (salaId: string) => C | undefined; // só com a sala ligada
  intervaloMs?: number;
  esperasMs?: number[];
}

/** O que vai para o registro. */
interface Mensagens { falhou: string; perdeu: string; atrasou: string }

interface Andamento {
  buscando: boolean;
  deNovo: boolean;
  falhas: number; // seguidas
  relogio?: NodeJS.Timeout; // da nova tentativa
}

type Resultado = 'feita' | 'ha-mais' | 'invalida' | 'falhou' | 'sem-ligacao';

const INTERVALO_MS = 2000; // entre uma parte e a seguinte, da mesma sala
const ESPERAS_MS = [5000, 30_000, 120_000, 300_000]; // depois de cada falha seguida; a última se repete
const PARTES_POR_BUSCA = 10; // a VM pode inventar novidades sem parar

/** Traz para o banco o que uma VM escreveu num arquivo que só cresce. Uma falha só vai para o registro: o cliente não é afetado. */
export abstract class BuscaNaSala<C> {
  private readonly andamentos = new Map<string, Andamento>();
  private readonly parada = new AbortController();

  constructor(private readonly opcoes: OpcoesDaBusca<C>, private readonly mensagens: Mensagens) {}

  /**
   * Busca e guarda a parte seguinte; devolve se pode haver mais. Quem diz o que é novo é o cursor do banco, que muda junto com o
   * que se guarda: outra busca ao mesmo tempo não o repete.
   */
  protected abstract trazerParte(salaId: string, cliente: C, desistir: AbortSignal): Promise<boolean>;

  /** Em segundo plano. Os pedidos que chegam durante uma busca viram uma só, depois dela. */
  buscar(salaId: string): void {
    let andamento = this.andamentos.get(salaId);
    if (!andamento) this.andamentos.set(salaId, (andamento = { buscando: false, deNovo: false, falhas: 0 }));
    clearTimeout(andamento.relogio); // não espera a hora da nova tentativa
    andamento.deNovo = true;
    if (!andamento.buscando) void this.trabalhar(salaId, andamento);
  }

  /** Termina com tudo guardado, ou lança. Sem ligação com a VM, como na sala pausada, não há o que trazer. */
  async buscarAgora(salaId: string, prazoMs: number): Promise<void> {
    const naoDeu = (): never => {
      throw new Error('O que falta da sala não pôde ser buscado.');
    };
    const desistencia = new AbortController();
    const desistir = AbortSignal.any([desistencia.signal, this.parada.signal]);
    try {
      const resultado = await comLimite(prazoMs, () => this.trazer(salaId, desistir, 0), naoDeu);
      if (resultado !== 'feita' && resultado !== 'sem-ligacao') naoDeu();
    } finally {
      desistencia.abort();
    }
  }

  /** A sala acabou. */
  esquecer(salaId: string): void {
    clearTimeout(this.andamentos.get(salaId)?.relogio);
    this.andamentos.delete(salaId);
  }

  /** Antes de a VM ser destruída. Nunca rejeita nem passa do prazo. */
  async terminar(salaId: string, prazoMs: number): Promise<void> {
    if (!this.opcoes.cliente(salaId)) {
      if (this.andamentos.get(salaId)?.falhas) console.error(this.mensagens.perdeu, salaId);
      return;
    }
    const desistencia = new AbortController();
    try {
      await comLimite(prazoMs, async () => void (await this.trazer(salaId, desistencia.signal, 0)), () => {
        console.error(this.mensagens.atrasou, salaId, Math.round(prazoMs / 1000));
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
    const intervaloMs = this.opcoes.intervaloMs ?? INTERVALO_MS;
    while (andamento.deNovo && !signal.aborted) {
      andamento.deNovo = false;
      const resultado = await this.trazer(salaId, signal, intervaloMs);
      if (resultado === 'falhou') andamento.falhas++;
      else if (resultado !== 'sem-ligacao') andamento.falhas = 0;
      await pausar(intervaloMs, signal);
    }
    andamento.buscando = false;
    if (signal.aborted || this.andamentos.get(salaId) !== andamento) return;
    if (andamento.falhas === 0) this.andamentos.delete(salaId);
    else if (this.opcoes.cliente(salaId)) this.tentarDepois(salaId, andamento); // sem ligação, a próxima traz o que faltou
  }

  private tentarDepois(salaId: string, andamento: Andamento): void {
    const esperas = this.opcoes.esperasMs ?? ESPERAS_MS;
    const esperaMs = esperas[Math.min(andamento.falhas, esperas.length) - 1]!;
    andamento.relogio = setTimeout(() => {
      if (this.opcoes.cliente(salaId)) this.buscar(salaId);
    }, esperaMs).unref();
  }

  /** Nunca rejeita. */
  private async trazer(salaId: string, desistir: AbortSignal, intervaloMs: number): Promise<Resultado> {
    try {
      for (let parte = 0; parte < PARTES_POR_BUSCA; parte++) {
        if (parte > 0) await pausar(intervaloMs, desistir);
        const cliente = this.opcoes.cliente(salaId);
        if (!cliente || desistir.aborted) return 'sem-ligacao';
        if (!(await this.trazerParte(salaId, cliente, desistir))) return 'feita';
      }
      return 'ha-mais';
    } catch (erro) {
      if (desistir.aborted) return 'sem-ligacao';
      console.error(this.mensagens.falhou, salaId, resumirFalha(erro));
      return erro instanceof RespostaInvalida ? 'invalida' : 'falhou';
    }
  }
}

/** Sem o conteúdo: os motivos não o repetem. */
export function registrarRecusadas(salaId: string, quais: string, recusadas: { motivo: string }[]): void {
  if (recusadas.length === 0) return;
  const motivos = [...new Set(recusadas.map(({ motivo }) => motivo))].join(' ');
  console.error('Sala %s: %s recusadas: %d. %s', salaId, quais, recusadas.length, motivos);
}

async function pausar(ms: number, desistir: AbortSignal): Promise<void> {
  if (ms > 0) await esperar(ms, undefined, { signal: desistir, ref: false }).catch(() => {});
}
