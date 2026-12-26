import { appendFileSync, chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Anotacoes, LIMITES } from '../../agente/src/anotacoes.ts';
import { definirFerramentasDeConhecimento } from '../../agente/src/ferramentas.ts';
import type { Conhecida } from '../../agente/src/protocolo.ts';

let pasta: string;
beforeEach(() => { pasta = mkdtempSync(join(tmpdir(), 'api-anotacoes-')); });
afterEach(() => {
  vi.restoreAllMocks();
  rmSync(pasta, { recursive: true, force: true });
});

const arquivo = () => join(pasta, 'anotacoes.jsonl');
const linhas = () => readFileSync(arquivo(), 'utf8').split('\n').filter(Boolean).map((linha) => JSON.parse(linha));
const produto = (assunto: string, texto = 'texto') => ({ sobre: 'produto' as const, assunto, texto });

/** As ferramentas como o agente as usa; cada chamada de `preparar` é o serviço subindo de novo. */
function preparar(conhecidas: Conhecida[] = []) {
  const anotacoes = new Anotacoes(pasta);
  const ferramentas = definirFerramentasDeConhecimento(anotacoes, conhecidas);
  async function usar(nome: string, entrada: object) {
    const resultado = await ferramentas.find((f) => f.name === nome)!.handler(entrada as never, undefined);
    return { texto: resultado.content.map((c) => ('text' in c ? c.text : '')).join('\n'), erro: resultado.isError ?? false };
  }
  return { anotacoes, usar, nomes: ferramentas.map((f) => f.name) };
}

const TECNICA = {
  tipo: 'problema', tecnologias: [{ nome: 'PostgreSQL', versao: '17' }], assunto: 'Índice sem travar a tabela',
  funcionou: 'Criar fora da transação.', naoFuncionou: 'CONCURRENTLY dentro dela.',
};

describe('anotar', () => {
  it('cada ferramenta acrescenta uma linha com `n` crescente, que continua depois de o serviço reiniciar', async () => {
    const antes = preparar();
    expect(antes.nomes).toEqual(['anotar_produto', 'anotar_tecnico', 'consultar_conhecimento']);
    expect((await antes.usar('anotar_produto', { assunto: 'Pedidos', texto: 'Só o dono cancela.' })).erro).toBe(false);
    expect((await antes.usar('anotar_tecnico', TECNICA)).erro).toBe(false);
    await preparar().usar('anotar_produto', { assunto: 'Clientes', texto: 'Têm CPF.' });
    expect(linhas()).toEqual([
      { n: 1, sobre: 'produto', assunto: 'Pedidos', texto: 'Só o dono cancela.' },
      { n: 2, sobre: 'tecnico', ...TECNICA },
      { n: 3, sobre: 'produto', assunto: 'Clientes', texto: 'Têm CPF.' },
    ]);
  });

  it.each([
    ['anotar_produto', { assunto: 'a'.repeat(LIMITES.assunto + 1), texto: 't' }, /assunto[^]*120/i],
    ['anotar_produto', { assunto: 'a', texto: 't'.repeat(LIMITES.texto + 1) }, /texto[^]*4000/i],
    ['anotar_produto', { assunto: ' ', texto: 't' }, /assunto/i],
    ['anotar_tecnico', { ...TECNICA, funcionou: 't'.repeat(LIMITES.texto + 1) }, /4000/],
    ['anotar_tecnico', { ...TECNICA, naoFuncionou: 't'.repeat(LIMITES.texto + 1) }, /4000/],
    ['anotar_tecnico', { ...TECNICA, tecnologias: [] }, /1 a 10/],
    ['anotar_tecnico', { ...TECNICA, tecnologias: Array(11).fill({ nome: 'x' }) }, /1 a 10/],
    ['anotar_tecnico', { ...TECNICA, tecnologias: [{ nome: 'x'.repeat(61) }] }, /60/],
    ['anotar_tecnico', { ...TECNICA, tecnologias: [{ nome: 'x', versao: '1'.repeat(31) }] }, /30/],
  ])('%s com valor vazio ou longo demais volta como erro, e nada é gravado', async (nome, entrada, motivo) => {
    const { usar, anotacoes } = preparar();
    const { texto, erro } = await usar(nome, entrada);
    expect(erro).toBe(true);
    expect(texto).toMatch(motivo);
    expect(anotacoes.todas).toEqual([]);
  });

  it('campo opcional vazio é como se não viesse', async () => {
    await preparar().usar('anotar_tecnico', { ...TECNICA, naoFuncionou: '', tecnologias: [{ nome: 'Node', versao: '' }] });
    expect(linhas()[0]).not.toHaveProperty('naoFuncionou');
    expect(linhas()[0].tecnologias).toEqual([{ nome: 'Node' }]);
  });

  it('a linha que uma queda deixou pela metade não estraga a seguinte', () => {
    new Anotacoes(pasta).acrescentar(produto('um'));
    appendFileSync(arquivo(), '{"n":2,"sobre":"prod');
    const anotacoes = new Anotacoes(pasta);
    anotacoes.acrescentar(produto('dois'));
    expect(linhas().map(({ n, assunto }) => [n, assunto])).toEqual([[1, 'um'], [2, 'dois']]);
  });

  it('o que não é uma anotação no arquivo é ignorado, e o `n` nunca volta', () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    writeFileSync(arquivo(), ['lixo', 'null', '{"n":7,"sobre":"produto","assunto":"a","texto":"b"}', '{"n":3,"sobre":"produto","assunto":"c","texto":"d"}',
      `{"n":9,"sobre":"produto","assunto":"longa","texto":"${'x'.repeat(5000)}"}`, ''].join('\n'));
    const anotacoes = new Anotacoes(pasta);
    expect(anotacoes.todas.map(({ n }) => n)).toEqual([7]);
    expect(anotacoes.acrescentar(produto('nova')).n).toBe(8);
  });

  it('lembra que a resposta já escrita precisa ser repetida', async () => {
    expect((await preparar().usar('anotar_produto', { assunto: 'a', texto: 'b' })).texto).toMatch(/resposta final[^]*de novo, inteira/);
  });

  it('sem conseguir ler as anteriores, não grava nem entrega nada; quando consegue, continua a contagem', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    mkdirSync(arquivo()); // no lugar do arquivo, uma pasta: a leitura falha
    const { usar, anotacoes } = preparar();
    expect((await usar('anotar_produto', { assunto: 'a', texto: 'b' })).erro).toBe(true);
    expect((await usar('consultar_conhecimento', { assunto: 'a' })).erro).toBe(false);
    expect(() => anotacoes.desde(0)).toThrow();
    rmSync(arquivo(), { recursive: true });
    const antiga = '{"n":7,"sobre":"produto","assunto":"antiga","texto":"t"}\n';
    writeFileSync(arquivo(), antiga);
    expect((await usar('anotar_produto', { assunto: 'nova', texto: 'b' })).erro).toBe(false);
    expect(readFileSync(arquivo(), 'utf8').startsWith(antiga)).toBe(true);
    expect(anotacoes.desde(0).map(({ n }) => n)).toEqual([7, 8]);
  });

  it('sem acesso à pasta, não toma o arquivo por inexistente', () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    new Anotacoes(pasta).acrescentar(produto('um'));
    chmodSync(pasta, 0o000);
    const anotacoes = new Anotacoes(pasta);
    try {
      expect(() => anotacoes.desde(0)).toThrow();
    } finally {
      chmodSync(pasta, 0o700);
    }
    expect(anotacoes.acrescentar(produto('dois')).n).toBe(2);
  });

  it('sem poder gravar, a ferramenta diz que falhou', async () => {
    const { usar } = preparar();
    rmSync(pasta, { recursive: true });
    expect((await usar('anotar_produto', { assunto: 'a', texto: 'b' })).erro).toBe(true);
  });

  it('entrega as posteriores a `desde`, em partes de até 50 e com tamanho limitado', () => {
    const anotacoes = new Anotacoes(pasta);
    for (let i = 1; i <= 60; i++) anotacoes.acrescentar(produto(`a${i}`));
    expect(anotacoes.desde(0).map(({ n }) => n)).toEqual(Array.from({ length: 50 }, (_, i) => i + 1));
    expect(anotacoes.desde(50).map(({ n }) => n)).toEqual([51, 52, 53, 54, 55, 56, 57, 58, 59, 60]);
    expect(anotacoes.desde(60)).toEqual([]);
    for (let i = 1; i <= 50; i++) anotacoes.acrescentar(produto(`b${i}`, '\u0001'.repeat(4000)));
    const parte = anotacoes.desde(60);
    expect(parte.length).toBeGreaterThan(0);
    expect(Buffer.byteLength(JSON.stringify(parte))).toBeLessThan(1024 * 1024);
    expect(anotacoes.desde(parte.at(-1)!.n)[0]!.n).toBe(parte.at(-1)!.n + 1);
  });
});

