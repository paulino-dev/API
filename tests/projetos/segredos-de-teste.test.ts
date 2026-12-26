import { randomBytes } from 'node:crypto';
import { rmSync } from 'node:fs';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { abrirBanco, type Banco } from '../../src/banco/banco.js';
import { ErroDeProjeto, Projetos } from '../../src/projetos/projetos.js';
import { criarCifra } from '../../src/seguranca/cifra.js';
import { criarEsquemaDeTeste, type EsquemaDeTeste } from '../apoio/banco-de-teste.js';
import { CHAVES, criarRaizDeTeste, DADOS } from '../apoio/projeto-de-teste.js';

let raiz: string;
let esquema: EsquemaDeTeste | undefined;
let banco: Banco;
let projetos: Projetos;
beforeAll(async () => {
  raiz = criarRaizDeTeste();
  esquema = await criarEsquemaDeTeste();
  banco = await abrirBanco(esquema.url);
  projetos = new Projetos(banco, criarCifra(randomBytes(32)), raiz);
});
afterAll(async () => {
  await banco?.fechar();
  await esquema?.apagar();
  rmSync(raiz, { recursive: true, force: true });
});
beforeEach(() => banco.consultar('TRUNCATE projetos CASCADE'));
afterEach(() => vi.restoreAllMocks());

const VALOR = `  "valor' $HOME #1 \\ ação\t`;
const DOIS = { CHAVE_DE_PAGAMENTO: VALOR, SENHA_DO_PACOTE: 'senha-inventada-123' };
const nomes = async () => (await projetos.listar())[0]!.segredosDeTeste;
async function erroDe(tarefa: Promise<unknown>): Promise<ErroDeProjeto> {
  const erro = await tarefa.then(() => expect.unreachable(), (e: unknown) => e);
  expect(erro).toBeInstanceOf(ErroDeProjeto);
  return erro as ErroDeProjeto;
}

