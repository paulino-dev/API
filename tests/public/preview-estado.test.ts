import { describe, expect, it } from 'vitest';
import { avaliarConsulta, proximoPasso } from '../../public/preview-estado.js';

describe('proximoPasso', () => {
  it('pronta → pronta: nada', () => {
    expect(proximoPasso(true, true)).toBe('nada');
  });

  it('pronta → fora: mostrar', () => {
    expect(proximoPasso(true, false)).toBe('mostrar');
  });

  it('fora → fora: nada', () => {
    expect(proximoPasso(false, false)).toBe('nada');
  });

  it('fora → pronta: recarregar', () => {
    expect(proximoPasso(false, true)).toBe('recarregar');
  });
});

describe('avaliarConsulta', () => {
  const avaliar = (inicio: { pronta: boolean; falhas: number }, consultas: boolean[]) =>
    consultas.reduce(avaliarConsulta, inicio).pronta;
  const pronta = { pronta: true, falhas: 0 };
  const fora = { pronta: false, falhas: 0 };

  it('uma falha isolada não tira a aplicação de pronta', () => {
    expect(avaliar(pronta, [false])).toBe(true);
  });

  it('duas falhas seguidas tiram', () => {
    expect(avaliar(pronta, [false, false])).toBe(false);
  });

  it('falhas separadas por um sucesso não se somam', () => {
    expect(avaliar(pronta, [false, true, false])).toBe(true);
  });

  it('fora do ar, continua fora enquanto falhar', () => {
    expect(avaliar(fora, [false])).toBe(false);
  });

  it('fora do ar, um sucesso basta para voltar', () => {
    expect(avaliar(fora, [false, false, true])).toBe(true);
  });

  it('depois de voltar, são precisas de novo duas falhas', () => {
    expect(avaliar(pronta, [false, false, true, false])).toBe(true);
  });
});
