import { randomBytes } from 'node:crypto';
import { rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { abrirBanco, type Banco } from '../../src/banco/banco.js';
import { importarProjeto } from '../../src/projetos/importar.js';
import { Projetos } from '../../src/projetos/projetos.js';
import { criarCifra } from '../../src/seguranca/cifra.js';
import { criarEsquemaDeTeste, type EsquemaDeTeste } from '../apoio/banco-de-teste.js';
import { CHAVES, criarRaizDeTeste, DADOS } from '../apoio/projeto-de-teste.js';

const ambiente = { GITHUB_TOKEN: CHAVES.github, ANTHROPIC_API_KEY: CHAVES.anthropic };

let raiz: string;
let caminho: string;
let esquema: EsquemaDeTeste | undefined;
let banco: Banco;
let projetos: Projetos;
beforeAll(async () => {
  raiz = criarRaizDeTeste();
  caminho = join(raiz, 'config/projeto.json');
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

const gravar = (conteudo: unknown) =>
  writeFileSync(caminho, typeof conteudo === 'string' ? conteudo : JSON.stringify(conteudo));

describe('importarProjeto', () => {
  it('grava o projeto com as chaves e diz que as três fontes podem ser apagadas', async () => {
    gravar(DADOS);
    const mensagem = await importarProjeto(projetos, caminho, ambiente);
    expect(await projetos.obter('loja')).toEqual({ ...DADOS, ativo: true });
    expect(await projetos.chaves('loja')).toEqual(CHAVES);
    for (const fonte of ['config/projeto.json', 'GITHUB_TOKEN', 'ANTHROPIC_API_KEY']) expect(mensagem).toContain(fonte);
    for (const chave of Object.values(CHAVES)) expect(mensagem).not.toContain(chave);
  });

  it('sem modelo e teto no arquivo, usa os padrões', async () => {
    gravar({ ...DADOS, modelo: undefined, tetoPorSalaUsd: undefined });
    await importarProjeto(projetos, caminho, ambiente);
    expect(await projetos.obter('loja')).toMatchObject({ modelo: 'claude-opus-5-6', tetoPorSalaUsd: 10 });
  });

  it('na segunda vez avisa e não altera nada, mesmo já sem as chaves no ambiente', async () => {
    gravar(DADOS);
    await importarProjeto(projetos, caminho, ambiente);
    gravar({ ...DADOS, nome: 'Outro nome' });
    expect(await importarProjeto(projetos, caminho, {})).toMatch(/"loja" já existe.*[Nn]ada foi alterado/);
    expect(await projetos.obter('loja')).toMatchObject({ nome: 'Loja' });
    expect(await projetos.chaves('loja')).toEqual(CHAVES);
  });

  it.each(['GITHUB_TOKEN', 'ANTHROPIC_API_KEY'])('recusa a falta de %s, citando a variável', async (variavel) => {
    gravar(DADOS);
    await expect(importarProjeto(projetos, caminho, { ...ambiente, [variavel]: '' })).rejects.toThrow(variavel);
    expect(await projetos.listar()).toEqual([]);
  });

  it('recusa o arquivo ausente, malformado ou com campo inválido, dizendo onde está o problema', async () => {
    rmSync(caminho, { force: true });
    await expect(importarProjeto(projetos, caminho, ambiente)).rejects.toThrow(caminho);
    gravar('{ "id": ');
    await expect(importarProjeto(projetos, caminho, ambiente)).rejects.toThrow(`não é um JSON válido: ${caminho}`);
    for (const [campo, valor] of [['id', undefined], ['id', 'Loja'], ['modelo', 'claude-x'], ['tetoPorSalaUsd', '10']]) {
      gravar({ ...DADOS, [campo!]: valor });
      await expect(importarProjeto(projetos, caminho, ambiente), campo).rejects.toThrow(`"${campo}"`);
    }
  });
});
