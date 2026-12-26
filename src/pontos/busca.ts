import { LIMITES_DOS_PONTOS as LIMITES } from '../../agente/src/pontos.ts';
import type { OperacaoDePonto, TelaDaMudanca } from '../../agente/src/protocolo.ts';
import type { ClienteDoAgente } from '../chat/cliente-do-agente.js';
import { BuscaNaSala, registrarRecusadas, type OpcoesDaBusca } from '../salas/busca-na-sala.js';
import { motivoDaRecusa } from './filtro.js';
import { guardarImagem } from './imagens.js';
import type { Pontos } from './pontos.js';

type Cliente = Pick<ClienteDoAgente, 'pontos' | 'imagem'>;

export interface DependenciasDaBuscaDePontos extends OpcoesDaBusca<Cliente> {
  pontos: Pick<Pontos, 'receber' | 'recebidas'>;
  pastaDeDados: string;
  aoAplicar: (salaId: string) => void; // a lista pode ter mudado
}

/** Traz para o banco as mudanças e os pontos das salas, com as imagens. */
export class BuscaDePontos extends BuscaNaSala<Cliente> {
  constructor(private readonly d: DependenciasDaBuscaDePontos) {
    super(d, {
      falhou: 'Os pontos da sala %s não puderam ser buscados: %s',
      perdeu: 'Sala %s: a última busca de pontos falhou, e não há mais ligação com o agente: pode haver pontos perdidos.',
      atrasou: 'Os últimos pontos da sala %s não chegaram em %d s.',
    });
  }

  protected async trazerParte(salaId: string, cliente: Cliente, desistir: AbortSignal): Promise<boolean> {
    const recebidas = await this.d.pontos.recebidas(salaId);
    if (!recebidas) return false;
    const operacoes = await cliente.pontos(recebidas.ultima, desistir);
    if (operacoes.length === 0) return false;
    const conhecidas = new Set(recebidas.mudancas);
    let vagas = LIMITES.mudancasComImagem - recebidas.comImagem;
    const prontas: OperacaoDePonto[] = [];
    let falha: { erro: unknown } | undefined;
    for (const operacao of operacoes) {
      // A que será recusada não pode trocar as imagens da que já existe com o mesmo número.
      if (motivoDaRecusa(operacao, []) || operacao.tipo !== 'mudanca' || conhecidas.has(operacao.numero)) {
        prontas.push(operacao);
        continue;
      }
      try {
        const telas = await this.trazerImagens(salaId, operacao, cliente, vagas > 0, desistir);
        if (telas.some(({ antes, depois }) => antes || depois)) vagas--;
        conhecidas.add(operacao.numero);
        prontas.push({ ...operacao, telas });
      } catch (erro) {
        falha = { erro }; // ela e as seguintes ficam para a próxima vez: a ordem importa
        break;
      }
    }
    // Mesmo depois de desistir: o que já veio inteiro pode não ter outra chance.
    if (prontas.length > 0) {
      const { recusadas } = await this.d.pontos.receber(salaId, prontas);
      registrarRecusadas(salaId, 'operações de pontos', recusadas);
      this.avisar(salaId);
    }
    if (falha) throw falha.erro;
    return true;
  }

  /** As telas, dizendo de quais há imagem guardada aqui. Lança se uma delas puder vir depois. */
  private async trazerImagens(
    salaId: string, { numero, telas }: { numero: number; telas: TelaDaMudanca[] }, cliente: Cliente, cabe: boolean, desistir: AbortSignal,
  ): Promise<TelaDaMudanca[]> {
    const trazidas: TelaDaMudanca[] = [];
    for (const [i, tela] of telas.entries()) {
      const nova = { ...tela, antes: false, depois: false };
      for (const momento of ['antes', 'depois'] as const) {
        const imagem = cabe && tela[momento] ? await cliente.imagem(numero, i, momento, desistir) : undefined;
        if (imagem) nova[momento] = await guardarImagem(this.d.pastaDeDados, salaId, { mudanca: numero, tela: i, momento }, imagem);
      }
      trazidas.push(nova);
    }
    return trazidas;
  }

  private avisar(salaId: string): void {
    try {
      this.d.aoAplicar(salaId);
    } catch (erro) {
      console.error('Sala %s: as telas não puderam ser avisadas dos pontos: %s', salaId, (erro as Error).message);
    }
  }
}