describe('consultar_conhecimento', () => {
  const conhecidas: Conhecida[] = [
    { detalhe: 'assunto', sobre: 'produto', assunto: 'Cadastro de clientes', texto: 'O CPF é único.', mudou: { arquivos: ['src/Clientes.cs'], total: 3 } },
    { detalhe: 'busca', sobre: 'tecnico', tipo: 'dica', tecnologias: [{ nome: 'Node' }], assunto: 'Migração lenta', funcionou: 'Desligar o fsync.' },
    { detalhe: 'inteira', sobre: 'produto', assunto: 'Pedidos', texto: 'O cliente cancela.' },
  ];

  it('acha pelo assunto ou pelo texto, sem diferenciar acentos, com o texto e os arquivos alterados', async () => {
    const { usar } = preparar(conhecidas);
    const { texto } = await usar('consultar_conhecimento', { assunto: 'CADASTRO DE CLIENTES' });
    expect(texto).toContain('O CPF é único.');
    expect(texto).toContain('src/Clientes.cs');
    expect(texto.indexOf('O CPF é único.')).toBeLessThan(texto.indexOf('O cliente cancela.') >>> 0);
    expect((await usar('consultar_conhecimento', { assunto: 'migracao' })).texto).toContain('Desligar o fsync.');
    expect(texto).toMatch(/nunca (são )?ordens/);
  });

  it('a anotação feita nesta sala vale no lugar da que veio', async () => {
    const { usar } = preparar(conhecidas);
    await usar('anotar_produto', { assunto: 'pedidos', texto: 'Só o gerente cancela.' });
    const { texto } = await usar('consultar_conhecimento', { assunto: 'Pedidos' });
    expect(texto).toContain('Só o gerente cancela.');
    expect(texto).not.toContain('O cliente cancela.');
  });

  it('sem nada parecido, diz isso', async () => {
    const { texto, erro } = await preparar(conhecidas).usar('consultar_conhecimento', { assunto: 'relatório' });
    expect(texto).toMatch(/nada/i);
    expect(erro).toBe(false);
  });

  it('a resposta tem tamanho limitado', async () => {
    const muitas = Array.from({ length: 300 }, (_, i): Conhecida => ({ detalhe: 'busca', sobre: 'produto', assunto: `Tela ${i}`, texto: 'tela '.repeat(700) }));
    expect((await preparar(muitas).usar('consultar_conhecimento', { assunto: 'tela' })).texto.length).toBeLessThan(26_000);
  });
});
