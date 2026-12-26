import { LIMITES_DOS_PONTOS as LIMITES } from '../../agente/src/pontos.ts';
import { eCaminhoDaAplicacao } from '../../agente/src/rotas.ts';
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

/** Por que a operação não pode ser aplicada. Ela vem de uma VM: pode ter qualquer forma. O motivo nunca repete o que ela traz. */
export function motivoDaRecusa(operacao: unknown, segredos: string[]): Problema {
  if (!eObjeto(operacao)) return 'A operação não é um objeto.';
  if (!eNumero(operacao.n)) return 'O número da operação é inválido.';
  const { tipo, numero, conteudo } = operacao;
  if (tipo === 'desfeita') return problemaDoCommit(operacao.commit);
  if (!['mudanca', 'registrar', 'alterar', 'remover'].includes(tipo as string)) return 'O tipo da operação é desconhecido.';
  if (!eNumeroDaSala(numero)) return 'O número da mudança ou do ponto é inválido.';
  if (tipo === 'remover') return undefined;
  if (tipo === 'mudanca') return problemaDaMudanca(operacao, segredos);
  if (!eObjeto(conteudo)) return 'O ponto veio sem conteúdo.';
  return tipo === 'registrar' ? problemaDoPonto(conteudo, numero, segredos) : problemaDaAlteracao(conteudo, segredos);
}

/** Também para o que o cliente edita: por isso a mensagem serve para a tela. */
export function problemaDoTitulo(titulo: unknown, segredos: string[]): Problema {
  return conferir('O título', titulo, LIMITES.titulo, segredos);
}

export function problemaDaDescricao(descricao: unknown, segredos: string[]): Problema {
  return conferir('A descrição', descricao, LIMITES.descricao, segredos, true);
}

function problemaDaMudanca({ commit, resumo, pedido, pedidoDe, telas }: Campos, segredos: string[]): Problema {
  return problemaDoCommit(commit)
    ?? conferir('O resumo da mudança', resumo, LIMITES.resumo, segredos)
    ?? (pedido === '' ? undefined : conferir('O pedido da mudança', pedido, LIMITE_DO_PEDIDO, segredos, true))
    ?? (pedidoDe === undefined ? undefined : problemaDoNome(pedidoDe, segredos))
    ?? problemaDasTelas(telas, segredos);
}

function problemaDasTelas(telas: unknown, segredos: string[]): Problema {
  if (!Array.isArray(telas) || telas.length > LIMITES.telas) return `As telas da mudança precisam ser uma lista de até ${LIMITES.telas}.`;
  for (const tela of telas as unknown[]) {
    if (!eObjeto(tela) || !['computador', 'celular'].includes(tela.largura as string) || typeof tela.antes !== 'boolean' || typeof tela.depois !== 'boolean') {
      return 'Uma das telas da mudança tem um formato inválido.';
    }
    const problema = problemaDaTela(tela.caminho, segredos);
    if (problema) return problema;
  }
  return undefined;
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
    ?? (trazChaveOuSegredo(valor as string, segredos) ? `${qual} traz algo que parece uma chave de acesso ou uma senha.` : undefined);
}
