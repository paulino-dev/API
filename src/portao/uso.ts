import { eObjeto } from '../json.js';
import { custoUsd, maiorCustoUsd, modeloTemPreco, type Uso } from './precos.js';

type Campos = Record<string, unknown>;

const CARACTERES_POR_TOKEN = 3; // na estimativa da saída que a interrupção deixou sem conta
const TEXTOS_DO_DELTA = ['text', 'thinking', 'partial_json', 'content'];
const ACRESCIMO_DOS_EUA = 1.1; // https://platform.claude.com/docs/en/about-claude/pricing

/** A resposta pode trazer a versão datada do modelo que foi pedido, pelo mesmo preço. */
export const semData = (modelo: string) => modelo.replace(/-\d{8}$/, '');

/** Conta uma resposta da Anthropic pelo que ela informa: o último valor de cada campo é o que vale. */
export class ContadorDeUso {
  private modelo: string;
  private readonly usage: Campos = {};
  private saidaConfirmada = 0;
  private saidaEstimada = 0; // em tokens, do que chegou depois da última conta

  constructor(modeloDoPedido: string) {
    this.modelo = modeloDoPedido;
  }

  /** Já se sabe o que a entrada custou. */
  get comecou(): boolean {
    return Object.keys(this.usage).length > 0;
  }

  mensagem({ model, usage }: Campos): void {
    if (typeof model === 'string') this.modelo = model;
    this.juntar(usage);
  }

  evento({ type, message, usage, delta }: Campos): void {
    if (type === 'message_start' && eObjeto(message)) this.mensagem(message);
    else if (type === 'message_delta') {
      this.juntar(usage);
      this.saidaConfirmada = quantos(this.usage.output_tokens);
      this.saidaEstimada = 0;
    } else if (type === 'content_block_delta' && eObjeto(delta)) {
      const textos = TEXTOS_DO_DELTA.map((campo) => delta[campo]).filter((valor) => typeof valor === 'string');
      this.saidaEstimada += textos.join('').length / CARACTERES_POR_TOKEN + quantos(delta.estimated_tokens);
    }
  }

  entradaUsd(): number {
    return this.custoDe({ ...this.usage, output_tokens: 0 });
  }

  /** Até aqui: a resposta que terminou diz a saída, e a da interrompida é estimada. */
  totalUsd(): number {
    const saida = Math.max(quantos(this.usage.output_tokens), this.saidaConfirmada + Math.ceil(this.saidaEstimada));
    const total = this.custoDe({ ...this.usage, output_tokens: saida });
    // Com o resumo da conversa feito no servidor, o total deixa essa passagem de fora; a lista traz todas.
    const { iterations } = this.usage;
    const passagens = Array.isArray(iterations) ? iterations.filter(eObjeto) : [];
    return Math.max(total, passagens.reduce((soma, passagem) => soma + this.custoDe(passagem), 0));
  }

  private juntar(usage: unknown): void {
    if (!eObjeto(usage)) return;
    for (const [campo, valor] of Object.entries(usage)) if (valor !== null) this.usage[campo] = valor;
  }

  private custoDe(usage: Campos): number {
    const uso = lerUso(usage);
    const modelo = semData(typeof usage.model === 'string' ? usage.model : this.modelo);
    const custo = modeloTemPreco(modelo) ? custoUsd(modelo, uso) : maiorCustoUsd(uso);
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
