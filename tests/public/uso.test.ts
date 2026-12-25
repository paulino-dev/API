import { expect, it, vi } from 'vitest';
import { criarAvisoDeUso } from '../../public/uso.js';

const toque = { isTrusted: true };
function montar(sala: () => string | undefined = () => 'a') {
  let hora = 0;
  const enviar = vi.fn(async (_sala: string) => {});
  const avisar = criarAvisoDeUso(sala, enviar, () => hora);
  return { enviar, avisar, passar: (ms: number) => { hora += ms; } };
}

it('avisa no primeiro toque, e depois no máximo uma vez por minuto', () => {
  const { enviar, avisar, passar } = montar();
  avisar(toque);
  passar(59_999);
  avisar(toque);
  expect(enviar.mock.calls).toEqual([['a']]);
  passar(1);
  avisar(toque);
  expect(enviar).toHaveBeenCalledTimes(2);
});

it('o evento criado pela própria aplicação não conta, nem o de quando não há sala', () => {
  let sala: string | undefined = 'a';
  const { enviar, avisar } = montar(() => sala);
  avisar({ isTrusted: false });
  sala = undefined;
  avisar(toque);
  expect(enviar).not.toHaveBeenCalled();
  sala = 'b';
  avisar(toque);
  expect(enviar.mock.calls).toEqual([['b']]);
});

it('outra sala é avisada logo', () => {
  let sala = 'a';
  const { enviar, avisar } = montar(() => sala);
  avisar(toque);
  sala = 'b';
  avisar(toque);
  expect(enviar.mock.calls).toEqual([['a'], ['b']]);
});

it('o aviso que não chegou é repetido, sem insistir a cada toque', async () => {
  const { enviar, avisar, passar } = montar();
  enviar.mockRejectedValueOnce(new Error('sem rede'));
  avisar(toque);
  await Promise.resolve();
  await Promise.resolve();
  passar(4999);
  avisar(toque);
  expect(enviar).toHaveBeenCalledOnce();
  passar(1);
  avisar(toque);
  expect(enviar).toHaveBeenCalledTimes(2);
});
