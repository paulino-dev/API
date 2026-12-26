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
  haMais: boolean; // parou no máximo de partes
  relogio?: NodeJS.Timeout; // da nova tentativa
}

type Resultado = 'feita' | 'ha-mais' | 'invalida' | 'falhou' | 'sem-ligacao' | 'desistiu';

const INTERVALO_MS = 2000; // entre uma parte e a seguinte, da mesma sala
const ESPERAS_MS = [5000, 30_000, 120_000, 300_000]; // depois de cada falha seguida; a última se repete
const PARTES_POR_BUSCA = 10; // a VM pode inventar novidades sem parar

/** Traz para o banco o que uma VM escreveu num arquivo que só cresce. Uma falha só vai para o registro: o cliente não é afetado. */
export abstract class BuscaNaSala<C> {
  private readonly andamentos = new Map<string, Andamento>();
  private readonly parada = new AbortController();
  private readonly vezes = new Map<string, Promise<void>>(); // o fim da última que pediu a vez
  private readonly desistencias = new Map<string, AbortController>(); // das buscas de cada sala, menos a do encerramento

  constructor(private readonly opcoes: OpcoesDaBusca<C>, private readonly mensagens: Mensagens) {}

  /**
   * Busca e guarda a parte seguinte; devolve se pode haver mais. Quem diz o que é novo é o cursor do banco, que muda junto com o
   * que se guarda. Só há uma por vez em cada sala. `pressa` só vem no encerramento, que é a última chance: depois dele, o que ainda
   * faltar de uma novidade não deve segurá-la.
   */
  protected abstract trazerParte(salaId: string, cliente: C, desistir: AbortSignal, pressa?: AbortSignal): Promise<boolean>;

  /** Em segundo plano. Os pedidos que chegam durante uma busca viram uma só, depois dela. */
  buscar(salaId: string): void {
    let andamento = this.andamentos.get(salaId);
    if (!andamento) this.andamentos.set(salaId, (andamento = { buscando: false, deNovo: false, falhas: 0, haMais: false }));
    clearTimeout(andamento.relogio); // não espera a hora da nova tentativa
    andamento.deNovo = true;
    if (!andamento.buscando) void this.trabalhar(salaId, andamento);
  }

  /**
   * Termina com tudo guardado, também o que surgiu enquanto esperava a vez, ou lança. Sem ligação com a VM, como na sala pausada,
   * não há o que trazer, e devolve `false`.
   */
  async buscarAgora(salaId: string, prazoMs: number): Promise<boolean> {
    const naoDeu = (): never => {
      throw new Error('O que falta da sala não pôde ser buscado.');
    };
    const desistencia = new AbortController();
    const desistir = AbortSignal.any([desistencia.signal, this.sinalDa(salaId)]);
    try {
      const resultado = await comLimite(prazoMs, () => this.trazer(salaId, { desistir, intervaloMs: 0 }), naoDeu);
      return resultado === 'feita' || (resultado === 'sem-ligacao' ? false : naoDeu());
    } finally {
      desistencia.abort();
    }
  }

  /** A sala acabou. */
  esquecer(salaId: string): void {
    clearTimeout(this.andamentos.get(salaId)?.relogio);
    this.andamentos.delete(salaId);
    this.interromper(salaId);
  }

