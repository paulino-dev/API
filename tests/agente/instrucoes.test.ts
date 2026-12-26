import { expect, it } from 'vitest';
import { montarInstrucoes } from '../../agente/src/instrucoes.ts';

it('as instruções cobrem as regras e terminam com as específicas do projeto', () => {
  const texto = montarInstrucoes('REGRA DO PROJETO');
  for (const trecho of ['/srv/rascunho', '/srv/projeto', 'publicar', 'capturar_tela', 'entrar_na_aplicacao', 'Entrar como', 'desfazer', 'ver_registro',
    'commit', 'testes', 'credenciais', 'simul', 'equipe', 'Leia e altere só o que está em /srv/rascunho', 'Se não der certo depois de algumas tentativas']) expect(texto).toContain(trecho);
  expect(texto.endsWith('REGRA DO PROJETO')).toBe(true);
});

it('dizem os nomes dos segredos de teste, para o código os ler do ambiente, só se houver algum', () => {
  const texto = montarInstrucoes('x', [], ['CHAVE_DE_PAGAMENTO', 'SENHA_DO_PACOTE']);
  expect(texto).toMatch(/`CHAVE_DE_PAGAMENTO`, `SENHA_DO_PACOTE`/);
  expect(texto).toMatch(/nunca .*valor/i);
  expect(montarInstrucoes('x')).not.toContain('Segredos de teste');
});

it('explicam o aviso de que o pedido anterior não terminou, que a pessoa não vê', () => {
  const linha = montarInstrucoes('').split('\n').find((l) => l.includes('[Aviso do sistema: '));
  expect(linha).toMatch(/confira/i);
  expect(linha).toMatch(/não (o )?(cite|mencione)/i);
});

it('com caminhos em processos de apoio, avisa que a captura pode mostrar menos que a tela do cliente', () => {
  expect(montarInstrucoes('x', [], [], ['/api', '/imagens'])).toMatch(/capturar_tela.*WebSocket.*`\/api`, `\/imagens`/);
  expect(montarInstrucoes('x')).not.toContain('WebSocket');
});
