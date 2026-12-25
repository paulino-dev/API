import { expect, it } from 'vitest';
import { Conexoes } from '../../src/salas/conexoes.js';

const [A, B] = ['0000000a', '0000000b'];

function abrir(conexoes: Conexoes, token: string, salaId?: string) {
  const conexao = conexoes.abrir(token);
  if (salaId) conexao.usar(salaId);
  return conexao;
}
const caidas = (...abertas: ReturnType<typeof abrir>[]) => abertas.map(({ queda }) => queda.aborted);

it('encerrar uma sala derruba as conexões dela, de qualquer sessão, e só as dela', () => {
  const conexoes = new Conexoes();
  const abertas = [abrir(conexoes, 't1', A), abrir(conexoes, 't2', A), abrir(conexoes, 't1', B), abrir(conexoes, 't1')];
  conexoes.encerrou(A);
  expect(caidas(...abertas)).toEqual([true, true, false, false]);
});

it('trocar de sala derruba as da sala anterior, só naquela sessão', () => {
  const conexoes = new Conexoes();
  const abertas = [abrir(conexoes, 't1', A), abrir(conexoes, 't2', A), abrir(conexoes, 't1', B)];
  conexoes.trocou('t1', B);
  expect(caidas(...abertas)).toEqual([true, false, false]);
});

it('a que ainda não sabia a sala cai se a que leu já não vale', () => {
  const conexoes = new Conexoes();
  const [leuAntes, leuDepois, encerrada] = [abrir(conexoes, 't1'), abrir(conexoes, 't1'), abrir(conexoes, 't2')];
  conexoes.trocou('t1', B);
  leuAntes.usar(A);
  leuDepois.usar(B);
  conexoes.encerrou(A);
  encerrada.usar(A);
  expect(caidas(leuAntes, leuDepois, encerrada)).toEqual([true, false, true]);
});

it('a fechada não é guardada, e a que abre depois da troca não é afetada por ela', () => {
  const conexoes = new Conexoes();
  const conexao = abrir(conexoes, 't1', A);
  conexao.fechar();
  conexoes.trocou('t1', B);
  expect(caidas(conexao, abrir(conexoes, 't1', A))).toEqual([false, false]);
  expect(conexoes.quantas).toBe(1);
});

it('pausar derruba as da sala, dizendo por quê, e as que se abrem depois valem', () => {
  const conexoes = new Conexoes();
  const abertas = [abrir(conexoes, 't1', A), abrir(conexoes, 't2', A), abrir(conexoes, 't1', B), abrir(conexoes, 't1')];
  conexoes.pausou(A);
  expect(caidas(...abertas)).toEqual([true, true, false, false]);
  expect(abertas[0]!.queda.reason).toBe('pausada');
  expect(caidas(abrir(conexoes, 't1', A))).toEqual([false]);
});
