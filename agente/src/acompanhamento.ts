import { setTimeout as esperar } from 'node:timers/promises';
import { comandoDoRegistro } from './aplicacao.ts';
import type { AmbienteDaPublicacao } from './publicacao.ts';

export interface PrazosDoAcompanhamento {
  percepcaoMs: number; // sem reinício, até o observador de arquivos notar a mudança
  desfechoMs: number; // depois de notada, até ela chegar à aplicação
  comReinicioMs: number; // depois do reinício, até a aplicação subir; vale o prazo da receita, se for maior
  acomodacaoMs: number; // por quanto tempo ela precisa responder sem falhar
  intervaloMs: number; // entre uma consulta e outra
  consultaMs: number; // limite de cada pedido à aplicação
}

export interface Relogio {
  agora(): number; // em ms, na hora do sistema, a mesma do registro
  esperar(ms: number): Promise<void>;
}

const PRAZOS: PrazosDoAcompanhamento = {
  percepcaoMs: 20_000, // logo depois de um reinício, o `dotnet watch` leva uns 12 s para começar a observar
  desfechoMs: 90_000, // quando o hot reload não basta, ele recompila e sobe de novo em uns 45 s
  comReinicioMs: 120_000,
  acomodacaoMs: 3000,
  intervaloMs: 1000,
  consultaMs: 10_000,
};

const RELOGIO: Relogio = { agora: () => Date.now(), esperar: (ms) => esperar(ms) };

const REINICIAR = 'sudo systemctl restart api-app';
const LER_ESTADO = 'systemctl show -p ActiveState --value api-app';
const LIMITE_DO_REINICIO_MS = 120_000;
const LIMITE_DO_COMANDO_MS = 15_000;
const LIMITE_DA_LINHA = 2000; // do que as expressões da receita leem: numa linha enorme, uma delas poderia travar o serviço

type Desfecho = 'chegou' | 'caiu' | 'sem-desfecho' | 'desistiu';

/** Diz, pelo registro da aplicação e pelas respostas dela, se o código que está no projeto chegou à tela. */
export class Acompanhamento {
  private readonly ambiente: AmbienteDaPublicacao;
  private readonly prazos: PrazosDoAcompanhamento;
  private readonly relogio: Relogio;
  private readonly sinais?: { percebida: RegExp; aplicada: RegExp; caiu: RegExp }; // sem eles, só o reinício serve

  constructor(ambiente: AmbienteDaPublicacao, prazos: Partial<PrazosDoAcompanhamento> = {}, relogio = RELOGIO) {
    const { sinais, prontidao } = ambiente.receita;
    this.ambiente = ambiente;
    this.prazos = { ...PRAZOS, ...prazos };
    this.prazos.comReinicioMs = Math.max(this.prazos.comReinicioMs, (prontidao?.limiteSegundos ?? 0) * 1000);
    this.relogio = relogio;
    this.sinais = sinais && {
      percebida: new RegExp(sinais.percebida), aplicada: new RegExp(sinais.aplicada), caiu: new RegExp(sinais.caiu),
    };
  }

  /** Para guardar antes de mudar o código e passar a `mudancaChegou`. */
  agora(): number {
    return this.relogio.agora();
  }

  /** Espera a aplicação aplicar sozinha a mudança. Só reinicia se ela não der sinal; se ela cair, desiste na hora. */
  async mudancaChegou(desde: number, outraVersao: string, desistir?: AbortSignal): Promise<boolean> {
    if (!this.sinais) return this.reiniciar(outraVersao, desistir);
    const desfecho = await this.acompanhar(desde, false, desistir);
    return desfecho === 'sem-desfecho' ? this.reiniciar(outraVersao, desistir) : desfecho === 'chegou';
  }

  /**
   * `outraVersao` é o commit de que o projeto acabou de sair, ou em que poderia estar uma compilação em andamento. Quem
   * desiste não espera a aplicação subir, e fica sem saber se ela subiria.
   */
  async reiniciar(outraVersao: string, desistir?: AbortSignal): Promise<boolean> {
    if (desistir?.aborted) return false;
    const desde = await this.trocarProcesso(outraVersao);
    return desde !== undefined && (await this.acompanhar(desde, true, desistir)) === 'chegou';
  }

  /** Reinicia sem esperar a aplicação subir. Devolve a hora em que a antiga já tinha saído, ou `undefined` se falhou. */
  async trocarProcesso(outraVersao: string): Promise<number | undefined> {
    await this.renovarDatas(outraVersao);
    const { codigo } = await this.ambiente.executar(REINICIAR, {
      pasta: this.ambiente.projeto,
      limiteMs: LIMITE_DO_REINICIO_MS,
    });
    // Se o reinício falhou, quem responde pode ser a versão antiga.
    if (codigo !== 0) return undefined;
    // Só depois do reinício, para não ler o encerramento da antiga como uma queda.
    const desde = this.agora();
    // De novo, porque uma compilação da antiga pode ter terminado entre a primeira vez e o encerramento.
    await this.renovarDatas(outraVersao);
    return desde;
  }

