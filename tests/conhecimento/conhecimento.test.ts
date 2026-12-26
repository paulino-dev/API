import { randomBytes, randomUUID } from 'node:crypto';
import { rmSync } from 'node:fs';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { setTimeout as esperar } from 'node:timers/promises';
import { abrirBanco, type Banco } from '../../src/banco/banco.js';
import { Conhecimento, ErroDeConhecimento, type Anotacao, type Origem, type Tecnologia } from '../../src/conhecimento/conhecimento.js';
import { Projetos } from '../../src/projetos/projetos.js';
import { criarCifra } from '../../src/seguranca/cifra.js';
import { criarEsquemaDeTeste, type EsquemaDeTeste } from '../apoio/banco-de-teste.js';
import { CHAVES, criarRaizDeTeste, DADOS } from '../apoio/projeto-de-teste.js';

let raiz: string;
let esquema: EsquemaDeTeste | undefined;
let banco: Banco;
let projetos: Projetos;
let conhecimento: Conhecimento;
beforeAll(async () => {
  raiz = criarRaizDeTeste();
  esquema = await criarEsquemaDeTeste();
  banco = await abrirBanco(esquema.url);
  projetos = new Projetos(banco, criarCifra(randomBytes(32)), raiz);
  conhecimento = new Conhecimento(banco, projetos);
});
afterAll(async () => {
  await banco?.fechar();
  await esquema?.apagar();
  rmSync(raiz, { recursive: true, force: true });
});
beforeEach(async () => {
  await banco.consultar('TRUNCATE usuarios, projetos CASCADE');
  const [{ id }] = await banco.consultar<{ id: string }>(
    `INSERT INTO usuarios (nome, email, resumo_da_senha, papel) VALUES ('Ana', 'ana@exemplo.com', 'r', 'cliente') RETURNING id`) as [{ id: string }];
  for (const [projeto, nome] of [['pomar', 'Pomar Azul'], ['horta', 'Horta Verde']] as const) {
    await projetos.criar({ ...DADOS, ...CHAVES, id: projeto, nome, repositorio: `https://github.com/exemplo/${projeto}-web.git` });
    for (const n of [1, 2]) {
      await banco.consultar(`INSERT INTO salas (id, projeto_id, usuario_id, branch, teto_usd) VALUES ($1, $2, $3, 'main', 10)`, [`${projeto}${n}`, projeto, id]);
    }
    await banco.consultar(
      `INSERT INTO preparos (id, projeto_id, tipo, repositorio, branch, modelo, teto_usd) VALUES ($1, $2, 'completo', 'r', 'main', 'm', 10)`,
      [projeto === 'pomar' ? 'abcdef01' : 'abcdef02', projeto]);
  }
});

const daSala = (projetoId = 'pomar', n = 1, commit = 'c1'): Origem => ({ projetoId, salaId: `${projetoId}${n}`, branch: 'main', commit });
const doPreparo = (projetoId = 'pomar', commit = 'c1'): Origem => ({ projetoId, preparoId: projetoId === 'pomar' ? 'abcdef01' : 'abcdef02', branch: 'main', commit });
const produto = (n: number, assunto: string, texto = 'texto'): Anotacao => ({ n, sobre: 'produto', assunto, texto });
const tecnico = (n: number, assunto: string, funcionou = 'passos', tecnologias: Tecnologia[] = [{ nome: '.NET', versao: '10' }]): Anotacao => (
  { n, sobre: 'tecnico', tipo: 'problema', tecnologias, assunto, funcionou }
);
const receber = async (origem: Origem, ...anotacoes: Anotacao[]) => (await conhecimento.receber(origem, anotacoes)).recusadas;
const tudo = () => conhecimento.listar();
const unico = async () => {
  const { produto, tecnico } = await tudo();
  expect(produto.length + tecnico.length).toBe(1);
  return [...produto, ...tecnico][0]!;
};
/** Espera haver tantas consultas paradas numa trava, neste esquema. */
async function presas(quantas: number) {
  for (;;) {
    const [{ n }] = await banco.consultar<{ n: number }>(
      `SELECT count(*)::int AS n FROM pg_stat_activity WHERE wait_event_type = 'Lock' AND query LIKE '%FOR %UPDATE%'
       AND pid IN (SELECT pid FROM pg_locks WHERE relation IN ('projetos'::regclass, 'conhecimento_tecnico'::regclass))`) as [{ n: number }];
    if (n >= quantas) return;
    await esperar(10);
  }
}
const paraOutro = async (projeto = 'horta') => (await conhecimento.tecnicoPara(projeto, [])).map(({ funcionou }) => funcionou);