describe('segredos de teste', () => {
  it('voltam exatos só por `segredosDeTeste`: a tabela os tem cifrados, e a lista, só os nomes', async () => {
    const criado = await projetos.criar({ ...DADOS, segredosDeTeste: DOIS });
    expect(await projetos.segredosDeTeste('loja')).toEqual(DOIS);
    expect(await nomes()).toEqual(['CHAVE_DE_PAGAMENTO', 'SENHA_DO_PACOTE']);
    const visivel = JSON.stringify([criado, await projetos.obter('loja'), await projetos.listar(), await banco.consultar('SELECT * FROM projetos')]);
    for (const valor of Object.values(DOIS)) expect(visivel).not.toContain(JSON.stringify(valor).slice(1, -1));
  });

  it('sem nenhum, não há o que devolver', async () => {
    await projetos.criar(DADOS);
    expect(await projetos.segredosDeTeste('loja')).toEqual({});
    expect(await nomes()).toEqual([]);
    await expect(projetos.segredosDeTeste('nenhum')).rejects.toBeInstanceOf(ErroDeProjeto);
  });

  it('ao alterar, o vazio mantém o valor, `null` tira, e o que não foi citado não muda', async () => {
    await projetos.criar({ ...DADOS, segredosDeTeste: { ...DOIS, FICA: 'valor-que-fica' } });
    await projetos.alterar('loja', { segredosDeTeste: { CHAVE_DE_PAGAMENTO: '', SENHA_DO_PACOTE: null, NOVO: 'novo valor' } });
    expect(await projetos.segredosDeTeste('loja')).toEqual({ CHAVE_DE_PAGAMENTO: VALOR, FICA: 'valor-que-fica', NOVO: 'novo valor' });
    await projetos.alterar('loja', { nome: 'Outra' });
    expect(await nomes()).toEqual(['CHAVE_DE_PAGAMENTO', 'FICA', 'NOVO']);
  });

  it.each<[string, unknown, RegExp]>([
    ['minúscula', { chave: 'valor-inventado' }, /letras maiúsculas/],
    ['número no começo', { '1A': 'valor-inventado' }, /letras maiúsculas/],
    ['acento', { AÇÃO: 'valor-inventado' }, /letras maiúsculas/],
    ['quebra de linha no nome', { 'A\n': 'valor-inventado' }, /letras maiúsculas/],
    ['nome vazio', { '': 'valor-inventado' }, /letras maiúsculas/],
    ['nome do sistema', { PATH: 'valor-inventado' }, /PATH.*sistema/],
    ['nome que o sistema interpreta', { LD_PRELOAD: 'valor-inventado' }, /LD_PRELOAD.*sistema/],
    ['quebra de linha', { A: 'valor-\ninventado' }, /^A: .*quebra de linha/],
    ['caractere nulo', { A: 'valor-\0inventado' }, /^A: .*controle/],
    ['metade de um caractere', { A: 'valor-\ud800inventado' }, /^A: /],
    ['grande demais', { A: `valor-inventado${'é'.repeat(2048)}` }, /^A: .*4 KB/],
    ['novo sem valor', { A: '' }, /^A: .*valor/],
    ['outro tipo', { A: 12345 }, /^A: /],
    ['lista', ['valor-inventado'], /inválid/],
    ['mais de 20', Object.fromEntries(Array.from({ length: 21 }, (_, i) => [`A${i}`, 'valor-inventado'])), /20/],
  ])('recusa %s, no campo dele e sem repetir o valor', async (_, segredosDeTeste, motivo) => {
    const erro = await erroDe(projetos.criar({ ...DADOS, segredosDeTeste: segredosDeTeste as Record<string, string> }));
    expect(erro).toMatchObject({ campo: 'segredosDeTeste', message: expect.stringMatching(motivo) });
    expect(erro.message).not.toContain('inventado');
    expect(await projetos.listar()).toEqual([]);
  });

  it('aceita 20 de 4 KB, e o limite conta os que já estavam', async () => {
    const vinte = Object.fromEntries(Array.from({ length: 20 }, (_, i) => [`A${i}`, 'x'.repeat(4096)]));
    await projetos.criar({ ...DADOS, segredosDeTeste: vinte });
    expect(await projetos.segredosDeTeste('loja')).toEqual(vinte);
    expect((await erroDe(projetos.alterar('loja', { segredosDeTeste: { MAIS: 'outro-valor' } }))).campo).toBe('segredosDeTeste');
    await projetos.alterar('loja', { segredosDeTeste: { A0: null, MAIS: 'outro-valor' } });
    expect(await nomes()).toHaveLength(20);
  });

  it('os protegidos vão com as chaves para o filtro e para o envio; os curtos, não', async () => {
    await projetos.criar({ ...DADOS, ...CHAVES, segredosDeTeste: { ...DOIS, CURTO: 'test', COMUM: 'postgres', COM_ESPACOS: `  true${' '.repeat(20)}` } });
    expect((await projetos.comSegredos('loja')).segredos).toEqual([...Object.values(CHAVES), ...Object.values(DOIS)]);
    expect(await projetos.acessoAoGithub('loja')).toMatchObject({ chave: CHAVES.github, segredos: Object.values(DOIS) });
  });

  it('o que não pode ser lido não conta como ausente: quem protege o envio para, e o registro diz qual, sem o valor', async () => {
    await projetos.criar({ ...DADOS, ...CHAVES, segredosDeTeste: DOIS });
    await banco.consultar(`UPDATE projetos SET segredos_de_teste = segredos_de_teste || '{"SENHA_DO_PACOTE": "estragado"}'`);
    const avisar = vi.spyOn(console, 'warn').mockImplementation(() => {});
    for (const ler of [() => projetos.acessoAoGithub('loja'), () => projetos.comSegredos('loja'), () => projetos.segredosDeTeste('loja')]) {
      const { message } = await erroDe(ler());
      expect(message).toMatch(/não pôde ser lido.*SENHA_DO_PACOTE/);
      expect(message).not.toContain('CHAVE_DE_PAGAMENTO');
    }
    expect(avisar).toHaveBeenCalledTimes(3);
    expect(JSON.stringify(avisar.mock.calls)).toMatch(/SENHA_DO_PACOTE.*"loja\\"|"loja\\".*SENHA_DO_PACOTE/);
    expect(JSON.stringify(avisar.mock.calls)).not.toMatch(/estragado|valor'/);
    expect(await nomes()).toEqual(['CHAVE_DE_PAGAMENTO', 'SENHA_DO_PACOTE']); // a lista abre, para cadastrar de novo
    await projetos.alterar('loja', { segredosDeTeste: { SENHA_DO_PACOTE: 'outra-senha-456' } });
    expect((await projetos.acessoAoGithub('loja')).segredos).toEqual([VALOR, 'outra-senha-456']);
  });
});

describe('aConferir', () => {
  it('ao criar, tudo é novo; as chaves vêm sem os espaços das pontas', async () => {
    expect(await projetos.aConferir({ ...DADOS, github: ` ${CHAVES.github}\n`, anthropic: CHAVES.anthropic })).toEqual([
      { repositorio: DADOS.repositorio, branch: 'main', mudou: ['repositorio', 'branch', 'github', 'anthropic'] }, CHAVES,
    ]);
    expect(await projetos.listar()).toEqual([]);
  });

  it('ao alterar, só o que é diferente do que está guardado, com a chave que já existe', async () => {
    await projetos.criar({ ...DADOS, ...CHAVES });
    const mudou = async (dados: object) => {
      const [{ mudou }, chaves] = await projetos.aConferir(dados, 'loja');
      return [mudou, chaves];
    };
    expect(await mudou({ nome: 'Outra' })).toEqual([[], {}]);
    expect(await mudou({ branch: 'main', repositorio: 'https://github.com/Exemplo/loja', github: '' })).toEqual([[], {}]);
    expect(await mudou({ branch: 'homologacao' })).toEqual([['branch'], { github: CHAVES.github }]);
    expect(await mudou({ anthropic: 'sk-ant-outra' })).toEqual([['anthropic'], { anthropic: 'sk-ant-outra' }]);
    expect(await mudou({ repositorio: 'https://github.com/exemplo/outra', github: 'ghp_outra' })).toEqual([['repositorio', 'github'], { github: 'ghp_outra' }]);
  });

  it('o que está errado é dito antes de qualquer pergunta, e a chave guardada não é entregue para outro repositório', async () => {
    await projetos.criar({ ...DADOS, ...CHAVES });
    const recusas: [object, string | undefined, string][] = [
      [{ ...DADOS, repositorio: 'https://exemplo.com/x/y' }, undefined, 'repositorio'],
      [{ ...DADOS, nome: undefined }, undefined, 'nome'],
      [{ ...DADOS, github: CHAVES.anthropic }, undefined, 'github'],
      [{ repositorio: 'https://github.com/exemplo/outra' }, 'loja', 'github'],
      [{ github: CHAVES.anthropic }, 'loja', 'github'],
      [{ anthropic: CHAVES.github }, 'loja', 'anthropic'],
    ];
    for (const [dados, id, campo] of recusas) expect((await erroDe(projetos.aConferir(dados as typeof DADOS, id))).campo).toBe(campo);
    expect((await erroDe(projetos.aConferir({ nome: 'X' }, 'nenhum'))).campo).toBeUndefined();
  });

  it('a chave trocada também não é gravada por quem não conferiu', async () => {
    expect(await erroDe(projetos.criar({ ...DADOS, github: CHAVES.anthropic }))).toMatchObject({ campo: 'github', message: expect.stringContaining('chave da Anthropic') });
    await projetos.criar({ ...DADOS, ...CHAVES });
    expect((await erroDe(projetos.alterar('loja', { anthropic: CHAVES.github }))).campo).toBe('anthropic');
    expect(await projetos.chaves('loja')).toEqual(CHAVES);
  });

  it('se a chave guardada não puder ser lida, a branch nova é aceita sem conferir', async () => {
    await projetos.criar({ ...DADOS, ...CHAVES });
    const outra = new Projetos(banco, criarCifra(randomBytes(32)), raiz);
    expect(await outra.aConferir({ branch: 'homologacao' }, 'loja')).toEqual([expect.objectContaining({ mudou: ['branch'] }), {}]);
  });
});
