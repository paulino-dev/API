import { execFileSync } from 'node:child_process';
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
    ['nome que muda o shell', { SHELLOPTS: 'valor-inventado' }, /SHELLOPTS.*sistema/],
    ['nome que muda todo programa em Node', { NODE_OPTIONS: 'valor-inventado' }, /NODE_OPTIONS.*sistema/],
    ['nome das senhas de demonstração', { DEMONSTRACAO_SENHA_1: 'valor-inventado' }, /DEMONSTRACAO_SENHA_1.*sistema/],
    ['nome que o desfazer usa', { COMMIT_ANTERIOR: 'valor-inventado' }, /COMMIT_ANTERIOR.*sistema/],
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

  it('dos nomes parecidos com os do sistema, recusa só os que são', async () => {
    const daAplicacao = { LD_SDK_KEY: 'valor-inventado', COMP_ID: 'valor-inventado', EPOCH_LENGTH: 'valor-inventado' };
    await projetos.criar({ ...DADOS, segredosDeTeste: daAplicacao });
    expect(await projetos.segredosDeTeste('loja')).toEqual(daAplicacao);
    for (const nome of ['LD_LIBRARY_PATH', 'LD_AUDIT', 'LD_DEBUG_OUTPUT', 'COMP_WORDBREAKS', 'EPOCHREALTIME', 'EPOCHSECONDS']) {
      expect((await erroDe(projetos.alterar('loja', { segredosDeTeste: { [nome]: 'valor-inventado' } }))).message, nome).toMatch(/sistema/);
    }
  });

  it('recusa todo nome que o bash não deixa mudar', async () => {
    const saida = execFileSync('bash', ['-c', 'readonly -p'], { encoding: 'utf8' });
    const nomes = [...saida.matchAll(/^declare -\w+ (\w+)/gm)].map(([, nome]) => nome!);
    expect(nomes).toContain('SHELLOPTS');
    for (const nome of nomes) expect((await erroDe(projetos.criar({ ...DADOS, segredosDeTeste: { [nome]: 'valor-inventado' } }))).message, nome).toMatch(/sistema/);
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

  it('um segredo igual a uma chave do projeto é recusado, ao salvar qualquer um dos dois', async () => {
    const igual = /chave do projeto/;
    expect(await erroDe(projetos.criar({ ...DADOS, ...CHAVES, segredosDeTeste: { A: ` ${CHAVES.anthropic}` } }))).toMatchObject({ campo: 'segredosDeTeste', message: expect.stringMatching(igual) });
    await projetos.criar({ ...DADOS, ...CHAVES, segredosDeTeste: { A: 'ghp_de_pacotes' } });
    const comSegredo = await erroDe(projetos.alterar('loja', { segredosDeTeste: { B: CHAVES.github } }));
    expect(comSegredo).toMatchObject({ campo: 'segredosDeTeste', message: expect.stringMatching(/^B: .*chave do projeto/) });
    const comChave = await erroDe(projetos.alterar('loja', { github: 'ghp_de_pacotes' }));
    expect(comChave).toMatchObject({ campo: 'github', message: expect.stringMatching(/segredo de teste A/) });
    expect(comSegredo.message + comChave.message).not.toMatch(/ghp_|sk-ant/);
  });

  it('nem um valor já trocado ou removido pode virar chave: as salas abertas ainda podem tê-lo', async () => {
    await projetos.criar({ ...DADOS, ...CHAVES, segredosDeTeste: { A: 'ghp_de_pacotes', B: 'sk-ant-de-teste' } });
    const recusadas = [await erroDe(projetos.alterar('loja', { github: 'ghp_de_pacotes', segredosDeTeste: { A: null } }))];
    await projetos.alterar('loja', { segredosDeTeste: { A: null, B: 'outro-valor-456' } });
    recusadas.push(await erroDe(projetos.alterar('loja', { github: 'ghp_de_pacotes' })), await erroDe(projetos.alterar('loja', { anthropic: 'sk-ant-de-teste' })));
    expect(recusadas.map(({ campo }) => campo)).toEqual(['github', 'github', 'anthropic']);
    for (const { message } of recusadas) expect(message).toMatch(/^(?!.*(ghp_|sk-ant)).*já foi um segredo de teste/);
    expect(await projetos.chaves('loja')).toEqual(CHAVES);
  });
});

