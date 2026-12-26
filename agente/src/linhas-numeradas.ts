import { appendFileSync, readFileSync, statSync, truncateSync } from 'node:fs';
import { basename } from 'node:path';

// A plataforma ignora uma resposta de mais de 1 MB. O que não couber vai na próxima busca.
const LINHAS_POR_VEZ = 50;
const BYTES_POR_VEZ = 512 * 1024;

/** Um arquivo com um JSON por linha, com `n` crescente, que a plataforma busca aos poucos. */
export class LinhasNumeradas<T extends { n: number }> {
  private readonly caminho: string;
  private readonly serve: (linha: T) => boolean;
  private lidas: T[] | undefined; // falta enquanto o arquivo não puder ser lido
  private tamanho = 0; // até onde o arquivo está inteiro, em bytes

  /** `serve`: o arquivo é do mesmo usuário que o agente, e pode ter sido mexido. */
  constructor(caminho: string, serve: (linha: T) => boolean) {
    this.caminho = caminho;
    this.serve = serve;
  }

  /** Do disco, só até a primeira leitura que der certo. Lança se o arquivo não puder ser lido. */
  ler(): readonly T[] {
    if (this.lidas) return this.lidas;
    const conteudo = existe(this.caminho) ? readFileSync(this.caminho) : Buffer.alloc(0);
    const lidas: T[] = [];
    this.tamanho = conteudo.lastIndexOf('\n') + 1;
    for (const texto of conteudo.toString('utf8', 0, this.tamanho).split('\n')) {
      if (!texto) continue;
      const linha = this.lerLinha(texto);
      if (linha && linha.n > (lidas.at(-1)?.n ?? 0)) lidas.push(linha);
      else console.error(`Linha inválida em ${basename(this.caminho)} ignorada.`);
    }
    return (this.lidas = lidas);
  }

  /** Lança se não puder ser gravada. */
  acrescentar(nova: T extends T ? Omit<T, 'n'> : never): T {
    // Sem saber o que há no arquivo, gravar poderia cortá-lo e repetir números: neste caso, lança.
    const todas = this.ler() as T[];
    const linha = { n: (todas.at(-1)?.n ?? 0) + 1, ...nova } as unknown as T;
    const texto = `${JSON.stringify(linha)}\n`;
    // Sobra de uma gravação que não terminou.
    if (existe(this.caminho) && statSync(this.caminho).size > this.tamanho) truncateSync(this.caminho, this.tamanho);
    appendFileSync(this.caminho, texto);
    this.tamanho += Buffer.byteLength(texto);
    todas.push(linha);
    return linha;
  }

  /** As primeiras com `n` maior que `n`. Ao menos uma, se houver. Lança se o arquivo não puder ser lido. */
  desde(n: number): T[] {
    const parte: T[] = [];
    let bytes = 0;
    for (const linha of this.ler()) {
      if (linha.n <= n) continue;
      bytes += Buffer.byteLength(JSON.stringify(linha));
      if (parte.length === LINHAS_POR_VEZ || (parte.length > 0 && bytes > BYTES_POR_VEZ)) break;
      parte.push(linha);
    }
    return parte;
  }

  private lerLinha(texto: string): T | undefined {
    try {
      const linha = JSON.parse(texto) as T;
      return Number.isSafeInteger(linha.n) && this.serve(linha) ? linha : undefined;
    } catch {
      return undefined;
    }
  }
}

/** Lança quando não dá para saber: `existsSync` diria que não. */
const existe = (caminho: string) => statSync(caminho, { throwIfNoEntry: false }) !== undefined;
