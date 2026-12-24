import { describe, expect, it } from 'vitest';
import type { Atividade, Evento, EventoGuardado, Situacao } from '../../agente/src/protocolo.ts';
import { estadoInicial, podeEnviar, reduzir, ROTULOS } from '../../public/chat-estado.js';

type Estado = ReturnType<typeof estadoInicial>;
type Local =
  | { tipo: 'digitar'; texto: string }
  | { tipo: 'enviar'; id: number }
  | { tipo: 'aceito'; id: number }
  | { tipo: 'recusado'; id: number; erro: string; status?: number }
  | { tipo: 'parar' }
  | { tipo: 'pararFalhou'; erro: string };

const quando = (n: number) => new Date(Date.UTC(2026, 11, 24, 12, 0, n)).toISOString();
const pedido = (n: number, texto = 'mude a cor'): Evento => ({ n, quando: quando(n), tipo: 'pedido', texto });
const resposta = (n: number, texto = 'Pronto.'): Evento => ({ n, quando: quando(n), tipo: 'resposta', texto });
const publicada = (n: number): Evento => ({ n, quando: quando(n), tipo: 'publicada' });
const desfeita = (n: number): Evento => ({ n, quando: quando(n), tipo: 'desfeita' });
const fim = (n: number, situacao: Situacao = 'concluido', aviso?: string, custoDaSalaUsd = 0.5): EventoGuardado => ({
  n, quando: quando(n), tipo: 'fim', situacao, ...(aviso && { aviso }), custoUsd: 0.1, custoDaSalaUsd, duracaoMs: 1000,
});
const parcial = (texto: string): Evento => ({ tipo: 'parcial', texto });
const atividade = (nome: Atividade): Evento => ({ tipo: 'atividade', atividade: nome });

const aplicar = (eventos: (Evento | Local)[], inicio: Estado = estadoInicial()): Estado => eventos.reduce(reduzir, inicio);
const textos = (estado: Estado) => estado.mensagens.map(({ de, texto }) => `${de}: ${texto}`);
const enviado = (texto = 'mude a cor'): Local[] => [{ tipo: 'digitar', texto }, { tipo: 'enviar', id: 1 }];

