import { eObjeto } from '../json.js';
import type { Cifra } from '../seguranca/cifra.js';
import { ErroDeProjeto } from './erro.js';

/** Por nome, o valor cifrado: como estão no banco. */
export type SegredosCifrados = Record<string, string>;

const FORMATO_DO_NOME = /^[A-Z_][A-Z0-9_]*$/;
const LIMITE_DO_NOME = 100;
// Mudariam o funcionamento do shell ou dos programas da sala, e não só o da aplicação.
const NOMES_DO_SISTEMA = /^(?:HOME|PATH|SHELL|USER|IFS|ENV|_+|E?UID|PPID|BASH.*|LD_.*)$/;
const MAXIMO = 20;
const LIMITE_DO_VALOR_EM_BYTES = 4096;
const INVALIDO = /(?!\t)\p{Cc}|\p{Cs}/u; // o systemd ignoraria a variável

const recusa = (mensagem: string) => new ErroDeProjeto(mensagem, 'segredosDeTeste');

/** Os guardados com as mudanças pedidas: valor novo; vazio, que mantém o que existe; ou `null`, que tira. As mensagens só citam o nome. */
export function mudarSegredos(guardados: SegredosCifrados, mudancas: unknown, cifra: Cifra): SegredosCifrados {
  if (!eObjeto(mudancas)) throw recusa('Os segredos de teste são inválidos.');
  const novos = new Map(Object.entries(guardados));
  for (const [nome, valor] of Object.entries(mudancas)) {
    if (!FORMATO_DO_NOME.test(nome) || nome.length > LIMITE_DO_NOME) {
      throw recusa(`Nos nomes, use letras maiúsculas sem acento, números e "_", sem começar por número, até ${LIMITE_DO_NOME} caracteres.`);
    }
    if (NOMES_DO_SISTEMA.test(nome)) throw recusa(`${nome}: este nome é do sistema da sala. Use outro.`);
    if (valor === null) novos.delete(nome);
    else if (valor === '') {
      if (!novos.has(nome)) throw recusa(`${nome}: informe o valor.`);
    } else novos.set(nome, cifra.cifrar(exigirValor(nome, valor)));
  }
  if (novos.size > MAXIMO) throw recusa(`Um projeto pode ter até ${MAXIMO} segredos de teste.`);
  return Object.fromEntries(novos);
}

function exigirValor(nome: string, valor: unknown): string {
  if (typeof valor !== 'string') throw recusa(`${nome}: o valor precisa ser um texto.`);
  if (Buffer.byteLength(valor) > LIMITE_DO_VALOR_EM_BYTES) throw recusa(`${nome}: o valor passa de 4 KB.`);
  if (INVALIDO.test(valor)) throw recusa(`${nome}: o valor não pode ter quebra de linha nem outros caracteres de controle.`);
  return valor;
}

export function nomesDosSegredos(cifrados: SegredosCifrados): string[] {
  return Object.keys(cifrados).sort();
}

/** Por nome, os valores. Lança se algum não puder ser lido: sem ele, ninguém saberia o que procurar no que sai da sala. */
export function abrirSegredos(projetoId: string, cifrados: SegredosCifrados, cifra: Cifra): Record<string, string> {
  const ilegiveis: string[] = [];
  const pares = nomesDosSegredos(cifrados).flatMap((nome) => {
    try {
      return [[nome, cifra.decifrar(cifrados[nome]!)]];
    } catch {
      ilegiveis.push(nome);
      return [];
    }
  });
  if (ilegiveis.length > 0) {
    console.warn(`Aviso: no projeto "${projetoId}", não foi possível decifrar: ${ilegiveis.join(', ')}. Cadastre de novo o valor.`);
    throw new ErroDeProjeto(`Um segredo de teste do projeto não pôde ser lido. Cadastre de novo, em Administração, o valor de: ${ilegiveis.join(', ')}.`);
  }
  return Object.fromEntries(pares);
}
