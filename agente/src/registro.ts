import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { EventoGuardado } from './protocolo.ts';

type SemNumero<E> = E extends EventoGuardado ? Omit<E, 'n' | 'quando'> : never;
export type NovoEvento = SemNumero<EventoGuardado>;

export interface Estado {
  sessao?: string; // a do SDK, para retomar a conversa
  totalDaSessaoUsd: number; // o último total que o SDK informou para ela
  custoDaSalaUsd: number;
  n: number;
}

/** O que sobrevive a uma queda do serviço: eventos.jsonl e estado.json. */
export class RegistroDaConversa {
  readonly eventos: EventoGuardado[];
  private readonly pasta: string;
  private atual: Estado;

  constructor(pasta: string) {
    this.pasta = pasta;
    mkdirSync(pasta, { recursive: true });
    this.eventos = this.lerEventos();
    const custoDosEventos = this.eventos.findLast((e) => e.tipo === 'fim')?.custoDaSalaUsd ?? 0;
    const estado = this.lerEstado();
    this.atual = {
      sessao: estado.sessao,
      totalDaSessaoUsd: estado.totalDaSessaoUsd ?? 0,
      custoDaSalaUsd: estado.custoDaSalaUsd ?? custoDosEventos,
      n: Math.max(estado.n ?? 0, this.eventos.at(-1)?.n ?? 0),
    };
  }

  get estado(): Readonly<Estado> {
    return this.atual;
  }

  acrescentar(novo: NovoEvento): EventoGuardado {
    const evento = { n: this.atual.n + 1, quando: new Date().toISOString(), ...novo } as EventoGuardado;
    appendFileSync(this.caminho('eventos.jsonl'), `${JSON.stringify(evento)}\n`);
    this.eventos.push(evento);
    this.salvar({ n: evento.n });
    return evento;
  }

  salvar(mudanca: Partial<Estado>): void {
    this.atual = { ...this.atual, ...mudanca };
    this.gravar('estado.json', JSON.stringify(this.atual));
  }

  private lerEventos(): EventoGuardado[] {
    const caminho = this.caminho('eventos.jsonl');
    if (!existsSync(caminho)) return [];
    const conteudo = readFileSync(caminho, 'utf8');
    const eventos = conteudo.split('\n').flatMap((linha) => {
      if (!linha) return [];
      try {
        return [JSON.parse(linha) as EventoGuardado];
      } catch {
        console.error('Linha ilegível em eventos.jsonl ignorada.');
        return [];
      }
    });
    // Uma linha cortada se misturaria com a próxima a ser gravada.
    const inteiro = eventos.map((evento) => `${JSON.stringify(evento)}\n`).join('');
    if (inteiro !== conteudo) this.gravar('eventos.jsonl', inteiro);
    return eventos;
  }

  private lerEstado(): Partial<Estado> {
    const caminho = this.caminho('estado.json');
    if (!existsSync(caminho)) return {};
    try {
      return JSON.parse(readFileSync(caminho, 'utf8')) as Partial<Estado>;
    } catch {
      console.error('estado.json ilegível: a conversa com o modelo recomeça.');
      return {};
    }
  }

  /** Troca o arquivo de uma vez: uma queda deixa o antigo ou o novo, nunca metade. */
  private gravar(nome: string, conteudo: string): void {
    const temporario = this.caminho(`${nome}.tmp`);
    writeFileSync(temporario, conteudo);
    renameSync(temporario, this.caminho(nome));
  }

  private caminho(nome: string): string {
    return join(this.pasta, nome);
  }
}