describe('receber', () => {
  it.each([['trocado', 'outra-senha-456'], ['removido', null]])('a sala aberta antes não anota o segredo de teste que foi %s depois', async (_como, novo) => {
    await projetos.alterar('pomar', { segredosDeTeste: { SENHA_DO_PACOTE: 'senha-inventada-123' } });
    await projetos.alterar('pomar', { segredosDeTeste: { SENHA_DO_PACOTE: novo } });
    expect(await receber(daSala(), produto(1, 'Pacotes', 'usa senha-inventada-123'), produto(2, 'Outra'))).toEqual([{ n: 1, motivo: expect.stringContaining('segredo') }]);
  });

  it('o mesmo assunto, sem diferenciar maiúsculas nem acento composto, atualiza com o commit novo', async () => {
    await receber(daSala(), produto(1, 'Área  de Pedidos', 'antes'), tecnico(2, 'Migração', 'antes'));
    await receber(daSala('pomar', 2, 'c2'), produto(1, 'área de pedidos'.normalize('NFD'), 'depois'), tecnico(2, 'MIGRAÇÃO', 'depois'));
    const lista = await tudo();
    expect(lista.produto).toEqual([expect.objectContaining({ assunto: 'Área de Pedidos', texto: 'depois', commit: 'c2', salaId: 'pomar2' })]);
    expect(lista.tecnico).toEqual([expect.objectContaining({ assunto: 'Migração', funcionou: 'depois', commit: 'c2' })]);
  });

  it('o mesmo assunto com outro tipo é outra anotação', async () => {
    await receber(daSala(), tecnico(1, 'Banco'), { ...tecnico(2, 'Banco'), tipo: 'dica' } as Anotacao);
    expect((await tudo()).tecnico).toHaveLength(2);
  });

  it('o `n` já recebido é ignorado, mesmo com a anotação apagada; o cursor é de cada sala', async () => {
    await receber(daSala(), produto(1, 'a'), produto(2, 'b'));
    for (const { id } of (await tudo()).produto) await conhecimento.apagar(id);
    expect(await receber(daSala(), produto(1, 'a'), produto(2, 'b'))).toEqual([]);
    expect((await tudo()).produto).toEqual([]);
    await receber(daSala(), produto(2, 'b'), produto(3, 'c'));
    await receber(daSala('pomar', 2), produto(1, 'd'));
    expect((await conhecimento.doProduto('pomar')).map(({ assunto }) => assunto).sort()).toEqual(['c', 'd']);
  });

  it('fora de ordem, nenhuma se perde, e vale a última escrita', async () => {
    await receber(daSala(), produto(3, 'a', 'terceira'), produto(1, 'b'), produto(2, 'a', 'segunda'));
    expect((await conhecimento.doProduto('pomar')).map(({ assunto, texto }) => [assunto, texto]).sort()).toEqual([['a', 'terceira'], ['b', 'texto']]);
  });

  it('duas entregas ao mesmo tempo, da mesma sala ou de duas, não repetem nem falham', async () => {
    const mesmas = [produto(1, 'a'), tecnico(2, 'b'), produto(3, 'c')];
    await Promise.all(Array.from({ length: 8 }, (_, i) => receber(daSala('pomar', 1 + (i % 2)), ...mesmas)));
    const { produto: p, tecnico: t } = await tudo();
    expect([p.length, t.length]).toEqual([2, 1]);
    expect(p.map(({ revisao }) => revisao)).toEqual([2, 2]); // uma gravação por sala
  });

  it('a malformada é recusada com o motivo, não impede as outras e não volta', async () => {
    const ruins = [null, 'x', { n: 2, sobre: 'produto' }, { ...produto(3, 'a'), texto: 'x\0' }, { ...tecnico(4, 'a'), tecnologias: 'x' }, { ...produto(1, 'z'), n: '5' }];
    const { recusadas } = await conhecimento.receber(daSala(), [...ruins, produto(1, 'boa'), produto(6, 'também')] as Anotacao[]);
    expect(recusadas.map(({ n }) => n).sort()).toEqual([0, 0, 0, 2, 3, 4]);
    expect(recusadas.every(({ motivo }) => motivo.endsWith('.'))).toBe(true);
    expect((await conhecimento.doProduto('pomar')).map(({ assunto }) => assunto).sort()).toEqual(['boa', 'também']);
    expect(await receber(daSala(), { n: 2, sobre: 'produto' } as Anotacao)).toEqual([]);
  });

  it('as chaves do próprio projeto são recusadas pelo valor, também com uma delas faltando, sem repeti-las', async () => {
    const chave = 'valor-sem-formato-conhecido';
    await projetos.alterar('pomar', { anthropic: chave });
    await banco.consultar(`UPDATE projetos SET chave_do_github = NULL WHERE id = 'pomar'`);
    const recusadas = await receber(daSala(), produto(1, 'a', `use ${chave}`), tecnico(2, 'b', chave));
    expect(recusadas.map(({ n }) => n)).toEqual([1, 2]);
    expect(JSON.stringify(recusadas)).not.toContain(chave);
    expect(await tudo()).toMatchObject({ produto: [], tecnico: [] });
  });

  it('a sala de outro projeto, a que não existe e a origem dupla são erro de quem chama, e nada é gravado', async () => {
    for (const origem of [{ ...daSala(), salaId: 'horta1' }, { ...daSala(), salaId: 'x' }, { ...daSala(), preparoId: 'y' }, { projetoId: 'pomar', branch: 'main', commit: 'c' }]) {
      await expect(receber(origem, produto(1, 'a'))).rejects.toThrow();
    }
    expect((await tudo()).produto).toEqual([]);
  });

  it('o preparo tem o próprio cursor: o que já chegou não volta, nem depois de apagado; e o de outro projeto é recusado', async () => {
    await receber(doPreparo(), produto(1, 'a'), produto(2, 'b'));
    await banco.consultar('DELETE FROM conhecimento_do_produto');
    await receber(doPreparo(), produto(1, 'a'), produto(2, 'b'), produto(3, 'c'));
    expect((await conhecimento.doProduto('pomar')).map(({ assunto }) => assunto)).toEqual(['c']);
    await expect(receber({ ...doPreparo(), preparoId: 'abcdef02' }, produto(4, 'd'))).rejects.toThrow(/preparo abcdef02/);
  });

  it('o nome que muda enquanto a entrega espera a vez dela já vale no filtro', async () => {
    let entrega: Promise<unknown> | undefined;
    await banco.transacao(async (dentro) => {
      await dentro.consultar(`UPDATE projetos SET nome = 'Vitrine' WHERE id = 'pomar'`);
      entrega = receber(daSala(), tecnico(1, 'a', 'Abra a Vitrine.'));
      await presas(1);
    });
    expect(await entrega).toEqual([{ n: 1, motivo: expect.stringMatching(/nome do projeto/) }]);
  });

  it('o projeto tem um máximo de anotações de cada tipo: no limite, só as que existem são atualizadas', async () => {
    await banco.consultar(
      `INSERT INTO conhecimento_do_produto (projeto_id, assunto, texto, sala_id, branch, commit)
       SELECT 'pomar', 'assunto ' || i, 'x', 'pomar1', 'main', 'c' FROM generate_series(1, 199) AS i`);
    const recusadas = await receber(daSala(), produto(1, 'cabe'), produto(2, 'não cabe'), produto(3, 'Assunto 7', 'novo'), tecnico(4, 'outra lista'));
    expect(recusadas).toEqual([{ n: 2, motivo: expect.stringMatching(/200 anotações/), semLugar: true }]);
    expect((await conhecimento.doProduto('pomar')).find(({ assunto }) => assunto === 'assunto 7')!.texto).toBe('novo');
    expect(await receber(daSala('horta'), produto(1, 'a'))).toEqual([]);
    expect(await tudo()).toMatchObject({ noLimite: { produto: ['Pomar Azul'], tecnico: [] }, maximo: 200 });
    expect((await conhecimento.listar({ projetoId: 'horta' })).noLimite.produto).toEqual([]);
  });

  it('se a gravação falha no meio, o cursor não anda', async () => {
    await expect(receber({ ...daSala(), commit: null as unknown as string }, produto(1, 'a'))).rejects.toThrow();
    await receber(daSala(), produto(1, 'a'));
    expect((await tudo()).produto).toHaveLength(1);
  });
});

