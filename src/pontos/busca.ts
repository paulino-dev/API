import { LIMITES_DOS_PONTOS as LIMITES } from '../../agente/src/pontos.ts';
import type { OperacaoDePonto, TelaDaMudanca } from '../../agente/src/protocolo.ts';
import type { ClienteDoAgente } from '../chat/cliente-do-agente.js';
import { BuscaNaSala, registrarMotivos, type OpcoesDaBusca } from '../salas/busca-na-sala.js';
import { resumirFalha } from '../salas/configuracao-da-sala.js';
import { limparMudanca, motivoDaRecusa, type TelaGuardada } from './filtro.js';
import { apagarImagens, guardarImagem, limparPasta } from './imagens.js';
import type { Pontos } from './pontos.js';

type Cliente = Pick<ClienteDoAgente, 'pontos' | 'imagem'>;

export interface DependenciasDaBuscaDePontos extends OpcoesDaBusca<Cliente> {
  pontos: Pick<Pontos, 'receber' | 'recebidas' | 'segredosDa'>;
  pastaDeDados: string;
  aoAplicar: (salaId: string) => void; // a lista pode ter mudado
}

const TENTATIVAS_DAS_IMAGENS = 5;

/** Traz para o banco as mudanças e os pontos das salas, com as imagens. */
export class BuscaDePontos extends BuscaNaSala<Cliente> {
  // As tentativas seguidas em que faltou uma imagem. Por sala: o número da mudança quem escolhe é a VM.
  private readonly falhas = new Map<string, number>();

  constructor(private readonly d: DependenciasDaBuscaDePontos) {
    super(d, {
      falhou: 'Os pontos da sala %s não puderam ser buscados: %s',
      perdeu: 'Sala %s: a última busca de pontos falhou, e não há mais ligação com o agente: pode haver pontos perdidos.',
      atrasou: 'Os últimos pontos da sala %s não chegaram em %d s.',
    });
  }

  override esquecer(salaId: string): void {
    super.esquecer(salaId);
    this.falhas.delete(salaId);
  }

  protected async trazerParte(salaId: string, cliente: Cliente, desistir: AbortSignal, pressa?: AbortSignal): Promise<boolean> {
    const { pontos, pastaDeDados } = this.d;
    const recebidas = await pontos.recebidas(salaId);
    if (!recebidas) return false;
    const operacoes = await cliente.pontos(recebidas.ultima, desistir);
    if (operacoes.length === 0) return false;
    const segredos = await pontos.segredosDa(salaId);
    const conhecidas = new Set(recebidas.mudancas);
    let vagas = LIMITES.mudancasComImagem - (await limparPasta(pastaDeDados, salaId, conhecidas));
    const prontas: OperacaoDePonto[] = [];
    let falha: { erro: unknown; mudanca: number } | undefined;
    for (const operacao of operacoes) {
      // A que será recusada não pode trocar as imagens da que já existe com o mesmo número.
      if (motivoDaRecusa(operacao, segredos) || operacao.tipo !== 'mudanca' || conhecidas.has(operacao.numero)) {
        prontas.push(operacao);
        continue;
      }
      const { numero } = operacao;
      const { telas, adiar } = await this.trazerImagens(salaId, numero, limparMudanca(operacao, segredos).telas, { cliente, cabe: vagas > 0, desistir, pressa });
      if (adiar) {
        falha = { erro: adiar.erro, mudanca: numero }; // ela e as seguintes ficam para a próxima vez: a ordem importa
        break;
      }
      if (telas.some((tela) => tela && (tela.antes || tela.depois))) vagas--;
      conhecidas.add(numero);
      // Só até onde a VM mandou, para cada uma continuar na sua posição.
      prontas.push(Array.isArray(operacao.telas) ? { ...operacao, telas: telas.slice(0, operacao.telas.length) as TelaDaMudanca[] } : operacao);
    }
    try {
      // Mesmo depois de desistir: o que já veio inteiro pode não ter outra chance.
      if (prontas.length > 0) await this.aplicar(salaId, prontas);
    } finally {
      if (falha) await apagarImagens(pastaDeDados, salaId, falha.mudanca); // a VM pode mandá-la de novo com outro número
    }
    if (falha) throw falha.erro;
    return true;
  }

  private async aplicar(salaId: string, operacoes: OperacaoDePonto[]): Promise<void> {
    const { recusadas, incompletas } = await this.d.pontos.receber(salaId, operacoes);
    registrarMotivos(salaId, 'operações de pontos recusadas', recusadas);
    registrarMotivos(salaId, 'partes de mudanças deixadas de fora', incompletas);
    this.avisar(salaId);
  }

  /**
   * As telas, dizendo de quais há imagem guardada aqui, com `null` no lugar das que não servem. Uma falha adia a mudança, menos na
   * pressa ou depois de várias seguidas: aí vale mais não perder os pontos que vêm depois dela.
   */
  private async trazerImagens(
    salaId: string, mudanca: number, telas: TelaGuardada[],
    { cliente, cabe, desistir, pressa }: { cliente: Cliente; cabe: boolean; desistir: AbortSignal; pressa?: AbortSignal },
  ): Promise<{ telas: (TelaDaMudanca | null)[]; adiar?: { erro: unknown } }> {
    const trazidas: (TelaDaMudanca | null)[] = Array.from({ length: LIMITES.telas }, () => null);
    const sinal = pressa ? AbortSignal.any([desistir, pressa]) : desistir;
    let falhou: { erro: unknown } | undefined;
    for (const { posicao, ...tela } of telas) {
      const nova = { ...tela, antes: false, depois: false };
      trazidas[posicao] = nova;
      for (const momento of ['antes', 'depois'] as const) {
        if (!cabe || !tela[momento]) continue;
        try {
          const imagem = await cliente.imagem(mudanca, posicao, momento, sinal);
          if (imagem) nova[momento] = await guardarImagem(this.d.pastaDeDados, salaId, { mudanca, tela: posicao, momento }, imagem);
        } catch (erro) {
          if (!pressa && desistir.aborted) return { telas: trazidas, adiar: { erro } };
          if (!falhou) this.falhas.set(salaId, (this.falhas.get(salaId) ?? 0) + 1);
          falhou ??= { erro };
          if (!pressa && this.falhas.get(salaId)! < TENTATIVAS_DAS_IMAGENS) return { telas: trazidas, adiar: falhou };
        }
      }
    }
    if (falhou) console.error('Sala %s: uma mudança ficou sem parte das imagens: %s', salaId, resumirFalha(falhou.erro));
    else if (cabe && telas.some(({ antes, depois }) => antes || depois)) this.falhas.delete(salaId);
    return { telas: trazidas };
  }

  private avisar(salaId: string): void {
    try {
      this.d.aoAplicar(salaId);
    } catch (erro) {
      console.error('Sala %s: as telas não puderam ser avisadas dos pontos: %s', salaId, (erro as Error).message);
    }
  }
}
