import { expect, it, vi } from 'vitest';
import { emLinha } from '../../agente/src/conhecimento.ts';
import type { Conhecida } from '../../agente/src/protocolo.ts';
import type { GuardadaDeProduto, GuardadaTecnica } from '../../src/conhecimento/conhecimento.js';
import { montarEntrega } from '../../src/conhecimento/entrega.js';

const AGORA = 'a'.repeat(40);
const ANTES = 'b'.repeat(40);
const produto = (assunto: string, texto = 'texto', commit = AGORA): GuardadaDeProduto => ({ assunto, texto, branch: 'main', commit, atualizadaEm: new Date() });
const tecnica = (assunto: string, mais: Partial<GuardadaTecnica> = {}): GuardadaTecnica => ({
  tipo: 'dica', tecnologias: [{ nome: 'Node', versao: '24' }], assunto, funcionou: 'passos', deOutroProjeto: false, proximidade: 'mesma-versao', atualizadaEm: new Date(), ...mais,
});

async function montar(doProduto: GuardadaDeProduto[], tecnicas: GuardadaTecnica[] = [], alterados = vi.fn(async () => undefined as { arquivos: string[]; total: number } | undefined)) {
  const tecnicoPara = vi.fn(async () => tecnicas);
  const { anotacoes } = await montarEntrega(
    { conhecimento: { doProduto: async () => doProduto, tecnicoPara }, alterados }, { projetoId: 'pomar', tecnologias: [{ nome: 'Node' }], commit: AGORA },
  );
  return { anotacoes, alterados, tecnicoPara };
}
const inteiras = (anotacoes: Conhecida[]) => anotacoes.filter(({ detalhe }) => detalhe === 'inteira');
const tamanho = (anotacoes: Conhecida[]) => anotacoes.reduce((soma, conhecida) => soma + emLinha(conhecida).length + 1, 0);

it('o que cabe vai inteiro, sem dizer de onde veio', async () => {
  const { anotacoes, tecnicoPara } = await montar([produto('Pedidos')], [
    tecnica('Própria', { branch: 'main', commit: ANTES, naoFuncionou: 'x' }), tecnica('De outro', { deOutroProjeto: true, proximidade: 'outra-versao' }),
  ]);
  expect(tecnicoPara).toHaveBeenCalledWith('pomar', [{ nome: 'Node' }]);
  const conteudo = { tipo: 'dica', tecnologias: [{ nome: 'Node', versao: '24' }], funcionou: 'passos' };
  expect(anotacoes).toEqual([
    { detalhe: 'inteira', sobre: 'produto', assunto: 'Pedidos', texto: 'texto' },
    { detalhe: 'inteira', sobre: 'tecnico', assunto: 'Própria', ...conteudo, naoFuncionou: 'x' },
    { detalhe: 'inteira', sobre: 'tecnico', assunto: 'De outro', ...conteudo, outraVersao: true },
  ]);
});

it('a técnica de outro projeto só vem se for de uma tecnologia que este usa; a própria vem sempre', async () => {
  const { anotacoes } = await montar([], [tecnica('Própria', { proximidade: 'outra-tecnologia' }), tecnica('De outro', { deOutroProjeto: true, proximidade: 'outra-tecnologia' })]);
  expect(anotacoes.map(({ assunto }) => assunto)).toEqual(['Própria']);
});

it('para o preparo, as de outras tecnologias também vêm, só pelo assunto, sem tomar o lugar das próximas', async () => {
  const outra = (assunto: string) => tecnica(assunto, { deOutroProjeto: true, proximidade: 'outra-tecnologia' });
  const proximas = Array.from({ length: 9 }, (_, i) => tecnica(`Próxima ${i}`, { deOutroProjeto: true, funcionou: 'y'.repeat(3000) }));
  const { anotacoes } = await montarEntrega(
    { conhecimento: { doProduto: async () => [], tecnicoPara: async () => [...proximas, outra('De outra')] }, alterados: async () => undefined },
    { projetoId: 'pomar', tecnologias: [], commit: AGORA, comOutrasTecnologias: true },
  );
  expect(anotacoes.map(({ assunto, detalhe }) => [assunto, detalhe])).toEqual([
    ...proximas.map(({ assunto }, i) => [assunto, i < 7 ? 'inteira' : 'assunto']), ['De outra', 'assunto'],
  ]);
  expect(anotacoes.at(-1)).toMatchObject({ funcionou: 'passos' }); // para a consulta
});

