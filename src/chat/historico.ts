import { mkdirSync, readFileSync } from 'node:fs';
import { appendFile, truncate } from 'node:fs/promises';
import { join } from 'node:path';
import type { EventoGuardado } from '../../agente/src/protocolo.ts';
import { eIdDeSala } from '../salas/configuracao-da-sala.js';

const LIMITE_EM_BYTES = 20 * 1024 * 1024;

/** A conversa de uma sala, em `<dados>/salas/<id>/eventos.jsonl`. Continua lá depois que a sala é encerrada. */
export class Historico {
  readonly eventos: EventoGuardado[] = []; // os já entregues às telas; quem entrega é que os acrescenta
  ultimo = 0; // o `n` do último recebido, gravado ou não
  private readonly arquivo: string;
  private tamanho = 0; // até onde o arquivo está inteiro, em bytes
  private cortado = false; // há uma linha pela metade depois disso
  private porGravar = '';
  private fila: Promise<void> = Promise.resolve();
  private total = 0; // o gravado mais o que falta gravar, em bytes
  private cheio = false;

  constructor(pastaDeDados: string, salaId: string, private readonly limite = LIMITE_EM_BYTES) {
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

  /**
   * Os eventos recebidos juntos são gravados juntos, na ordem. A promessa termina com a tentativa de gravar e nunca
   * rejeita: o que falhou vai com a próxima gravação. Devolve `undefined` quando a conversa já passou do teto.
   */
  gravar(evento: EventoGuardado): Promise<void> | undefined {
    this.ultimo = evento.n;
    if (this.cheio) return undefined;
    const linha = `${JSON.stringify(evento)}\n`;
    this.total += Buffer.byteLength(linha);
    if (this.total > this.limite) {
      // Daqui em diante, nada: um evento menor ainda caberia, mas deixaria um buraco.
      this.cheio = true;
      console.error('A conversa em %s passou do teto de %d bytes: o resto não é guardado.', this.arquivo, this.limite);
      return undefined;
    }
    this.porGravar += linha;
    this.fila = this.fila.then(() => this.descarregar());
    return this.fila;
  }

  private async descarregar(): Promise<void> {
    const linhas = this.porGravar;
    if (!linhas) return; // foram com a gravação anterior
    this.porGravar = '';
    try {
      if (this.cortado) await this.cortar();
      this.cortado = true;
      await appendFile(this.arquivo, linhas, { mode: 0o600 });
      this.cortado = false;
      this.tamanho += Buffer.byteLength(linhas);
    } catch (erro) {
      this.porGravar = linhas + this.porGravar;
      this.avisar('gravar', erro);
    }
  }

  private async cortar(): Promise<void> {
    try {
      await truncate(this.arquivo, this.tamanho);
    } catch (erro) {
      if ((erro as NodeJS.ErrnoException).code !== 'ENOENT') throw erro;
      this.tamanho = 0; // o arquivo não existe: não há o que cortar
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
    this.total = this.tamanho;
    this.cortado = conteudo.length > this.tamanho;
    for (const linha of conteudo.toString('utf8', 0, this.tamanho).split('\n')) {
      if (!linha) continue;
      try {
        const evento = JSON.parse(linha) as EventoGuardado;
        if (!(evento.n > this.ultimo)) continue;
        this.eventos.push(evento);
        this.ultimo = evento.n;
      } catch {
        console.error('Linha ilegível ignorada em %s', this.arquivo);
      }
    }
  }

  private avisar(acao: string, erro: unknown): void {
    console.error('Falha ao %s a conversa: %s', acao, erro instanceof Error ? erro.message : String(erro));
  }
}
