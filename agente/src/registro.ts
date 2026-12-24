import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, truncateSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { EventoGuardado } from './protocolo.ts';

type SemNumero<E> = E extends EventoGuardado ? Omit<E, 'n' | 'quando'> : never;
export type NovoEvento = SemNumero<EventoGuardado>;

export interface Estado {
  sessao?: string; // a do SDK, para retomar a conversa
  totalDaSessaoUsd: number; // o último total que o SDK informou para ela
  custoDaSalaUsd: number;
  n: number;
  // `feito`: o rascunho voltou ao publicado, e o modelo ainda não sabe. `pendente`: precisa voltar.
  descarte?: 'pendente' | 'feito';
}

/**
 * O que sobrevive a uma queda do serviço: eventos.jsonl e estado.json. Se a gravação falhar, como num disco cheio,
 * a conversa segue na memória, e o que faltou em eventos.jsonl vai com o evento seguinte.
 */
export class RegistroDaConversa {
  readonly eventos: EventoGuardado[];
  private readonly pasta: string;
  private atual: Estado;
  private tamanho = 0; // até onde eventos.jsonl está inteiro, em bytes
  private cortado = false; // há uma linha pela metade depois disso
  private porGravar = '';

  constructor(pasta: string) {
    this.pasta = pasta;
    mkdirSync(pasta, { recursive: true });
    this.eventos = this.lerEventos();
    const custoDosEventos = this.eventos.findLast((e) => e.tipo === 'fim')?.custoDaSalaUsd ?? 0;
    const estado = this.lerEstado();
    this.atual = {
      sessao: estado.sessao,
      totalDaSessaoUsd: estado.totalDaSessaoUsd ?? 0,
      custoDaSalaUsd: Math.max(estado.custoDaSalaUsd ?? 0, custoDosEventos), // o estado pode ter ficado para trás
      n: Math.max(estado.n ?? 0, this.eventos.at(-1)?.n ?? 0),
      descarte: estado.descarte,
    };
  }

  get estado(): Readonly<Estado> {
    return this.atual;
  }

  /** Só lança se `obrigatorio`, e então é como se o evento não tivesse existido. */
  acrescentar(novo: NovoEvento, { obrigatorio = false } = {}): EventoGuardado {
    const evento = { n: this.atual.n + 1, quando: new Date().toISOString(), ...novo } as EventoGuardado;
    const linha = `${JSON.stringify(evento)}\n`;
    try {
      this.gravarEventos(this.porGravar + linha);
      this.porGravar = '';
    } catch (erro) {
      if (obrigatorio) throw erro;
      this.porGravar += linha;
      avisarDaFalha('eventos.jsonl', erro);
    }
    this.eventos.push(evento);
    this.salvar({ n: evento.n });
    return evento;
  }

  /** Nunca lança: `n` e custo também saem dos eventos. */
  salvar(mudanca: Partial<Estado>): void {
    this.atual = { ...this.atual, ...mudanca };
    try {
      // Troca o arquivo de uma vez: uma queda deixa o antigo ou o novo, nunca metade.
      const temporario = this.caminho('estado.json.tmp');
      writeFileSync(temporario, JSON.stringify(this.atual));
      renameSync(temporario, this.caminho('estado.json'));
    } catch (erro) {
      avisarDaFalha('estado.json', erro);
    }
  }

  private gravarEventos(linhas: string): void {
    const caminho = this.caminho('eventos.jsonl');
    if (this.cortado && existsSync(caminho)) truncateSync(caminho, this.tamanho);
    this.cortado = true;
    appendFileSync(caminho, linhas);
    this.cortado = false;
    this.tamanho += Buffer.byteLength(linhas);
  }

  private lerEventos(): EventoGuardado[] {
    const caminho = this.caminho('eventos.jsonl');
    if (!existsSync(caminho)) return [];
    const conteudo = readFileSync(caminho);
    this.tamanho = conteudo.lastIndexOf('\n') + 1;
    this.cortado = conteudo.length > this.tamanho;
    return conteudo.toString('utf8', 0, this.tamanho).split('\n').flatMap((linha) => {
      if (!linha) return [];
      try {
        return [JSON.parse(linha) as EventoGuardado];
      } catch {
        console.error('Linha ilegível em eventos.jsonl ignorada.');
        return [];
      }
    });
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

  private caminho(nome: string): string {
    return join(this.pasta, nome);
  }
}

function avisarDaFalha(arquivo: string, erro: unknown): void {
  console.error(`Falha ao gravar ${arquivo}: ${erro instanceof Error ? erro.message : String(erro)}`);
}