describe('reduzir: o que vem do servidor', () => {
  it('um pedido completo', () => {
    const estado = aplicar([pedido(1), atividade('pensando'), parcial('Pro'), publicada(2), resposta(3), fim(4)]);
    expect(textos(estado)).toEqual(['cliente: mude a cor', 'agente: Pronto.']);
    expect(estado).toMatchObject({ ocupado: false, parcial: '', atividade: undefined, ultimo: 4, gastoDaSalaUsd: 0.5 });
  });

  it('durante o pedido: ocupado, com a atividade e o início', () => {
    const estado = aplicar([pedido(1), atividade('alterando')]);
    expect(estado).toMatchObject({ ocupado: true, atividade: 'alterando', inicio: Date.parse(quando(1)) });
  });

  it('o parcial substitui o anterior e some quando chega a resposta', () => {
    const antes = aplicar([pedido(1), parcial('Vou'), parcial('Vou mudar')]);
    expect(antes.parcial).toBe('Vou mudar');
    expect(reduzir(antes, resposta(2)).parcial).toBe('');
  });

  it('o parcial some também no fim sem resposta', () => {
    expect(aplicar([pedido(1), parcial('Vou'), fim(2, 'interrompido')]).parcial).toBe('');
  });

  it('parcial e atividade fora de um pedido são ignorados', () => {
    const estado = aplicar([pedido(1), fim(2), parcial('atrasado'), atividade('pensando')]);
    expect(estado).toMatchObject({ parcial: '', atividade: undefined });
  });

  it('evento repetido é ignorado', () => {
    const estado = aplicar([pedido(1), resposta(2), fim(3)]);
    for (const repetido of [pedido(1), resposta(2), fim(3)]) expect(reduzir(estado, repetido)).toBe(estado);
  });

  it('a reconexão repete tudo e não duplica nada', () => {
    const eventos = [pedido(1), resposta(2), fim(3), pedido(4, 'outro'), parcial('Vou')];
    const estado = aplicar(eventos);
    expect(aplicar(eventos, estado)).toEqual(estado);
  });

  it('a reconexão no meio de um pedido continua ocupada até o fim que faltava', () => {
    const estado = aplicar([pedido(1), parcial('Vou')]);
    expect(aplicar([atividade('conferindo'), parcial('Vou mudar')], estado)).toMatchObject({ ocupado: true, parcial: 'Vou mudar' });
    expect(textos(aplicar([resposta(2), fim(3)], estado))).toEqual(['cliente: mude a cor', 'agente: Pronto.']);
  });

  it('um tipo desconhecido só avança o último', () => {
    const novo = { n: 1, quando: quando(1), tipo: 'constructor' } as unknown as Evento;
    expect(aplicar([novo])).toEqual({ ...estadoInicial(), ultimo: 1 });
  });

  it.each<[Situacao, string | undefined, string[]]>([
    ['concluido', undefined, []],
    ['concluido', 'Parte da mudança não ficou pronta.', ['aviso: Parte da mudança não ficou pronta.']],
    ['interrompido', undefined, ['aviso: Você interrompeu este pedido.']],
    ['falhou', 'Não consegui terminar.', ['erro: Não consegui terminar.']],
    ['teto', 'Esta sala chegou ao limite.', ['erro: Esta sala chegou ao limite.']],
  ])('fim %s (%s) libera o envio', (situacao, aviso, esperadas) => {
    const estado = aplicar([pedido(1), { tipo: 'parar' }, fim(2, situacao, aviso), { tipo: 'digitar', texto: 'outro' }]);
    expect(estado).toMatchObject({ ocupado: false, parando: false, inicio: undefined });
    expect(podeEnviar(estado)).toBe(true);
    expect(textos(estado).slice(1)).toEqual(esperadas);
  });

  it('há um rótulo para cada atividade', () => {
    expect(ROTULOS).toEqual({
      pensando: 'Pensando…', alterando: 'Preparando a mudança…', publicando: 'Colocando na tela…',
      conferindo: 'Conferindo…', desfazendo: 'Desfazendo…',
    });
  });
});

describe('reduzir: mudança na aplicação', () => {
  it('só o fim a entrega, uma vez, com a hora da última publicação', () => {
    const antes = aplicar([pedido(1), publicada(2), desfeita(3)]);
    expect(antes).toMatchObject({ publicadaEm: Date.parse(quando(3)), mudanca: undefined });
    expect(reduzir(antes, fim(4))).toMatchObject({ publicadaEm: undefined, mudanca: { n: 4, quando: Date.parse(quando(3)) } });
  });

  it('vale também para o pedido interrompido depois de publicar', () => {
    expect(aplicar([pedido(1), publicada(2), fim(3, 'interrompido')]).mudanca).toBeDefined();
  });

  it('pedido sem publicação não entrega mudança, nem a do pedido anterior', () => {
    expect(aplicar([pedido(1), publicada(2), fim(3), pedido(4), fim(5)]).mudanca).toBeUndefined();
  });
});

