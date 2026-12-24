import { describe, expect, it } from 'vitest';
import { formatarTempo, tempoDaEtapaCorrente } from '../../public/sala-tempo.js';

describe('formatarTempo', () => {
  it.each([
    [0, '0 s'],
    [42_900, '42 s'],
    [59_999, '59 s'],
    [60_000, '1 min 00 s'],
    [185_000, '3 min 05 s'],
    [3_725_000, '62 min 05 s'],
  ])('%i ms: %s', (ms, texto) => {
    expect(formatarTempo(ms)).toBe(texto);
  });
});

describe('tempoDaEtapaCorrente', () => {
  const criadaEm = '2026-12-24T12:00:00.000Z';
  const depoisDe = (ms: number) => Date.parse(criadaEm) + ms;

  it('na primeira etapa, conta desde a criação', () => {
    expect(tempoDaEtapaCorrente({ criadaEm, temposMs: {} }, depoisDe(5_000))).toBe(5_000);
  });

  it('desconta as etapas concluídas', () => {
    expect(tempoDaEtapaCorrente({ criadaEm, temposMs: { vm: 20_000, codigo: 4_000 } }, depoisDe(30_000))).toBe(6_000);
  });

  it('não fica negativo se os relógios divergirem', () => {
    expect(tempoDaEtapaCorrente({ criadaEm, temposMs: {} }, depoisDe(-1_000))).toBe(0);
  });

  it('sem a data de criação, conta como zero', () => {
    expect(tempoDaEtapaCorrente({ criadaEm: '', temposMs: {} }, depoisDe(1_000))).toBe(0);
  });
});
