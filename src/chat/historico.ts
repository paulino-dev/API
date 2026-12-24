import { appendFileSync, mkdirSync, readFileSync, truncateSync } from 'node:fs';
import { join } from 'node:path';
import type { EventoGuardado } from '../../agente/src/protocolo.ts';
import { eIdDeSala } from '../salas/configuracao-da-sala.js';

/** A conversa de uma sala, em `<dados>/salas/<id>/eventos.jsonl`. Continua lá depois que a sala é encerrada. */
export class Historico {
  readonly eventos: EventoGuardado[] = [];
  private readonly arquivo: string;
  private tamanho = 0; // até onde o arquivo está inteiro, em bytes
  private cortado = false; // há uma linha pela metade depois disso
  private porGravar = ''; // o que uma falha deixou para a próxima gravação

  constructor(pastaDeDados: string, salaId: string) {
    if (!eIdDeSala(salaId)) throw new Error('O id de sala é inválido.'); // ele vira caminho
    const pasta = join(pastaDeDados, 'salas', salaId);
    this.arquivo = join(pasta, 'eventos.jsonl');
    try {
      mkdirSync(pasta, { recursive: true, mode: 0o700 });
      this.ler();
    } catch (erro) {
      this.avisar('abrir', erro);
    }
  }

  get ultimo(): number {
    return this.eventos.at(-1)?.n ?? 0;
  }

  /** Nunca lança: sem poder gravar, o evento fica na memória e vai com o próximo. */
  acrescentar(evento: EventoGuardado): void {
    this.eventos.push(evento);
    this.porGravar += `${JSON.stringify(evento)}\n`;
    try {
      if (this.cortado) truncateSync(this.arquivo, this.tamanho);
      this.cortado = true;
      appendFileSync(this.arquivo, this.porGravar, { mode: 0o600 });
      this.cortado = false;
      this.tamanho += Buffer.byteLength(this.porGravar);
      this.porGravar = '';
    } catch (erro) {
      this.avisar('gravar', erro);
    }
  }

  private ler(): void {
    let conteudo: Buffer;
    try {
      conteudo = readFileSync(this.arquivo);
    } catch (erro) {
      if ((erro as NodeJS.ErrnoException).code === 'ENOENT') return;
      throw erro;
    }
    this.tamanho = conteudo.lastIndexOf('\n') + 1;
    this.cortado = conteudo.length > this.tamanho;
    for (const linha of conteudo.toString('utf8', 0, this.tamanho).split('\n')) {
      if (!linha) continue;
      try {
        const evento = JSON.parse(linha) as EventoGuardado;
        if (evento.n > this.ultimo) this.eventos.push(evento);
      } catch {
        console.error('Linha ilegível ignorada em %s', this.arquivo);
      }
    }
  }

  private avisar(acao: string, erro: unknown): void {
    console.error('Falha ao %s a conversa: %s', acao, erro instanceof Error ? erro.message : String(erro));
  }
}
