import { expect, it, vi } from 'vitest';
import { Destinos } from '../../src/salas/destinos.js';
import type { SalaPronta } from '../../src/salas/gerente.js';
import { novaSala, PRONTIDAO } from '../apoio/gerente-falso.js';

const pronta = (id: string, host: string): SalaPronta => ({ sala: novaSala({ id }), endereco: { host, porta: 80 }, prontidao: PRONTIDAO });
const [A, B] = ['0000000a', '0000000b'];
const nunca = new Promise<never>(() => {});

it('cada sala tem a memória dela', async () => {
  const consultar = vi.fn(async (id: string) => pronta(id, id === A ? '10.77.0.1' : '10.77.0.2'));
  const destinos = new Destinos(consultar);
  for (let i = 0; i < 3; i++) {
    const [a, b] = await Promise.all([destinos.obter(A), destinos.obter(B)]);
    expect([a?.endereco.host, b?.endereco.host]).toEqual(['10.77.0.1', '10.77.0.2']);
  }
  expect(consultar.mock.calls).toEqual([[A], [B]]);
});

it('a consulta de uma sala que não termina não prende a outra', async () => {
  const destinos = new Destinos((id) => (id === A ? nunca : Promise.resolve(pronta(id, '10.77.0.2'))));
  void destinos.obter(A);
  expect((await destinos.obter(B))?.sala.id).toBe(B);
});

it('o endereço que passou a uma VM nova não serve mais à sala antiga, nem com o Incus parado', async () => {
  const consultar = vi.fn(async (id: string): Promise<SalaPronta | undefined> => pronta(id, '10.77.0.1'));
  const destinos = new Destinos(consultar, 0);
  expect((await destinos.obter(A))?.endereco.host).toBe('10.77.0.1');
  consultar.mockReturnValue(nunca);
  expect((await destinos.obter(A))?.endereco.host).toBe('10.77.0.1'); // o último conhecido, enquanto confere
  destinos.ocupar(B, { host: '10.77.0.1', porta: 80 });
  expect(await destinos.obter(A)).toBeUndefined();
});

it('nem à consulta que começou antes de ele mudar de dono; e a nova é atendida nele', async () => {
  const pendente = Promise.withResolvers<SalaPronta>();
  const destinos = new Destinos((id) => (id === A ? pendente.promise : Promise.resolve(pronta(B, '10.77.0.1'))));
  const antiga = destinos.obter(A);
  destinos.ocupar(B, { host: '10.77.0.1', porta: 80 });
  pendente.resolve(pronta(A, '10.77.0.1'));
  expect(await antiga).toBeUndefined();
  expect((await destinos.obter(B))?.endereco.host).toBe('10.77.0.1');
  destinos.esquecer(B);
  expect((await destinos.obter(A))?.endereco.host).toBe('10.77.0.1'); // encerrada a B, o endereço fica livre
});

it('a sala encerrada não volta, nem por uma consulta que já tinha saído', async () => {
  const pendente = Promise.withResolvers<SalaPronta>();
  const consultar = vi.fn(() => pendente.promise);
  const destinos = new Destinos(consultar);
  const [antiga, renovada] = [destinos.obter(A), destinos.renovar(A)];
  destinos.esquecer(A);
  pendente.resolve(pronta(A, '10.77.0.1'));
  expect(await Promise.all([antiga, renovada, destinos.obter(A), destinos.renovar(A)])).toEqual(Array(4).fill(undefined));
  expect(consultar).toHaveBeenCalledTimes(2);
});

it('a sala suspensa não é servida, nem por uma consulta que já tinha saído, até ser reativada', async () => {
  const pendente = Promise.withResolvers<SalaPronta>();
  const consultar = vi.fn((): Promise<SalaPronta | undefined> => pendente.promise);
  const destinos = new Destinos(consultar);
  const antiga = destinos.obter(A);
  destinos.suspender(A);
  pendente.resolve(pronta(A, '10.77.0.1'));
  expect(await Promise.all([antiga, destinos.obter(A), destinos.renovar(A)])).toEqual([undefined, undefined, undefined]);
  expect([destinos.suspensa(A), destinos.suspensa(B)]).toEqual([true, false]);
  destinos.reativar(pronta(A, '10.77.0.2'));
  expect((await destinos.obter(A))?.endereco.host).toBe('10.77.0.2');
  expect(consultar).toHaveBeenCalledOnce();
  expect(destinos.suspensa(A)).toBe(false);
});