  /** Antes de a VM ser destruída: as outras buscas da sala dão a vez. Nunca rejeita nem passa do prazo. */
  async terminar(salaId: string, prazoMs: number): Promise<void> {
    if (!this.opcoes.cliente(salaId)) {
      if (this.andamentos.get(salaId)?.falhas) console.error(this.mensagens.perdeu, salaId);
      return;
    }
    this.interromper(salaId);
    const desistencia = new AbortController();
    const opcoes = { desistir: desistencia.signal, intervaloMs: 0, pressa: AbortSignal.timeout(prazoMs / 2) };
    try {
      await comLimite(prazoMs, async () => void (await this.naVez(salaId, () => this.trazer(salaId, opcoes))), () => {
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
      const resultado = await this.trazer(salaId, { desistir: this.sinalDa(salaId), intervaloMs });
      andamento.haMais = resultado === 'ha-mais';
      if (resultado === 'falhou') andamento.falhas++;
      else if (resultado !== 'sem-ligacao' && resultado !== 'desistiu') andamento.falhas = 0;
      await pausar(intervaloMs, signal);
    }
    andamento.buscando = false;
    if (signal.aborted || this.andamentos.get(salaId) !== andamento) return;
    if (andamento.falhas === 0 && !andamento.haMais) this.andamentos.delete(salaId);
    else if (this.opcoes.cliente(salaId)) this.continuarDepois(salaId, andamento); // sem ligação, a próxima traz o que faltou
  }

  private continuarDepois(salaId: string, andamento: Andamento): void {
    const esperas = this.opcoes.esperasMs ?? ESPERAS_MS;
    // Quem passou do máximo de partes espera o mais longo: pode ser uma VM inventando novidades.
    const esperaMs = andamento.haMais ? esperas.at(-1)! : esperas[Math.min(andamento.falhas, esperas.length) - 1]!;
    andamento.relogio = setTimeout(() => {
      if (this.opcoes.cliente(salaId)) this.buscar(salaId);
    }, esperaMs).unref();
  }

  /** Nunca rejeita. Com `pressa`, quem chama já está na vez; sem ela, cada parte espera a sua. */
  private async trazer(
    salaId: string, { desistir, intervaloMs, pressa }: { desistir: AbortSignal; intervaloMs: number; pressa?: AbortSignal },
  ): Promise<Resultado> {
    const trazerParte = async (): Promise<Resultado | 'segue'> => {
      if (desistir.aborted) return 'desistiu';
      const cliente = this.opcoes.cliente(salaId);
      if (!cliente) return 'sem-ligacao';
      return (await this.trazerParte(salaId, cliente, desistir, pressa)) ? 'segue' : 'feita';
    };
    try {
      for (let parte = 0; parte < PARTES_POR_BUSCA; parte++) {
        if (parte > 0) await pausar(intervaloMs, desistir);
        const resultado = await (pressa ? trazerParte() : this.naVez(salaId, trazerParte));
        if (resultado !== 'segue') return resultado;
      }
      return 'ha-mais';
    } catch (erro) {
      if (desistir.aborted) return 'desistiu';
      console.error(this.mensagens.falhou, salaId, resumirFalha(erro));
      return erro instanceof RespostaInvalida ? 'invalida' : 'falhou';
    }
  }

  private async naVez<T>(salaId: string, fazer: () => Promise<T>): Promise<T> {
    const minha = (this.vezes.get(salaId) ?? Promise.resolve()).then(fazer);
    const fim = minha.then(() => {}, () => {});
    this.vezes.set(salaId, fim);
    try {
      return await minha;
    } finally {
      if (this.vezes.get(salaId) === fim) this.vezes.delete(salaId);
    }
  }

  private sinalDa(salaId: string): AbortSignal {
    let desistencia = this.desistencias.get(salaId);
    if (!desistencia) this.desistencias.set(salaId, (desistencia = new AbortController()));
    return AbortSignal.any([desistencia.signal, this.parada.signal]);
  }

  private interromper(salaId: string): void {
    this.desistencias.get(salaId)?.abort();
    this.desistencias.delete(salaId);
  }
}

/** Sem o conteúdo: os motivos não o repetem. */
export function registrarMotivos(salaId: string, oQue: string, casos: { motivo: string }[]): void {
  if (casos.length === 0) return;
  const motivos = [...new Set(casos.map(({ motivo }) => motivo))].join(' ');
  console.error('Sala %s: %s: %d. %s', salaId, oQue, casos.length, motivos);
}

async function pausar(ms: number, desistir: AbortSignal): Promise<void> {
  if (ms > 0) await esperar(ms, undefined, { signal: desistir, ref: false }).catch(() => {});
}
