import { describe, expect, it } from 'vitest';
import { proximoPasso } from '../../public/preview-estado.js';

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
