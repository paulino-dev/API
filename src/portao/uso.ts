import { eObjeto } from '../json.ts';
import { custoOuMaiorUsd, modeloTemPreco, type Uso } from './precos.ts';

type Campos = Record<string, unknown>;

const CARACTERES_POR_TOKEN = 3; // na estimativa da saída que a interrupção deixou sem conta
// Folgada: em seis pensamentos medidos no Opus 5.6, em 25/12/2026, foram de 140 a 185. O modo rápido, que o portão
// recusa, chega a 2,5 vezes a velocidade comum: https://platform.claude.com/docs/en/build-with-claude/fast-mode
const TOKENS_POR_SEGUNDO = 300;
const TEXTOS_DO_DELTA = ['text', 'thinking', 'partial_json', 'content'];
export const ACRESCIMO_DOS_EUA = 1.1; // https://platform.claude.com/docs/en/about-claude/pricing

/** A resposta pode trazer a versão datada do modelo que foi pedido, pelo mesmo preço. */
export const semData = (modelo: string) => modelo.replace(/-\d{8}$/, '');

/**
 * Conta uma resposta da Anthropic pelo que ela informa: o último valor de cada campo é o que vale. O que foi gerado e
 * ainda não foi informado, como o parâmetro de ferramenta que só chega pronto, é estimado pelo tempo.
 */
export class ContadorDeUso {
  private modelo: string;
  private readonly maiorSaida: number; // em tokens
  private readonly agora: () => number; // em ms
  private readonly usage: Campos = {};
  private saidaConfirmada = 0;
  private saidaEstimada = 0; // em tokens, do que chegou depois da última conta
  private pensamento?: { contado: number; mostrado: number }; // em tokens, do bloco aberto
  private desde?: number; // quando se soube pela última vez o que já foi gerado; sem valor, não há nada por saber

  // Sem declarar os campos aqui dentro: este módulo também roda no trabalhador, onde o Node só apaga os tipos.
  constructor(modeloDoPedido: string, maiorSaida = Infinity, agora = () => performance.now()) {
    this.modelo = modeloDoPedido;
    this.maiorSaida = maiorSaida;
    this.agora = agora;
  }

  /** Já se sabe o que a entrada custou. */
  get comecou(): boolean {
    return Object.keys(this.usage).length > 0;
  }

  /** Daqui em diante a saída está sendo gerada, sem que nada a mostre. */
  marcar(): void {
    this.desde = this.agora();
  }

  /** A resposta inteira, ou o começo dela. */
  mensagem({ model, usage }: Campos): void {
    if (typeof model === 'string') this.modelo = model;
    this.juntar(usage);
    this.desde = undefined;
  }

  evento({ type, message, usage, delta, content_block: bloco }: Campos): void {
    if (type === 'message_start' && eObjeto(message)) {
      this.mensagem(message);
      this.marcar();
    } else if (type === 'message_delta') {
      this.juntar(usage);
      this.saidaConfirmada = quantos(this.usage.output_tokens);
      this.saidaEstimada = 0;
      this.pensamento = undefined;
      this.desde = undefined;
    } else if (type === 'content_block_start') {
      const tipo = eObjeto(bloco) ? bloco.type : undefined;
      if (tipo === 'redacted_thinking') this.saidaEstimada += this.porSaber(); // chega inteiro, depois de gerado
      if (tipo === 'thinking') this.pensamento = { contado: 0, mostrado: 0 };
      this.marcar();
    } else if (type === 'content_block_stop') {
      if (this.pensamento) {
        this.saidaEstimada += this.doBloco();
        this.pensamento = undefined;
      }
      this.marcar();
    } else if (type === 'content_block_delta' && eObjeto(delta)) this.delta(delta);
  }

  private delta(delta: Campos): void {
    const estimados = quantos(delta.estimated_tokens);
    const textos = TEXTOS_DO_DELTA.map((campo) => delta[campo]).filter((valor) => typeof valor === 'string');
    const mostrados = textos.join('').length / CARACTERES_POR_TOKEN;
    if (this.pensamento) {
      this.pensamento.contado += estimados;
      this.pensamento.mostrado += mostrados;
      if (estimados > 0) this.marcar(); // o texto é só um resumo do que foi gerado
    } else {
      this.saidaEstimada += mostrados + estimados;
      if (mostrados + estimados > 0) this.marcar();
    }
  }

  entradaUsd(): number {
    return this.custoDe({ ...this.usage, output_tokens: 0 });
  }

  /** Em tokens: a resposta que terminou diz a saída, e a da interrompida é estimada. */
  saida(): number {
    const estimada = this.saidaConfirmada + Math.ceil(this.saidaEstimada + this.doBloco());
    return Math.max(quantos(this.usage.output_tokens), Math.min(estimada, this.maiorSaida));
  }

  /** Até aqui. */
  totalUsd(): number {
    const total = this.custoDe({ ...this.usage, output_tokens: this.saida() });
    // Com o resumo da conversa feito no servidor, o total deixa essa passagem de fora; a lista traz todas.
    const { iterations } = this.usage;
    const passagens = Array.isArray(iterations) ? iterations.filter(eObjeto) : [];
    return Math.max(total, passagens.reduce((soma, passagem) => soma + this.custoDe(passagem), 0));
  }

  private porSaber(): number {
    return this.desde === undefined ? 0 : ((this.agora() - this.desde) / 1000) * TOKENS_POR_SEGUNDO;
  }

  /** O que falta somar do bloco aberto. A estimativa do pensamento chega atrasada, e o texto dele é só um resumo. */
  private doBloco(): number {
    const { contado, mostrado } = this.pensamento ?? { contado: 0, mostrado: 0 };
    return Math.max(contado + this.porSaber(), mostrado);
  }

  private juntar(usage: unknown): void {
    if (!eObjeto(usage)) return;
    for (const [campo, valor] of Object.entries(usage)) if (valor !== null) this.usage[campo] = valor;
  }

  private custoDe(usage: Campos): number {
    const modelo = semData(typeof usage.model === 'string' ? usage.model : this.modelo);
    const custo = custoOuMaiorUsd(modelo, lerUso(usage));
    return this.usage.inference_geo === 'us' ? custo * ACRESCIMO_DOS_EUA : custo;
  }

  /** O modelo que não está na tabela de preços, se for o caso. */
  modeloSemPreco(): string | undefined {
    return modeloTemPreco(semData(this.modelo)) ? undefined : this.modelo;
  }
}

function lerUso(usage: Campos): Uso {
  const escrita = eObjeto(usage.cache_creation) ? usage.cache_creation : {};
  const escrita1h = quantos(escrita.ephemeral_1h_input_tokens);
  return {
    entrada: quantos(usage.input_tokens),
    saida: quantos(usage.output_tokens),
    leituraDeCache: quantos(usage.cache_read_input_tokens),
    escrita5m: Math.max(quantos(usage.cache_creation_input_tokens) - escrita1h, quantos(escrita.ephemeral_5m_input_tokens)),
    escrita1h,
  };
}

const quantos = (valor: unknown) => (typeof valor === 'number' && Number.isFinite(valor) && valor > 0 ? valor : 0);