describe('entre projetos', () => {
  it('o produto só é devolvido ao próprio projeto', async () => {
    await receber(daSala(), produto(1, 'a'));
    await receber(doPreparo(), produto(1, 'b'));
    expect(await conhecimento.doProduto('horta')).toEqual([]);
    expect(await conhecimento.tecnicoPara('horta', [])).toEqual([]);
    expect(await conhecimento.doProduto('pomar')).toHaveLength(2);
  });

  it('a técnica de preparo nasce liberada; a de sala, só depois de "liberar"', async () => {
    await receber(doPreparo(), tecnico(1, 'a', 'do preparo'));
    await receber(daSala(), tecnico(1, 'b', 'da sala'));
    expect(await paraOutro()).toEqual(['do preparo']);
    expect((await paraOutro('pomar')).sort()).toEqual(['da sala', 'do preparo']);
    const daSalaGuardada = (await tudo()).tecnico.find(({ assunto }) => assunto === 'b')!;
    expect(daSalaGuardada.nosOutros).toBe('nada');
    await conhecimento.liberar(daSalaGuardada.id);
    expect((await paraOutro()).sort()).toEqual(['da sala', 'do preparo']);
  });

  it('atualizar a liberada a partir de uma sala mantém para os outros a versão antiga, até liberar; de um preparo, vale logo', async () => {
    await receber(doPreparo(), tecnico(1, 'a', 'v1', [{ nome: 'Node', versao: '22' }]));
    await receber(daSala(), tecnico(1, 'a', 'v2', [{ nome: 'Node', versao: '24' }]));
    expect([await paraOutro(), await paraOutro('pomar')]).toEqual([['v1'], ['v2']]);
    expect((await conhecimento.tecnicoPara('horta', []))[0]!.tecnologias).toEqual([{ nome: 'Node', versao: '22' }]);
    const [guardada] = (await tudo()).tecnico;
    expect(guardada).toMatchObject({ nosOutros: 'anterior', liberada: { funcionou: 'v1' } });
    await conhecimento.liberar(guardada!.id);
    expect(await paraOutro()).toEqual(['v2']);
    await receber(doPreparo(), tecnico(2, 'a', 'v3'));
    expect(await paraOutro()).toEqual(['v3']);
  });

  it('um projeto nunca altera a de outro: grava a própria, e quem lê recebe as duas', async () => {
    await receber(doPreparo('pomar'), tecnico(1, 'a', 'do primeiro'));
    await receber(doPreparo('horta'), tecnico(1, 'a', 'do segundo'));
    const paraHorta = await conhecimento.tecnicoPara('horta', []);
    expect(paraHorta.map(({ funcionou, deOutroProjeto }) => [funcionou, deOutroProjeto])).toEqual([['do segundo', false], ['do primeiro', true]]);
  });

  it('a de outro projeto não diz de onde veio', async () => {
    await receber(doPreparo('pomar', 'commit-do-pomar'), tecnico(1, 'a'));
    const [guardada] = (await tudo()).tecnico;
    const [recebida] = await conhecimento.tecnicoPara('horta', []);
    expect(Object.keys(recebida!).sort()).toEqual(['assunto', 'atualizadaEm', 'deOutroProjeto', 'funcionou', 'proximidade', 'tecnologias', 'tipo']);
    expect(JSON.stringify(recebida)).not.toMatch(new RegExp(`pomar|abcdef01|${guardada!.id}`, 'i'));
  });

  it('a liberada que passa a citar o projeto, porque ele mudou de nome, deixa de ir aos outros, e o administrador vê', async () => {
    await receber(doPreparo(), tecnico(1, 'a', 'Abra a Vitrine e rode.'));
    await projetos.alterar('pomar', { nome: 'Vitrine' });
    expect([await paraOutro(), await paraOutro('pomar')]).toEqual([[], ['Abra a Vitrine e rode.']]);
    const guardada = await unico();
    expect(guardada).toMatchObject({ nosOutros: 'retida' });
    expect(guardada).not.toHaveProperty('liberada');
    await conhecimento.corrigir(guardada.id, { funcionou: 'Rode.' });
    expect([await paraOutro(), (await unico() as { nosOutros?: string }).nosOutros]).toEqual([['Rode.'], 'atual']);
  });

  it('a retida diz o que a solta: apagar, corrigir, liberar a atual, ou corrigir e liberar', async () => {
    const VELHA = 'Abra a Vitrine.';
    await receber(doPreparo(), tecnico(1, 'Vitrine', 'x'), tecnico(2, 'b', VELHA), tecnico(3, 'c', VELHA), tecnico(4, 'd', VELHA), tecnico(5, 'e', 'x'));
    await receber(daSala(), tecnico(1, 'c', 'limpa'), tecnico(2, 'd', 'a outra Vitrine'));
    await projetos.alterar('pomar', { nome: 'Vitrine' });
    const ler = async () => Object.fromEntries((await tudo()).tecnico.map((linha) => [linha.assunto, linha]));
    const lidas = await ler();
    expect(Object.values(lidas).map(({ assunto, nosOutros, saida }) => [assunto, nosOutros, saida])).toEqual([
      ['b', 'retida', 'corrigir'], ['c', 'retida', 'liberar'], ['d', 'retida', 'corrigir-e-liberar'], ['e', 'atual', undefined], ['Vitrine', 'retida', 'apagar'],
    ]);
    await expect(conhecimento.corrigir(lidas.Vitrine!.id, { funcionou: 'y' })).rejects.toMatchObject({ status: 400 });
    await conhecimento.corrigir(lidas.b!.id, { funcionou: 'y' });
    await conhecimento.liberar(lidas.c!.id);
    await conhecimento.corrigir(lidas.d!.id, { funcionou: 'z' });
    expect((await ler()).d).toMatchObject({ nosOutros: 'retida', saida: 'liberar' });
    expect((await paraOutro()).sort()).toEqual(['limpa', 'x', 'y']);
  });

  it('a entrega também acha o nome novo dentro de um identificador', async () => {
    await receber(doPreparo(), tecnico(1, 'a', 'Registre o VitrineContext.'));
    expect(await paraOutro()).toHaveLength(1);
    await projetos.alterar('pomar', { nome: 'Vitrine' });
    expect(await paraOutro()).toEqual([]);
  });

  it('liberar confere de novo o nome do projeto, que pode ter mudado', async () => {
    await receber(daSala(), tecnico(1, 'a', 'Abra a Vitrine e rode.'));
    await projetos.alterar('pomar', { nome: 'Vitrine' });
    await expect(conhecimento.liberar((await unico()).id)).rejects.toThrow(/nome do projeto/);
    expect(await paraOutro()).toEqual([]);
  });
});