  /** Nunca rejeita, e desiste de uma resposta que não vem. */
  responde(): Promise<boolean> {
    return Promise.race([
      this.ambiente.responde().catch(() => false),
      esperar(this.prazos.consultaMs, false, { ref: false }),
    ]);
  }

  /** Desistir corta também a consulta em andamento: com a aplicação travada, cada uma leva segundos. */
  private async acompanhar(desde: number, reiniciada: boolean, desistir?: AbortSignal): Promise<Desfecho> {
    if (!desistir) return this.observar(desde, reiniciada);
    const desistencia = Promise.withResolvers<Desfecho>();
    const aoDesistir = () => desistencia.resolve('desistiu');
    desistir.addEventListener('abort', aoDesistir);
    if (desistir.aborted) aoDesistir();
    try {
      return await Promise.race([this.observar(desde, reiniciada, desistir), desistencia.promise]);
    } finally {
      desistir.removeEventListener('abort', aoDesistir);
    }
  }

  private async observar(desde: number, reiniciada: boolean, desistir?: AbortSignal): Promise<Desfecho> {
    const { percepcaoMs, desfechoMs, comReinicioMs, acomodacaoMs, intervaloMs } = this.prazos;
    let fim = this.agora() + (reiniciada ? comReinicioMs : percepcaoMs);
    let notada = false;
    let aplicadaAntes = -1;
    let respondeDesde: number | undefined;
    for (;;) {
      if (desistir?.aborted) return 'desistiu';
      const { caiu, percebida, aplicada } = await this.lerSinais(desde);
      if (caiu) return 'caiu';
      if (!reiniciada && !notada && percebida >= 0) {
        notada = true;
        fim = this.agora() + desfechoMs;
      }

      // Com vários arquivos, vale o desfecho do último notado. Cada desfecho recomeça a acomodação.
      const chegou = reiniciada ? aplicada >= 0 : notada && aplicada > percebida;
      if (aplicada !== aplicadaAntes) respondeDesde = undefined;
      aplicadaAntes = aplicada;
      if (chegou && (await this.responde())) respondeDesde ??= this.agora();
      else respondeDesde = undefined;

      const agora = this.agora();
      if (respondeDesde !== undefined && agora - respondeDesde >= acomodacaoMs) return 'chegou';
      // Uma acomodação já começada termina, mesmo que passe um pouco do prazo.
      if (agora >= fim && respondeDesde === undefined) return 'sem-desfecho';
      await this.relogio.esperar(intervaloMs);
    }
  }

  /** `percebida` e `aplicada`: a última linha do registro em que cada sinal aparece, ou -1. */
  private async lerSinais(desde: number): Promise<{ caiu: boolean; percebida: number; aplicada: number }> {
    const { sinais } = this;
    if (!sinais) {
      // Sem sinais, basta a aplicação reiniciada responder, a menos que o processo dela já tenha terminado com erro.
      const { saida } = await this.ambiente.executar(LER_ESTADO, { pasta: this.ambiente.projeto, limiteMs: LIMITE_DO_COMANDO_MS });
      return { caiu: saida.trim() === 'failed', percebida: -1, aplicada: 0 };
    }
    const linhas = await this.lerRegistro(desde);
    return {
      caiu: linhas.some((linha) => sinais.caiu.test(linha)),
      percebida: linhas.findLastIndex((linha) => sinais.percebida.test(linha)),
      aplicada: linhas.findLastIndex((linha) => sinais.aplicada.test(linha)),
    };
  }

  private async lerRegistro(desde: number): Promise<string[]> {
    const { saida } = await this.ambiente.executar(
      `${comandoDoRegistro(this.ambiente.receita.apoio)} --since @${(desde / 1000).toFixed(3)} --no-pager -o cat`,
      { pasta: this.ambiente.projeto, limiteMs: LIMITE_DO_COMANDO_MS },
    );
    return saida.split('\n').map((linha) => linha.slice(0, LIMITE_DA_LINHA));
  }

  /**
   * Uma compilação em andamento quando o código muda grava a DLL com data mais nova que a dos arquivos, e a aplicação
   * seguiria na versão antiga mesmo reiniciada.
   */
  private async renovarDatas(outraVersao: string): Promise<void> {
    // `--diff-filter=d` deixa de fora o que não existe na versão atual.
    const { codigo, saida } = await this.ambiente.executar(
      `set -o pipefail; git diff --name-only --no-renames --diff-filter=d -z ${outraVersao} HEAD | xargs -0 -r touch -c --`,
      { pasta: this.ambiente.projeto, limiteMs: LIMITE_DO_COMANDO_MS },
    );
    if (codigo !== 0) console.error('As datas dos arquivos alterados não puderam ser renovadas:', saida);
  }
}