describe('reduzir: envio', () => {
  it('ao enviar, o campo esvazia e o texto fica como "enviando"', () => {
    const estado = aplicar(enviado('  mude a cor \n'));
    expect(estado).toMatchObject({ campo: '', enviando: { id: 1, texto: 'mude a cor' }, mensagens: [] });
    expect(podeEnviar(aplicar([{ tipo: 'digitar', texto: 'outro' }], estado))).toBe(false);
  });

  it('não envia texto em branco nem durante um pedido', () => {
    expect(podeEnviar(aplicar([{ tipo: 'digitar', texto: ' \n' }]))).toBe(false);
    expect(podeEnviar(aplicar([pedido(1), { tipo: 'digitar', texto: 'outro' }]))).toBe(false);
  });

  it.each([
    ['resposta antes do evento', [{ tipo: 'aceito', id: 1 }, pedido(1)]],
    ['evento antes da resposta', [pedido(1), { tipo: 'aceito', id: 1 }]],
    ['resposta perdida', [pedido(1), { tipo: 'recusado', id: 1, erro: 'Sem conexão.' }]],
  ] as [string, (Evento | Local)[]][])('%s: uma mensagem só, e o campo vazio', (_caso, eventos) => {
    const estado = aplicar([...enviado(), ...eventos]);
    expect(textos(estado)).toEqual(['cliente: mude a cor']);
    expect(estado).toMatchObject({ enviando: undefined, campo: '', aviso: '' });
  });

  it('recusa por ocupado devolve o texto ao campo', () => {
    const estado = aplicar([...enviado(), { tipo: 'recusado', id: 1, status: 409, erro: 'Ainda trabalhando.' }]);
    expect(estado).toMatchObject({ campo: 'mude a cor', enviando: undefined, aviso: 'Ainda trabalhando.' });
  });

  it('a devolução não apaga o que foi digitado depois', () => {
    const estado = aplicar([...enviado(), { tipo: 'digitar', texto: 'e o tamanho' }, { tipo: 'recusado', id: 1, status: 503, erro: 'x' }]);
    expect(estado.campo).toBe('mude a cor\n\ne o tamanho');
  });

  it('se o evento chega depois da devolução, o texto sai do campo e fica o que foi digitado', () => {
    const devolvido = aplicar([...enviado(), { tipo: 'recusado', id: 1, erro: 'Sem conexão.' }]);
    expect(reduzir(devolvido, pedido(1))).toMatchObject({ campo: '', aviso: '' });
    const comMais = aplicar([{ tipo: 'digitar', texto: 'mude a cor\n\ne o tamanho' }, pedido(1)], devolvido);
    expect(comMais.campo).toBe('e o tamanho');
  });

  it('depois de uma recusa certa, um pedido igual de outra tela não mexe no campo', () => {
    const estado = aplicar([...enviado(), { tipo: 'recusado', id: 1, status: 409, erro: 'x' }, pedido(1)]);
    expect(estado).toMatchObject({ campo: 'mude a cor', aviso: 'x' });
  });

  it('o pedido de outra tela não confirma o meu', () => {
    const estado = aplicar([...enviado(), pedido(1, 'de outra tela')]);
    expect(estado.enviando?.texto).toBe('mude a cor');
    expect(reduzir(estado, { tipo: 'recusado', id: 1, status: 409, erro: 'x' }).campo).toBe('mude a cor');
  });

  it('o servidor pode ter ocultado parte do texto: aceito, ele conta como confirmado nas duas ordens', () => {
    const oculto = pedido(1, 'mude [oculto]');
    expect(aplicar([...enviado(), { tipo: 'aceito', id: 1 }, oculto]).enviando).toBeUndefined();
    expect(aplicar([...enviado(), oculto, { tipo: 'aceito', id: 1 }]).enviando).toBeUndefined();
  });

  it('a resposta de um envio anterior não afeta o atual', () => {
    const estado = aplicar([...enviado(), pedido(1), fim(2), { tipo: 'digitar', texto: 'outro' }, { tipo: 'enviar', id: 2 }]);
    expect(reduzir(estado, { tipo: 'recusado', id: 1, erro: 'x' })).toEqual(estado);
  });
});

describe('reduzir: parar', () => {
  it('fica parando até o fim', () => {
    const estado = aplicar([pedido(1), { tipo: 'parar' }]);
    expect(estado).toMatchObject({ ocupado: true, parando: true });
    expect(reduzir(estado, fim(2, 'interrompido')).parando).toBe(false);
  });

  it('se a interrupção falhar, dá para tentar de novo', () => {
    expect(aplicar([pedido(1), { tipo: 'parar' }, { tipo: 'pararFalhou', erro: 'Indisponível.' }]))
      .toMatchObject({ ocupado: true, parando: false, aviso: 'Indisponível.' });
  });

  it('a falha que chega depois do fim não importa mais', () => {
    expect(aplicar([pedido(1), { tipo: 'parar' }, fim(2), { tipo: 'pararFalhou', erro: 'x' }]).aviso).toBe('');
  });
});