describe('proximidade', () => {
  it('as parecidas vêm primeiro, com a mesma versão principal na frente; no empate, a do próprio projeto', async () => {
    const anotar = (n: number, assunto: string, ...tecnologias: Tecnologia[]) => tecnico(n, assunto, 'x', tecnologias);
    await receber(doPreparo('pomar'),
      anotar(1, 'outra', { nome: 'Django', versao: '5' }),
      anotar(2, 'outra versão', { nome: 'postgres', versao: '16.2' }),
      anotar(3, 'mesma versão', { nome: 'PostgreSQL', versao: 'v17.1' }),
      anotar(4, 'sem versão', { nome: 'dotnet' }),
      anotar(5, 'duas', { nome: '.NET 10' }, { nome: 'postgresql', versao: '17' }));
    await receber(doPreparo('horta'), anotar(1, 'própria', { nome: 'PostgreSQL', versao: '17' }));
    const recebidas = await conhecimento.tecnicoPara('horta', [{ nome: '.NET', versao: '10.0' }, { nome: 'PostgreSQL', versao: '17' }]);
    expect(recebidas.map(({ assunto, proximidade }) => [assunto, proximidade])).toEqual([
      ['duas', 'mesma-versao'], ['própria', 'mesma-versao'], ['mesma versão', 'mesma-versao'],
      ['sem versão', 'outra-versao'], ['outra versão', 'outra-versao'], ['outra', 'outra-tecnologia'],
    ]);
  });

  it('C, C++ e C# são tecnologias diferentes, e Node.js e Node, a mesma', async () => {
    await receber(doPreparo(), ...['C', 'C++', 'C#', 'Node.js'].map((nome, i) => tecnico(i + 1, nome, 'x', [{ nome }])));
    const proximas = async (nome: string) => (await conhecimento.tecnicoPara('horta', [{ nome }]))
      .filter(({ proximidade }) => proximidade !== 'outra-tecnologia').map(({ assunto }) => assunto);
    expect([await proximas('c#'), await proximas('node'), await proximas('C')]).toEqual([['C#'], ['Node.js'], ['C']]);
  });
});