describe('os valores trocados ou removidos', () => {
  const procurados = async () => (await projetos.acessoAoGithub('loja')).segredos;
  const guardados = async () => (await banco.consultar<{ antigos: string[] }>('SELECT segredos_antigos AS antigos FROM projetos'))[0]!.antigos;

  it('continuam sendo procurados no que sai, também depois de mudar o repositório, e não vão às salas nem à tela', async () => {
    await projetos.criar({ ...DADOS, ...CHAVES, segredosDeTeste: DOIS });
    await projetos.alterar('loja', { segredosDeTeste: { SENHA_DO_PACOTE: 'outra-senha-456', CHAVE_DE_PAGAMENTO: null } });
    await projetos.alterar('loja', { repositorio: 'https://github.com/exemplo/outra', github: 'ghp_outra' });
    expect(await procurados()).toEqual(['outra-senha-456', DOIS.SENHA_DO_PACOTE, VALOR]);
    expect((await projetos.comSegredos('loja')).segredos).toEqual(expect.arrayContaining([DOIS.SENHA_DO_PACOTE, VALOR]));
    expect(await projetos.segredosDeTeste('loja')).toEqual({ SENHA_DO_PACOTE: 'outra-senha-456' });
    const visivel = JSON.stringify([await projetos.listar(), await projetos.obter('loja'), await guardados()]);
    expect(visivel).not.toMatch(/antigos|senha-inventada/);
  });

  it('ficam os 50 últimos, sem repetir, e sem os que são curtos demais para procurar', async () => {
    await projetos.criar({ ...DADOS, ...CHAVES, segredosDeTeste: { A: 'valor-numero-0' } });
    for (let i = 1; i <= 52; i++) await projetos.alterar('loja', { segredosDeTeste: { A: `valor-numero-${i}` } });
    expect(await procurados()).toEqual(['valor-numero-52', ...Array.from({ length: 50 }, (_, i) => `valor-numero-${i + 2}`)]);
    for (const A of ['valor-numero-10', 'curto', 'valor-numero-10', 'valor-numero-10']) await projetos.alterar('loja', { segredosDeTeste: { A } });
    expect((await procurados()).filter((valor) => valor === 'valor-numero-10')).toHaveLength(1);
    expect(await procurados()).not.toContain('curto');
    await projetos.alterar('loja', { segredosDeTeste: { A: null } });
    expect((await procurados()).at(-1)).toBe('valor-numero-10');
    expect(await guardados()).toHaveLength(50);
  });

  it('o que não podia ser lido não pode ser procurado: quem o troca ou remove fica sabendo', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    await projetos.criar({ ...DADOS, ...CHAVES, segredosDeTeste: DOIS });
    await banco.consultar(`UPDATE projetos SET segredos_de_teste = '{"A": "estragado", "B": "estragado"}'`);
    for (const [mudanca, nome] of [[{ A: 'valor-novo-123' }, 'A'], [{ B: null }, 'B']] as const) {
      const { avisos } = await projetos.alterar('loja', { segredosDeTeste: mudanca });
      expect(avisos).toEqual([expect.stringMatching(new RegExp(`valor antigo de ${nome} .*não .*lido`))]);
      expect(avisos![0]).toMatch(/chave do GitHub for trocada.*já encerrada.*plataforma reiniciar/);
    }
    expect(await procurados()).toEqual(['valor-novo-123']);
    expect((await projetos.alterar('loja', { segredosDeTeste: { A: null } })).avisos).toBeUndefined();
  });

  it('se um dos já removidos não puder ser lido, nada sai até alguém mudar os segredos, e isso é dito', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    await projetos.criar({ ...DADOS, ...CHAVES });
    await banco.consultar(`UPDATE projetos SET segredos_antigos = '["estragado"]'`);
    expect((await erroDe(procurados())).message).toMatch(/já removido/);
    expect(await projetos.segredosDeTeste('loja')).toEqual({}); // a sala nova não depende dele
    expect((await projetos.alterar('loja', { segredosDeTeste: { A: 'valor-novo-123' } })).avisos).toEqual([expect.stringMatching(/já removido/)]);
    expect(await procurados()).toEqual(['valor-novo-123']);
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

  it('os segredos de teste errados também são ditos antes, e as duas chaves trocadas, de uma vez', async () => {
    await projetos.criar({ ...DADOS, ...CHAVES });
    for (const segredosDeTeste of [{ minusculo: 'x' }, { A: CHAVES.github }] as Record<string, string>[]) {
      expect((await erroDe(projetos.aConferir({ segredosDeTeste }, 'loja'))).campo).toBe('segredosDeTeste');
      expect((await erroDe(projetos.aConferir({ ...DADOS, ...CHAVES, segredosDeTeste }))).campo).toBe('segredosDeTeste');
    }
    const trocadas = { github: CHAVES.anthropic, anthropic: CHAVES.github };
    for (const erro of [await erroDe(projetos.aConferir({ ...DADOS, ...trocadas })), await erroDe(projetos.aConferir(trocadas, 'loja'))]) {
      expect(erro.problemas?.map(({ campo }) => campo)).toEqual(['github', 'anthropic']);
    }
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
