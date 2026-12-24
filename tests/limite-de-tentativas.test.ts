import { describe, expect, it } from 'vitest';
import { LimiteDeTentativas } from '../src/limite-de-tentativas.js';

function montar(maximo?: number, janelaMs?: number) {
  const relogio = { agora: 1000 };
  const limite = new LimiteDeTentativas(maximo, janelaMs, () => relogio.agora);
  const falhar = (origem: string, vezes: number) => { for (let i = 0; i < vezes; i++) limite.falhou(origem); };
  return { limite, relogio, falhar };
}

describe('LimiteDeTentativas', () => {
  it('bloqueia só a origem que falhou 10 vezes, até a janela de 5 minutos passar', () => {
    const { limite, relogio, falhar } = montar();
    falhar('a', 9);
    expect(limite.bloqueado('a')).toBe(false);
    relogio.agora += 60_000;
    falhar('a', 1);
    expect(limite.bloqueado('a')).toBe(true);
    expect(limite.bloqueado('b')).toBe(false);
    expect(limite.segundosDeEspera('a')).toBe(240);
    relogio.agora += 239_999;
    expect(limite.bloqueado('a')).toBe(true);
    expect(limite.segundosDeEspera('a')).toBe(1);
    relogio.agora += 1;
    expect(limite.bloqueado('a')).toBe(false);
    expect(limite.segundosDeEspera('a')).toBe(0);
  });

  it('login certo depois de 9 falhas zera a conta', () => {
    const { limite, falhar } = montar();
    falhar('a', 9);
    limite.acertou('a');
    falhar('a', 9);
    expect(limite.bloqueado('a')).toBe(false);
  });

  it('a janela desliza: falhas antigas deixam de contar uma a uma', () => {
    const { limite, relogio, falhar } = montar(3, 100);
    falhar('a', 1);
    relogio.agora += 60;
    falhar('a', 1);
    relogio.agora += 50; // a primeira venceu
    falhar('a', 1);
    expect(limite.bloqueado('a')).toBe(false);
    falhar('a', 1);
    expect(limite.bloqueado('a')).toBe(true);
  });

  it('esquece as origens vencidas e nunca guarda mais de 10.000', () => {
    const { limite, relogio } = montar(1, 100);
    for (let i = 0; i < 10_050; i++) limite.falhou(`o${i}`);
    expect(limite.tamanho).toBe(10_000);
    expect(limite.bloqueado('o0')).toBe(false);
    expect(limite.bloqueado('o10049')).toBe(true);
    relogio.agora += 100;
    limite.falhou('nova');
    expect(limite.tamanho).toBe(1);
  });
});
