import { eObjeto } from '../json.ts';
import { custoOuMaiorUsd } from './precos.ts';
import { motivoNoCorpo } from './regras.ts';
import { ACRESCIMO_DOS_EUA, semData } from './uso.ts';

/** O pedido conferido, pronto para ir à Anthropic, com o que ele pode custar, em tokens. */
export interface CorpoPronto {
  corpo: Uint8Array;
  modelo: string;
  emFluxo: boolean;
  entradaMaxima: number;
  entradaProvavel: number;
  maiorSaida: number;
}
export interface Recusa { status: number; tipo: string; motivo: string }

// Cada elemento custa pelo menos uns tokens, e a janela do modelo é de 1 milhão: uma conversa que cabe nela não chega
// perto disto. Acima, um corpo de 32 MB vira centenas de MB de objetos. O que está dentro de textos não conta.
export const MAXIMO_DE_ELEMENTOS = 200_000;

const JANELA = 1_000_000; // https://platform.claude.com/docs/en/models/opus-5-6/overview
const MAIOR_SAIDA = 128_000;
const TOKENS_POR_IMAGEM = 4784; // https://platform.claude.com/docs/en/build-with-claude/vision
const BYTES_POR_TOKEN = 2.5; // o mais comum; no pior caso é 1
const TOKENS_FIXOS = 10_000; // o que a Anthropic acrescenta, como as instruções das ferramentas

const [ASPAS, BARRA, VIRGULA, COLCHETE, CHAVE] = [...'"\\,[{'].map((letra) => letra.charCodeAt(0));

export function prepararCorpo(recebido: Uint8Array, modeloDaSala: string): CorpoPronto | Recusa {
  if (temElementosDemais(recebido)) return { status: 413, tipo: 'request_too_large', motivo: 'O pedido tem elementos demais.' };
  let dados: unknown;
  let texto: string;
  try {
    // Sem o rigor, cada byte inválido viraria três.
    dados = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(recebido));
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
  return { corpo, modelo, emFluxo: dados.stream === true, ...medir(dados, corpo.length, texto!) };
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

function medir(dados: Record<string, unknown>, bytes: number, texto: string): Pick<CorpoPronto, 'entradaMaxima' | 'entradaProvavel' | 'maiorSaida'> {
  const { max_tokens: pedida } = dados;
  const imagens = medirImagens(dados);
  const visuais = imagens.quantas * TOKENS_POR_IMAGEM;
  // Nenhum token tem menos de um byte. O que o corpo só cita, ou traz comprimido, não dá para medir: vale a janela inteira.
  const temDocumento = texto.includes('"type":"document"'); // dentro de um texto, as aspas teriam barra
  return {
    entradaMaxima: temDocumento ? JANELA : Math.min(JANELA, bytes + TOKENS_FIXOS + visuais),
    entradaProvavel: Math.min(JANELA, Math.ceil((bytes - imagens.bytes) / BYTES_POR_TOKEN) + visuais),
    maiorSaida: typeof pedida === 'number' && pedida > 0 ? Math.min(pedida, MAIOR_SAIDA) : MAIOR_SAIDA,
  };
}

function medirImagens(dados: unknown): { quantas: number; bytes: number } {
  const total = { quantas: 0, bytes: 0 };
  const porVer = [dados];
  while (porVer.length > 0) {
    const valor = porVer.pop();
    if (Array.isArray(valor)) for (const item of valor) porVer.push(item);
    else if (eObjeto(valor)) {
      if (valor.type === 'image') {
        total.quantas++;
        if (eObjeto(valor.source) && typeof valor.source.data === 'string') total.bytes += valor.source.data.length;
      } else for (const item of Object.values(valor)) if (typeof item === 'object') porVer.push(item);
    }
  }
  return total;
}

/** Com tudo pelo preço mais alto: a escrita de cache de 1 hora e a região mais cara. */
export function custoMaximoUsd(modelo: string, entrada: number, saida: number): number {
  return ACRESCIMO_DOS_EUA * custoOuMaiorUsd(
    semData(modelo), { entrada: 0, saida, leituraDeCache: 0, escrita5m: 0, escrita1h: entrada });
}

export function custoProvavelUsd(modelo: string, entrada: number, saida: number): number {
  return custoOuMaiorUsd(semData(modelo), { entrada, saida, leituraDeCache: 0, escrita5m: 0, escrita1h: 0 });
}
