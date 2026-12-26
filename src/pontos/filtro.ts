import { LIMITES_DOS_PONTOS as LIMITES } from '../../agente/src/pontos.ts';
import { eCaminhoDaAplicacao } from '../../agente/src/rotas.ts';
import type { TelaDaMudanca } from '../../agente/src/protocolo.ts';
import { eNumero, problemaDoTexto, trazChaveOuSegredo } from '../conhecimento/filtro.js';
import { eObjeto } from '../json.js';

const MAIOR_NUMERO = 10_000; // de mudança ou de ponto: a VM não pode encher o banco, nem gastar os números que a tela usa
const MAXIMO_DE_LIGADAS = 200;
const LIMITE_DO_NOME = 200;
const LIMITE_DO_PEDIDO = 8000; // o de uma mensagem do chat
const FORMATO_DO_COMMIT = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;

type Campos = Record<string, unknown>;
type Problema = string | undefined;

export const eNumeroDaSala = (valor: unknown): valor is number => eNumero(valor) && valor <= MAIOR_NUMERO;

/** `posicao`: a dela na VM, que também dá nome às imagens. As que não servem saem da lista, e as outras não mudam de lugar. */
export type TelaGuardada = TelaDaMudanca & { posicao: number };
export interface MudancaLimpa { resumo: string; pedido: string; pedidoDe?: string; telas: TelaGuardada[]; motivos: string[] }

/**
 * Por que a operação não pode ser aplicada. Ela vem de uma VM: pode ter qualquer forma. O motivo nunca repete o que ela traz.
 * De uma mudança, só o número e o commit a impedem de entrar: sem ela, não se saberia que foi desfeita.
 */
export function motivoDaRecusa(operacao: unknown, segredos: string[]): Problema {
  if (!eObjeto(operacao)) return 'A operação não é um objeto.';
  if (!eNumero(operacao.n)) return 'O número da operação é inválido.';
  const { tipo, numero, conteudo } = operacao;
  if (tipo === 'desfeita') return problemaDoCommit(operacao.commit);
  if (!['mudanca', 'registrar', 'alterar', 'remover'].includes(tipo as string)) return 'O tipo da operação é desconhecido.';
  if (!eNumeroDaSala(numero)) return 'O número da mudança ou do ponto é inválido.';
  if (tipo === 'remover') return undefined;
  if (tipo === 'mudanca') return problemaDoCommit(operacao.commit);
  if (!eObjeto(conteudo)) return 'O ponto veio sem conteúdo.';
  return tipo === 'registrar' ? problemaDoPonto(conteudo, numero, segredos) : problemaDaAlteracao(conteudo, segredos);
}

const COM_SEGREDO = 'traz algo que parece uma chave de acesso ou uma senha.';

/** De um ponto já guardado: um segredo pode ter sido cadastrado depois. */
export function problemaDosTextos(textos: (string | null)[], segredos: string[]): Problema {
  return textos.some((texto) => texto && trazChaveOuSegredo(texto, segredos)) ? `O texto deste ponto ${COM_SEGREDO}` : undefined;
}

/** Também para o que o cliente edita: por isso a mensagem serve para a tela. */
export function problemaDoTitulo(titulo: unknown, segredos: string[]): Problema {
  return conferir('O título', titulo, LIMITES.titulo, segredos);
}

export function problemaDaDescricao(descricao: unknown, segredos: string[]): Problema {
  return conferir('A descrição', descricao, LIMITES.descricao, segredos, true);
}

/** O que serve de uma mudança que entra, e por que o resto ficou de fora. */
export function limparMudanca(mudanca: object & { numero: number }, segredos: string[]): MudancaLimpa {
  const { numero, resumo, pedido, pedidoDe, telas } = mudanca as Campos & { numero: number };
  const motivos: string[] = [];
  const serve = (problema: Problema) => {
    if (problema) motivos.push(problema);
    return !problema;
  };
  const resumoLimpo = serve(conferir('O resumo da mudança', resumo, LIMITES.resumo, segredos)) ? resumo as string : `Mudança ${numero}`;
  const temPedido = pedido !== '' && serve(conferir('O pedido da mudança', pedido, LIMITE_DO_PEDIDO, segredos, true));
  const temAutor = pedidoDe !== undefined && serve(problemaDoNome(pedidoDe, segredos));
  if (!Array.isArray(telas) || telas.length > LIMITES.telas) motivos.push(`As telas da mudança precisam ser uma lista de até ${LIMITES.telas}.`);
  const guardadas = (Array.isArray(telas) ? telas as unknown[] : []).slice(0, LIMITES.telas).flatMap((tela, posicao) => {
    if (!serve(problemaDaTelaDaMudanca(tela, segredos))) return [];
    const { caminho, largura, antes, depois } = tela as TelaDaMudanca;
    return [{ posicao, caminho, largura, antes, depois }];
  });
  return { resumo: resumoLimpo, pedido: temPedido ? pedido as string : '', ...(temAutor && { pedidoDe: pedidoDe as string }), telas: guardadas, motivos };
}

