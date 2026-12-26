import { randomBytes } from 'node:crypto';
import type { ConteudoDoPonto, OperacaoDePonto, TelaDaMudanca } from '../../agente/src/protocolo.ts';
import type { Banco } from '../../src/banco/banco.js';
import { Projetos } from '../../src/projetos/projetos.js';
import { criarCifra } from '../../src/seguranca/cifra.js';
import { DADOS } from './projeto-de-teste.js';

type Operacao<T extends OperacaoDePonto['tipo']> = Extract<OperacaoDePonto, { tipo: T }>;

export const SALA = '1a2b3c4d';
export const commit = (numero: number) => numero.toString(16).padStart(40, 'a');
export const tela = (caminho: string, antes = true, depois = true, largura: TelaDaMudanca['largura'] = 'computador'): TelaDaMudanca => (
  { caminho, largura, antes, depois });
export const mudanca = (n: number, numero: number, campos: Partial<Operacao<'mudanca'>> = {}): Operacao<'mudanca'> => (
  { n, tipo: 'mudanca', numero, commit: commit(numero), resumo: `Resumo ${numero}`, pedido: `pedido ${numero}`, telas: [], ...campos });
export const desfeita = (n: number, numero: number): Operacao<'desfeita'> => ({ n, tipo: 'desfeita', commit: commit(numero) });
export const registrar = (n: number, numero: number, conteudo: Partial<ConteudoDoPonto> = {}): Operacao<'registrar'> => (
  { n, tipo: 'registrar', numero, conteudo: { titulo: `Ponto ${numero}`, descricao: 'O que muda.', frase: 'preciso disso', mudancas: [], ...conteudo } });

/** Num banco vazio, a sala da Ana, no projeto `pomar`. */
export async function criarSala(banco: Banco, raiz: string): Promise<Projetos> {
  await banco.consultar('TRUNCATE usuarios, projetos CASCADE');
  const projetos = new Projetos(banco, criarCifra(randomBytes(32)), raiz);
  await projetos.criar({ ...DADOS, id: 'pomar', nome: 'Pomar Azul' });
  await banco.consultar(`WITH dona AS (INSERT INTO usuarios (nome, email, resumo_da_senha, papel) VALUES ('Ana', 'ana@exemplo.com', 'r', 'cliente') RETURNING id)
    INSERT INTO salas (id, projeto_id, usuario_id, branch, commit, teto_usd) SELECT $1, 'pomar', id, 'main', 'c1', 10 FROM dona`, [SALA]);
  return projetos;
}
