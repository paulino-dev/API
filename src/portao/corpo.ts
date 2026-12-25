import { eObjeto } from '../json.ts';
import { custoOuMaiorUsd } from './precos.ts';
import { motivoNoCorpo } from './regras.ts';
import { ACRESCIMO_DOS_EUA, semData } from './uso.ts';

/** O pedido conferido, pronto para ir à Anthropic, com o máximo que ele pode custar. */
export interface CorpoPronto {
  corpo: Uint8Array;
  modelo: string;
  emFluxo: boolean;
  entradaUsd: number;
  saidaUsd: number;
  /** A saída pode vir com uma segunda passagem pela entrada, a que resume a conversa no servidor. */
  resume: boolean;
}
export interface Recusa { status: number; tipo: string; motivo: string }

// Cada elemento custa pelo menos uns tokens, e a janela do modelo é de 1 milhão: uma conversa que cabe nela não chega
// perto disto. Acima, um corpo de 32 MB vira centenas de MB de objetos. O que está dentro de textos não conta.
export const MAXIMO_DE_ELEMENTOS = 200_000;

const JANELA = 1_000_000; // https://platform.claude.com/docs/en/models/opus-5-6/overview
const MAIOR_SAIDA = 128_000;
const TOKENS_POR_IMAGEM = 4784; // https://platform.claude.com/docs/en/build-with-claude/vision
const TOKENS_FIXOS = 10_000; // o que a Anthropic acrescenta, como as instruções das ferramentas

const [ASPAS, BARRA, VIRGULA, COLCHETE, CHAVE] = [...'"\\,[{'].map((letra) => letra.charCodeAt(0));

export function prepararCorpo(recebido: Uint8Array, modeloDaSala: string): CorpoPronto | Recusa {
  if (temElementosDemais(recebido)) return { status: 413, tipo: 'request_too_large', motivo: 'O pedido tem elementos demais.' };
  let dados: unknown;
  let texto: string;
  try {
    dados = JSON.parse(new TextDecoder().decode(recebido));
    // Escrito de novo a partir do que foi conferido: uma chave repetida no JSON original poderia dizer outra coisa.
    texto = JSON.stringify(dados); // lança se o aninhamento for fundo demais
  } catch {
    dados = undefined;
  }
  if (!eObjeto(dados)) return { status: 400, tipo: 'invalid_request_error', motivo: 'O corpo não é um objeto JSON.' };
  const motivo = motivoNoCorpo(dados, modeloDaSala);
  if (motivo) return { status: 403, tipo: 'permission_error', motivo };
  const modelo = String(dados.model);
  const corpo = new Uint8Array(Buffer.from(texto!));
  return { corpo, modelo, emFluxo: dados.stream === true, ...custoMaximo(modelo, corpo.length, texto!, dados.max_tokens) };
}

function temElementosDemais(json: Uint8Array): boolean {
  let elementos = 0;
  for (let i = 0; i < json.length; i++) {
    const letra = json[i];
    if (letra === ASPAS) {
      for (i++; i < json.length && json[i] !== ASPAS; i++) if (json[i] === BARRA) i++;
    } else if ((letra === VIRGULA || letra === COLCHETE || letra === CHAVE) && ++elementos > MAXIMO_DE_ELEMENTOS) return true;
  }
  return false;
}

/** Nenhum token tem menos de um byte. O que o corpo só cita, ou traz comprimido, não dá para medir: vale a janela inteira. */
function custoMaximo(modelo: string, bytes: number, texto: string, maxTokens: unknown): Pick<CorpoPronto, 'entradaUsd' | 'saidaUsd' | 'resume'> {
  const tem = (tipo: string) => texto.split(`"type":"${tipo}"`).length - 1; // dentro de um texto, as aspas teriam barra
  const entrada = tem('document') > 0 ? JANELA : Math.min(JANELA, bytes + TOKENS_FIXOS + tem('image') * TOKENS_POR_IMAGEM);
  const saida = typeof maxTokens === 'number' && maxTokens > 0 ? Math.min(maxTokens, MAIOR_SAIDA) : MAIOR_SAIDA;
  const custo = (quantos: number) => ACRESCIMO_DOS_EUA * custoOuMaiorUsd(
    semData(modelo), { entrada: 0, saida: quantos, leituraDeCache: 0, escrita5m: 0, escrita1h: entrada });
  const entradaUsd = custo(0);
  return { entradaUsd, saidaUsd: custo(saida) - entradaUsd, resume: tem('compact_20260112') > 0 };
}