function problemaDaTelaDaMudanca(tela: unknown, segredos: string[]): Problema {
  if (!eObjeto(tela) || !['computador', 'celular'].includes(tela.largura as string) || typeof tela.antes !== 'boolean' || typeof tela.depois !== 'boolean') {
    return 'Uma das telas da mudança tem um formato inválido.';
  }
  return problemaDaTela(tela.caminho, segredos);
}

function problemaDoPonto(conteudo: Campos, numero: number, segredos: string[]): Problema {
  for (const campo of ['titulo', 'descricao', 'frase', 'mudancas']) if (conteudo[campo] === undefined) return 'Falta uma parte do ponto.';
  const { reve } = conteudo;
  // Sempre um anterior: dois que esperassem um pelo outro nunca seriam enviados.
  if (reve !== undefined && !(eNumeroDaSala(reve) && reve < numero)) return 'O número do ponto que este revê é inválido.';
  return problemaDosCampos(conteudo, segredos);
}

function problemaDaAlteracao(conteudo: Campos, segredos: string[]): Problema {
  const campos = ['titulo', 'descricao', 'frase', 'fraseDe', 'mudancas', 'tela', 'simulado'];
  if (campos.every((campo) => conteudo[campo] === undefined)) return 'A alteração não diz o que muda.';
  return problemaDosCampos(conteudo, segredos);
}

/** Só dos que vieram. Um opcional vazio é o mesmo que nenhum. */
function problemaDosCampos({ titulo, descricao, frase, fraseDe, mudancas, tela, simulado }: Campos, segredos: string[]): Problema {
  const vazio = (valor: unknown) => valor === undefined || valor === '';
  return (titulo === undefined ? undefined : problemaDoTitulo(titulo, segredos))
    ?? (descricao === undefined ? undefined : problemaDaDescricao(descricao, segredos))
    ?? (frase === undefined ? undefined : conferir('A frase', frase, LIMITES.frase, segredos, true))
    ?? (vazio(fraseDe) ? undefined : problemaDoNome(fraseDe, segredos))
    ?? (mudancas === undefined || eListaDeMudancas(mudancas) ? undefined : 'As mudanças ligadas ao ponto são inválidas.')
    ?? (vazio(tela) ? undefined : problemaDaTela(tela, segredos))
    ?? (vazio(simulado) ? undefined : conferir('O que foi simulado', simulado, LIMITES.simulado, segredos, true));
}

const eListaDeMudancas = (valor: unknown) => Array.isArray(valor) && valor.length <= MAXIMO_DE_LIGADAS && valor.every(eNumeroDaSala);
const problemaDoCommit = (commit: unknown): Problema => (
  typeof commit === 'string' && FORMATO_DO_COMMIT.test(commit) ? undefined : 'O commit da mudança é inválido.');
const problemaDoNome = (nome: unknown, segredos: string[]) => conferir('O nome de quem escreveu', nome, LIMITE_DO_NOME, segredos);

function problemaDaTela(caminho: unknown, segredos: string[]): Problema {
  return conferir('O caminho da tela', caminho, LIMITES.tela, segredos)
    ?? (eCaminhoDaAplicacao(caminho as string) ? undefined : 'O caminho da tela precisa começar com uma única barra e não ter espaços.');
}

function conferir(qual: string, valor: unknown, limite: number, segredos: string[], comLinhas = false): Problema {
  return problemaDoTexto(qual, valor, limite, comLinhas)
    ?? (trazChaveOuSegredo(valor as string, segredos) ? `${qual} ${COM_SEGREDO}` : undefined);
}
