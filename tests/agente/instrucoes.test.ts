import { expect, it } from 'vitest';
import { montarInstrucoes } from '../../agente/src/instrucoes.ts';

it('as instruções cobrem as regras e terminam com as específicas do projeto', () => {
  const texto = montarInstrucoes('REGRA DO PROJETO');
  for (const trecho of ['/srv/rascunho', '/srv/projeto', 'publicar', 'capturar_tela', 'desfazer', 'ver_registro',
    'commit', 'testes', 'credenciais', 'simul', 'equipe']) expect(texto).toContain(trecho);
  expect(texto.endsWith('REGRA DO PROJETO')).toBe(true);
});
