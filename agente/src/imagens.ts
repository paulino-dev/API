import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Captura } from './captura.ts';
import { LIMITES_DOS_PONTOS, type Pontos } from './pontos.ts';
import { noPrazo } from './prazo.ts';
import type { TelaDaMudanca } from './protocolo.ts';
import { criarFiltro } from './segredos.ts';

export type Momento = 'antes' | 'depois';
export type TelaPedida = Pick<TelaDaMudanca, 'caminho' | 'largura'>;

export interface OpcoesDasImagens {
  pasta: string;
  captura: Captura;
  pontos: Pick<Pontos, 'conferirTela' | 'mudancas' | 'pedido' | 'proximaMudanca' | 'publicada'>;
  segredos: string[]; // nunca aparecem no log
}

/** Uma publicação em andamento. `antes` falta se não há o que capturar. */
export interface MudancaEmAndamento {
  antes?: (desistir: AbortSignal) => Promise<void>;
  /** Com a mudança já na tela do cliente. Nunca lança; devolve o número dela, ou nada se não pôde ser guardada. */
  terminar(commit: string, resumo: string): Promise<number | undefined>;
}

const LIMITE_DA_CAPTURA_MS = 45_000; // das telas de um momento, juntas

/** As mudanças publicadas, com as telas antes e depois de cada uma. Uma captura que falha só deixa a mudança sem a imagem. */
export class Imagens {
  private readonly opcoes: OpcoesDasImagens;
  private readonly pasta: string;
  private readonly limpar: (texto: string) => string;
  private parada = new AbortController(); // das que estão em andamento

  constructor(opcoes: OpcoesDasImagens) {
    this.opcoes = opcoes;
    this.pasta = join(opcoes.pasta, 'imagens');
    this.limpar = criarFiltro(opcoes.segredos);
  }

  /** Devolve as telas como vão para `comecar`. Lança, com o motivo para o agente, se não servirem. */
  conferir(telas: TelaPedida[]): TelaPedida[] {
    if (telas.length > LIMITES_DOS_PONTOS.telas) throw new Error(`Informe no máximo ${LIMITES_DOS_PONTOS.telas} telas, as que mais mudam.`);
    return telas.map(({ caminho, largura }) => ({ caminho: this.opcoes.pontos.conferirTela(caminho), largura }));
  }

  comecar(telas: TelaPedida[]): MudancaEmAndamento {
    const { signal } = this.parada;
    const pedido = this.opcoes.pontos.pedido; // até o fim, o cliente pode ter feito outro
    const fotos = { antes: [] as (Buffer | undefined)[], depois: [] as (Buffer | undefined)[] };
    const capturar = telas.length > 0 && this.cabemMais();
    return {
      ...(capturar && {
        antes: (desistir) => noPrazo((acabou) => this.fotografar(telas, fotos.antes, acabou), LIMITE_DA_CAPTURA_MS, AbortSignal.any([desistir, signal])),
      }),
      terminar: async (commit, resumo) => {
        try {
          if (capturar) await noPrazo((acabou) => this.fotografar(telas, fotos.depois, acabou), LIMITE_DA_CAPTURA_MS, signal);
          const numero = this.opcoes.pontos.proximaMudanca;
          return this.opcoes.pontos.publicada({
            commit, resumo, pedido: pedido?.texto ?? '', ...(pedido?.autor && { pedidoDe: pedido.autor }),
            telas: telas.map(({ caminho, largura }, i) => ({
              caminho, largura, antes: this.gravar(numero, i, 'antes', fotos.antes[i]), depois: this.gravar(numero, i, 'depois', fotos.depois[i]),
            })),
          });
        } catch (erro) {
          this.registrarFalha('A mudança publicada não pôde ser guardada:', erro);
          return undefined;
        }
      },
    };
  }

  /** As mudanças em andamento ficam com as imagens que já têm. */
  desistir(): void {
    this.parada.abort();
    this.parada = new AbortController();
  }

  ler(mudanca: number, tela: number, momento: Momento): Buffer | undefined {
    // Pelo que foi guardado: o arquivo pode ser de uma mudança com o mesmo número que não chegou a ser guardada.
    if (!this.opcoes.pontos.mudancas.find(({ numero }) => numero === mudanca)?.telas[tela]?.[momento]) return undefined;
    try {
      return readFileSync(this.caminho(mudanca, tela, momento));
    } catch (erro) {
      this.registrarFalha('Uma imagem não pôde ser lida:', erro);
      return undefined;
    }
  }

  private cabemMais(): boolean {
    try {
      const comImagem = this.opcoes.pontos.mudancas.filter(({ telas }) => telas.some(({ antes, depois }) => antes || depois));
      return comImagem.length < LIMITES_DOS_PONTOS.mudancasComImagem;
    } catch {
      return false; // sem ler as mudanças, a nova também não poderá ser guardada
    }
  }

  /** Uma por vez, em `fotos`. O que chega depois de `acabou` não vale: a aplicação já pode estar em outra versão. */
  private async fotografar(telas: TelaPedida[], fotos: (Buffer | undefined)[], acabou: AbortSignal): Promise<void> {
    for (const [i, { caminho, largura }] of telas.entries()) {
      if (acabou.aborted) return;
      try {
        const imagem = await this.opcoes.captura.tela(caminho, largura, { fiel: true });
        if (acabou.aborted) return;
        if (imagem.length > LIMITES_DOS_PONTOS.bytesDaImagem) throw new Error('a imagem passa de 5 MB.');
        fotos[i] = imagem;
      } catch (erro) {
        this.registrarFalha('Uma tela da mudança ficou sem imagem:', erro);
      }
    }
  }

  private gravar(mudanca: number, tela: number, momento: Momento, imagem: Buffer | undefined): boolean {
    if (!imagem) return false;
    try {
      mkdirSync(this.pasta, { recursive: true });
      writeFileSync(this.caminho(mudanca, tela, momento), imagem);
      return true;
    } catch (erro) {
      this.registrarFalha('Uma imagem não pôde ser gravada:', erro);
      return false;
    }
  }

  private caminho(mudanca: number, tela: number, momento: Momento): string {
    return join(this.pasta, `${mudanca}-${tela}-${momento}.png`);
  }

  private registrarFalha(contexto: string, erro: unknown): void {
    console.error(contexto, this.limpar(erro instanceof Error ? erro.message : String(erro)));
  }
}