it('até 24.000 caracteres vão inteiras; as outras, só pelo assunto, com o texto para consulta', async () => {
  const doProduto = Array.from({ length: 20 }, (_, i) => produto(`Tela ${i}`, 'x'.repeat(3000)));
  const tecnicas = Array.from({ length: 20 }, (_, i) => tecnica(`Dica ${i}`, { funcionou: 'y'.repeat(3000) }));
  const { anotacoes } = await montar(doProduto, tecnicas);
  expect(anotacoes).toHaveLength(40);
  expect(tamanho(inteiras(anotacoes))).toBeLessThanOrEqual(24_000);
  expect(tamanho(inteiras(anotacoes))).toBeGreaterThan(20_000);
  // Nenhum dos dois lados toma o espaço todo.
  expect(new Set(inteiras(anotacoes).map(({ sobre }) => sobre))).toEqual(new Set(['produto', 'tecnico']));
  const outras = anotacoes.filter(({ detalhe }) => detalhe !== 'inteira');
  expect(outras.every(({ detalhe }) => detalhe === 'assunto')).toBe(true);
  expect(outras.every((conhecida) => (conhecida.sobre === 'produto' ? conhecida.texto : conhecida.funcionou).length === 3000)).toBe(true);
});

it('sozinho, um dos lados usa o espaço todo', async () => {
  const { anotacoes } = await montar(Array.from({ length: 20 }, (_, i) => produto(`Tela ${i}`, 'x'.repeat(3000))));
  expect(tamanho(inteiras(anotacoes))).toBeGreaterThan(20_000);
});

it('a lista de assuntos também tem limite; o resto só aparece ao procurar', async () => {
  const { anotacoes } = await montar(Array.from({ length: 200 }, (_, i) => produto(`${i} `.padEnd(120, 'z'), 'x'.repeat(4000))));
  expect(anotacoes).toHaveLength(200);
  expect(tamanho(anotacoes.filter(({ detalhe }) => detalhe === 'assunto'))).toBeLessThanOrEqual(12_000);
  expect(anotacoes.some(({ detalhe }) => detalhe === 'busca')).toBe(true);
});

it('com milhares de textos no máximo, o arquivo não passa de um tamanho razoável', async () => {
  const { anotacoes } = await montar([], Array.from({ length: 1000 }, (_, i) => tecnica(`Dica ${i}`, { funcionou: 'y'.repeat(4000) })));
  expect(JSON.stringify(anotacoes).length).toBeLessThan(2_100_000);
});

it('as comparações têm um tempo só para todas; depois dele, não se sabe o que mudou, e a entrega sai', async () => {
  const mudou = { arquivos: ['a'], total: 1 };
  const alterados = vi.fn((de: string) => (de === 'rapido' ? Promise.resolve(mudou) : new Promise<undefined>(() => {})));
  const { anotacoes } = await montarEntrega(
    { conhecimento: { doProduto: async () => ['rapido', 'preso', 'depois'].map((commit) => produto(commit, 't', commit)), tecnicoPara: async () => [] }, alterados, prazoDasComparacoesMs: 1000 },
    { projetoId: 'pomar', tecnologias: [], commit: AGORA },
  );
  expect(anotacoes.map((conhecida) => conhecida.mudou)).toEqual([mudou, 'nao-se-sabe', 'nao-se-sabe']);
  expect(alterados).toHaveBeenCalledTimes(2);
});

it('a de produto com outro commit diz o que mudou desde ela; cada commit é comparado uma vez', async () => {
  const mudou = { arquivos: ['src/a.ts'], total: 70 };
  const comparar = vi.fn(async (de: string, _ate: string) => (de === ANTES ? mudou : de === 'igual' ? { arquivos: [], total: 0 } : undefined));
  const { anotacoes, alterados } = await montar(
    [produto('Atual'), produto('Antiga', 't', ANTES), produto('Outra antiga', 't', ANTES), produto('Sem diferença', 't', 'igual'), produto('Sumiu', 't', 'sumido')], [], comparar as never,
  );
  expect(anotacoes.map(({ mudou }) => mudou)).toEqual([undefined, mudou, mudou, undefined, 'nao-se-sabe']);
  expect(alterados.mock.calls).toEqual([[ANTES, AGORA], ['igual', AGORA], ['sumido', AGORA]]);
});
