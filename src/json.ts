import { readFileSync } from 'node:fs';

export function eObjeto(valor: unknown): valor is Record<string, unknown> {
  return typeof valor === 'object' && valor !== null && !Array.isArray(valor);
}

// `arquivo` completa as mensagens de erro, por exemplo "do projeto".
export function lerObjetoJson(caminho: string, arquivo: string): Record<string, unknown> {
  let texto: string;
  try {
    texto = readFileSync(caminho, 'utf8');
  } catch (erro) {
    throw new Error(`Não foi possível ler o arquivo ${arquivo}: ${caminho}`, { cause: erro });
  }
  let dados: unknown;
  try {
    dados = JSON.parse(texto);
  } catch (erro) {
    throw new Error(`O arquivo ${arquivo} não é um JSON válido: ${caminho}`, { cause: erro });
  }
  if (!eObjeto(dados)) throw new Error(`O arquivo ${arquivo} deve conter um objeto JSON: ${caminho}`);
  return dados;
}