describe('administração', () => {
  it('corrigida, a atualização do agente vira proposta, e só a aceita entra', async () => {
    await receber(daSala(), produto(1, 'a', 'do agente'));
    const { id, revisao } = await unico();
    await conhecimento.corrigir(id, { texto: 'corrigido' }, revisao);
    await receber(daSala('pomar', 1, 'c2'), produto(2, 'A', 'insiste'));
    expect(await unico()).toMatchObject({ texto: 'corrigido', commit: 'c1', corrigida: true, proposta: { texto: 'insiste', commit: 'c2', salaId: 'pomar1' } });
    expect((await conhecimento.doProduto('pomar'))[0]!.texto).toBe('corrigido');
    await conhecimento.responderProposta(id, false);
    expect((await unico()).proposta).toBeUndefined();
    await receber(daSala('pomar', 1, 'c3'), produto(3, 'a', 'de novo'));
    await conhecimento.responderProposta(id, true);
    expect(await unico()).toMatchObject({ texto: 'de novo', commit: 'c3', corrigida: false });
    expect((await unico()).proposta).toBeUndefined();
    await expect(conhecimento.responderProposta(id, true)).rejects.toMatchObject({ status: 409 });
  });

  it('o agente que chega ao mesmo texto da correção só a confirma no commit novo', async () => {
    await receber(daSala(), tecnico(1, 'a', 'x'));
    const { id } = await unico();
    await conhecimento.corrigir(id, { funcionou: 'corrigido' });
    await receber(daSala('pomar', 1, 'c2'), tecnico(2, 'a', 'corrigido'));
    expect(await unico()).toMatchObject({ commit: 'c2', corrigida: true });
    expect((await unico()).proposta).toBeUndefined();
  });

  it('a correção da que os outros já recebem vai para eles; a da que esperava "liberar" continua esperando', async () => {
    await receber(doPreparo(), tecnico(1, 'a', 'v1'));
    const { id } = await unico();
    await conhecimento.corrigir(id, { funcionou: 'v1 corrigida' });
    expect(await paraOutro()).toEqual(['v1 corrigida']);
    await receber(doPreparo('pomar', 'c2'), tecnico(2, 'a', 'v2'));
    expect(await paraOutro()).toEqual(['v1 corrigida']); // nem o preparo passa por cima da correção
    await conhecimento.responderProposta(id, true);
    expect(await paraOutro()).toEqual(['v2']);
    await receber(daSala(), tecnico(1, 'a', 'v3'));
    await conhecimento.corrigir(id, { funcionou: 'v3 corrigida' });
    expect(await paraOutro()).toEqual(['v2']);
  });

  it('a proposta de sala aceita não vai aos outros sem "liberar"', async () => {
    await receber(doPreparo(), tecnico(1, 'a', 'v1'));
    const { id } = await unico();
    await conhecimento.corrigir(id, { funcionou: 'corrigida' });
    await receber(daSala(), tecnico(1, 'a', 'da sala'));
    await conhecimento.responderProposta(id, true);
    expect([await paraOutro(), await paraOutro('pomar')]).toEqual([['corrigida'], ['da sala']]);
  });

  it('a correção passa pelo mesmo filtro, muda só o informado e não muda o assunto nem o tipo', async () => {
    await receber(daSala(), { ...tecnico(1, 'a', 'x'), naoFuncionou: 'y' } as Anotacao);
    const { id } = await unico();
    for (const dados of [{ funcionou: '' }, { funcionou: 'ghp_inventada0123' }, { funcionou: 'Pomar Azul' }, { tecnologias: [] }, { funcionou: 3 }, { naoFuncionou: 'a\0' }, { texto: 'x' }, {}]) {
      await expect(conhecimento.corrigir(id, dados as object), JSON.stringify(dados)).rejects.toMatchObject({ status: 400 });
    }
    await conhecimento.corrigir(id, { naoFuncionou: '', assunto: 'b', tipo: 'dica' } as object);
    const guardada = await unico();
    expect(guardada).toMatchObject({ assunto: 'a', tipo: 'problema', funcionou: 'x', corrigida: true });
    expect(guardada).not.toHaveProperty('naoFuncionou');
  });

  it('o que mudou depois de lido não é aprovado, corrigido nem respondido', async () => {
    await receber(daSala(), tecnico(1, 'a', 'lida'));
    const { id, revisao } = await unico();
    await receber(daSala(), tecnico(2, 'a', 'chegou depois'));
    for (const acao of [
      () => conhecimento.liberar(id, revisao), () => conhecimento.corrigir(id, { funcionou: 'x' }, revisao),
      () => conhecimento.responderProposta(id, true, revisao),
    ]) {
      await expect(acao()).rejects.toMatchObject({ status: 409 });
    }
    expect(await paraOutro()).toEqual([]);
  });

  it.each([['a entrega', true], ['a correção', false]])('entrega e correção ao mesmo tempo, com %s na frente: nenhuma se perde', async (_caso, entregaAntes) => {
    await receber(doPreparo(), tecnico(1, 'a', 'lida'));
    const { id, revisao } = await unico();
    const acoes = [() => receber(daSala(), tecnico(1, 'a', 'do agente')), () => conhecimento.corrigir(id, { funcionou: 'corrigida' }, revisao)];
    if (!entregaAntes) acoes.reverse();
    const feitas: Promise<string>[] = [];
    await banco.transacao(async (dentro) => {
      await dentro.consultar('SELECT 1 FROM conhecimento_tecnico WHERE id = $1 FOR UPDATE', [id]);
      for (const acao of acoes) {
        feitas.push(acao().then(() => 'feita', ({ status }) => `recusada: ${status}`));
        await presas(feitas.length);
      }
    });
    expect(await Promise.all(feitas)).toEqual(['feita', entregaAntes ? 'recusada: 409' : 'feita']);
    const guardada = await unico();
    if (entregaAntes) expect(guardada).toMatchObject({ funcionou: 'do agente', corrigida: false });
    else expect(guardada).toMatchObject({ funcionou: 'corrigida', corrigida: true, proposta: { funcionou: 'do agente' } });
  });

  it('a lista vem em partes, e diz se há mais', async () => {
    await receber(daSala(), ...Array.from({ length: 5 }, (_, i) => produto(i + 1, `p${i}`)), ...Array.from({ length: 3 }, (_, i) => tecnico(i + 6, `t${i}`)));
    const { produto: p, tecnico: t, haMais } = await conhecimento.listar({ produtos: 2, tecnicas: 3 });
    expect([p.map(({ assunto }) => assunto), t.length, haMais]).toEqual([['p0', 'p1'], 3, { produto: true, tecnico: false }]);
    expect((await tudo()).haMais).toEqual({ produto: false, tecnico: false });
  });

  it('apagar tira também dos outros projetos; a que não existe, 404; liberar é só do técnico', async () => {
    await receber(doPreparo(), tecnico(1, 'a'));
    await conhecimento.apagar((await unico()).id);
    expect(await paraOutro()).toEqual([]);
    for (const id of [randomUUID(), 'x', '']) {
      await expect(conhecimento.apagar(id)).rejects.toBeInstanceOf(ErroDeConhecimento);
      await expect(conhecimento.liberar(id)).rejects.toMatchObject({ status: 404 });
      await expect(conhecimento.corrigir(id, { texto: 'a' })).rejects.toMatchObject({ status: 404 });
    }
    await receber(daSala(), produto(1, 'a'));
    await expect(conhecimento.liberar((await unico()).id)).rejects.toMatchObject({ status: 404 });
  });

  it('a lista diz o projeto, filtra por ele e pela tecnologia, e oferece as tecnologias que existem', async () => {
    await receber(daSala('pomar'), produto(1, 'p'), tecnico(2, 'a', 'x', [{ nome: 'PostgreSQL', versao: '17' }]));
    await receber(daSala('horta'), produto(1, 'h'), tecnico(2, 'b', 'x', [{ nome: 'postgres' }, { nome: 'Vue' }]));
    const lista = await tudo();
    expect(lista.produto.map(({ projetoId, projetoNome }) => [projetoId, projetoNome])).toEqual([['horta', 'Horta Verde'], ['pomar', 'Pomar Azul']]);
    expect(lista.tecnologias).toHaveLength(2); // PostgreSQL e postgres são a mesma
    const assuntos = async (filtro: object) => {
      const { produto: p, tecnico: t } = await conhecimento.listar(filtro);
      return [p, t].map((itens) => itens.map(({ assunto }) => assunto));
    };
    expect(await assuntos({ projetoId: 'pomar' })).toEqual([['p'], ['a']]);
    expect(await assuntos({ tecnologia: 'vue' })).toEqual([['h', 'p'], ['b']]);
    expect(await assuntos({ projetoId: 'pomar', tecnologia: 'Vue' })).toEqual([['p'], []]);
  });
});
