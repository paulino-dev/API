import { describe, expect, it } from 'vitest';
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

describe('pontos definidos', () => {
  const secao = montarInstrucoes('x').split('# Pontos definidos')[1]!.split('\n# ')[0]!;
  const regra = (...trechos: RegExp[]) => secao.split('\n').some((linha) => linha.startsWith('- ') && trechos.every((trecho) => trecho.test(linha)));

  it.each([
    ['registra quando o cliente aprova ou segue adiante', [/registrar_ponto/, /aprovar/, /outro assunto/]],
    ['registra a pedido, mesmo sem mudança publicada', [/pedir para registrar/, /só com texto/]],
    ['nunca só porque publicou, e pergunta se ficou como ele queria', [/Nunca/, /só porque publicou/, /poucas palavras/, /como o cliente queria/]],
    ['ajustes do mesmo pedido são um ponto só', [/mesmo pedido/, /um ponto só/, /alterar_ponto/, /em vez de criar outro/]],
    ['conta que registrou, sem pedir licença', [/frase curta/, /sem pedir licença/]],
    ['nunca envia, e indica o botão', [/nunca envia/, /"Revisar e enviar"/]],
    ['passa as páginas que mudam ao publicar', [/publicar/, /`telas`/, /páginas que mudam/]],
    ['registra antes da resposta final', [/antes da resposta final/]],
    ['a frase é a do cliente', [/frase/, /copi/, /não invente/i]],
    ['a descrição é para quem usa a tela', [/descrição/, /o que muda, para quem e com que regra/, /termo técnico/]],
    ['confere a lista, que o cliente também muda', [/ver_pontos/, /editar, remover e enviar/]],
    ['depois de desfazer, corrige ou pergunta', [/desfazer/, /corrija/, /pergunte/]],
    ['um ponto enviado não muda', [/enviado/, /`reve`/]],
  ])('%s', (_caso, trechos) => expect(regra(...trechos)).toBe(true));
});
