import { describe, expect, it } from 'vitest';
import { LimiteDeTentativas, redeDe } from '../src/limite-de-tentativas.js';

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
    expect(limite.segundosDeEspera('a')).toBe(0);
    relogio.agora += 60_000;
    falhar('a', 1);
    expect(limite.segundosDeEspera('a')).toBeGreaterThan(0);
    expect(limite.segundosDeEspera('b')).toBe(0);
    expect(limite.segundosDeEspera('a')).toBe(240);
    relogio.agora += 239_999;
    expect(limite.segundosDeEspera('a')).toBeGreaterThan(0);
    expect(limite.segundosDeEspera('a')).toBe(1);
    relogio.agora += 1;
    expect(limite.segundosDeEspera('a')).toBe(0);
    expect(limite.segundosDeEspera('a')).toBe(0);
  });

  it('login certo depois de 9 falhas zera a conta', () => {
    const { limite, falhar } = montar();
    falhar('a', 9);
    limite.acertou('a');
    falhar('a', 9);
    expect(limite.segundosDeEspera('a')).toBe(0);
  });

  it('desfazer tira uma falha só, a mais recente', () => {
    const { limite, falhar } = montar();
    falhar('a', 10);
    limite.desfazer('a');
    expect(limite.segundosDeEspera('a')).toBe(0);
    falhar('a', 1);
    expect(limite.segundosDeEspera('a')).toBeGreaterThan(0);
    limite.desfazer('b');
    limite.falhou('b');
    limite.desfazer('b');
    expect(limite.tamanho).toBe(1);
  });

  it('a janela desliza: falhas antigas deixam de contar uma a uma', () => {
    const { limite, relogio, falhar } = montar(3, 100);
    falhar('a', 1);
    relogio.agora += 60;
    falhar('a', 1);
    relogio.agora += 50; // a primeira venceu
    falhar('a', 1);
    expect(limite.segundosDeEspera('a')).toBe(0);
    falhar('a', 1);
    expect(limite.segundosDeEspera('a')).toBeGreaterThan(0);
  });

  it('esquece as origens vencidas e nunca guarda mais de 10.000', () => {
    const { limite, relogio } = montar(1, 100);
    for (let i = 0; i < 10_050; i++) limite.falhou(`o${i}`);
    expect(limite.tamanho).toBe(10_000);
    expect(limite.segundosDeEspera('o0')).toBe(0);
    expect(limite.segundosDeEspera('o10049')).toBeGreaterThan(0);
    relogio.agora += 100;
    limite.falhou('nova');
    expect(limite.tamanho).toBe(1);
  });
});

describe('redeDe', () => {
  it.each([
    ['203.0.113.7', '203.0.113.7'],
    ['::ffff:203.0.113.7', '203.0.113.7'],
    ['::FFFF:cb00:7107', '203.0.113.7'],
    ['2001:db8:1:2:3:4:5:6', '2001:db8:1:2::/64'],
    ['2001:0DB8:0001:0002::9', '2001:db8:1:2::/64'],
    ['2001:db8::1', '2001:db8:0:0::/64'],
    ['fe80::1%eth0', 'fe80:0:0:0::/64'],
    ['::1', '0:0:0:0::/64'],
    ['não é endereço', 'não é endereço'],
    ['', ''],
  ])('%s conta como %s', (ip, rede) => expect(redeDe(ip)).toBe(rede));
});
