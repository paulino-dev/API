import { describe, expect, it } from 'vitest';
import {
  abaDoEndereco, abaPelaTecla, dicaDaChave, enderecoDaAba, juntarEncerradas, lerDolares, montarEncerradas, montarPessoas, montarProjetos,
  montarSalas, mudancas, perguntaDoEncerramento, vinculosAMudar,
} from '../../public/admin-estado.js';

describe('abas', () => {
  it('o endereço guarda a aba, e o que não é aba leva à primeira', () => {
    expect(['?aba=salas', '?aba=pessoas', '', '?aba=x', '?aba=constructor'].map(abaDoEndereco)).toEqual(['salas', 'pessoas', 'projetos', 'projetos', 'projetos']);
    expect(abaDoEndereco(new URL(enderecoDaAba('salas'), 'http://x').search)).toBe('salas');
  });

  it('as setas dão a volta, e Home e End vão às pontas', () => {
    expect(['ArrowRight', 'ArrowLeft', 'Home', 'End', 'a'].map((tecla) => abaPelaTecla('projetos', tecla))).toEqual(['pessoas', 'conhecimento', 'projetos', 'conhecimento', undefined]);
    expect(abaPelaTecla('conhecimento', 'ArrowRight')).toBe('projetos');
  });
});

describe('projetos', () => {
  const projeto = {
    id: 'loja', nome: 'Loja', repositorio: 'https://github.com/exemplo/loja.git', branch: 'main', receita: 'receitas/loja.json', modelo: 'claude-opus-5-6',
    tetoPorSalaUsd: 2.5, ativo: true, chaves: { github: '…ab12', anthropic: '…' }, gastoUsd: 12.345, imagemBase: 'pronta', comConhecimento: true,
  };
  const montar = (campos = {}) => montarProjetos({ opcoes: undefined, projetos: [{ ...projeto, ...campos }] })[0]!;

  it('diz o gasto, o teto e as chaves cadastradas', () => {
    const item = montar();
    expect(item).toMatchObject({ id: 'loja', titulo: 'Loja', situacao: 'Ativo', avisos: [], comando: '', acoes: ['prepararDeNovo', 'editarProjeto', 'desativarProjeto'] });
    expect(item.linhas.join('\n')).toContain('Gasto de todas as salas: US$ 12,35');
    expect(item.linhas.join('\n')).toContain('US$ 2,50 por sala nova');
    expect(item.linhas.join('\n')).toContain('Chave do GitHub cadastrada, termina em ab12. Chave da Anthropic cadastrada.');
  });

  it('sem a imagem base, avisa com o comando; sem saber, não diz que falta', () => {
    expect(montar({ imagemBase: 'ausente' })).toMatchObject({ comando: 'npm run imagem-base -- loja', avisos: [expect.stringContaining('imagem base')] });
    const semSaber = montar({ imagemBase: 'desconhecida' });
    expect([semSaber.comando, semSaber.avisos]).toEqual(['', ['Não foi possível conferir a imagem base agora.']]);
    expect(montar({ imagemBase: 'ausente', ativo: false })).toMatchObject({ comando: '', avisos: [], situacao: 'Desativado: ninguém abre sala nova', acoes: ['editarProjeto', 'reativarProjeto'] });
  });

  it('sem a imagem, não diz que está ativo; o comando só aparece se já há receita e nenhum preparo em andamento', () => {
    const preparo = { id: 'p', tipo: 'completo', estado: 'explorando', tetoUsd: 10, gastoUsd: 0, trabalhadoMs: 0, limiteMs: 1, provas: 0, tentativas: [] };
    const semImagem = { imagemBase: 'ausente' };
    expect(montar(semImagem)).toMatchObject({ estado: 'inativo', situacao: 'Ainda não está pronto: ninguém abre sala nele' });
    expect(montar({ ...semImagem, preparo })).toMatchObject({ comando: '', avisos: [], acoes: ['cancelarPreparo', 'editarProjeto', 'desativarProjeto'] });
    expect(montar({ ...semImagem, receita: undefined, receitaEmUso: null })).toMatchObject({ comando: '', avisos: [] });
  });

  it('o gasto dos preparos aparece separado do das salas, com o total', () => {
    expect(montar({ gastoUsd: 12, gastoDoPreparoUsd: 1.2 }).linhas[1]).toBe('Gasto dos preparos: US$ 1,20 · total do projeto: US$ 13,20');
    expect(montar({ gastoDoPreparoUsd: 0 }).linhas.join()).not.toContain('preparos');
  });

  it('diz que receita está em uso: a que o agente escreveu vale mais que a do arquivo', () => {
    const receita = (campos: Record<string, unknown>) => montar(campos).linhas.find((linha: string) => linha.startsWith('Receita'));
    expect(receita({ receitaEmUso: { origem: 'arquivo', comAjuste: false } })).toBe('Receita em uso: o arquivo receitas/loja.json.');
    expect(receita({ receitaEmUso: { origem: 'preparo', comAjuste: false } })).toBe('Receita em uso: a que o agente escreveu no preparo. O arquivo receitas/loja.json não vale mais.');
    expect(receita({ receitaEmUso: { origem: 'preparo', comAjuste: false }, receita: undefined })).toBe('Receita em uso: a que o agente escreveu no preparo.');
    expect(receita({})).toBeUndefined(); // a plataforma de antes não diz
  });

  it('mostra o ajuste no código, quando há', () => {
    const item = montar({ receitaEmUso: { origem: 'preparo', comAjuste: true } });
    expect(item.linhas.join('\n')).toContain('foi preciso um ajuste no código');
    expect(item.acoes).toEqual(['prepararDeNovo', 'verAjuste', 'editarProjeto', 'desativarProjeto']);
  });

  it('avisa da chave que falta', () => {
    expect(montar({ chaves: { anthropic: '…cd34' } }).avisos).toEqual(['Falta cadastrar a chave do GitHub.']);
    expect(montar({ chaves: {} }).avisos).toEqual(['Falta cadastrar a chave do GitHub e a chave da Anthropic.']);
  });

  it('diz se as alterações vão para o GitHub', () => {
    const envia = montar({ permissaoDoGithub: 'grava' });
    expect(envia.linhas.at(-1)).toMatch(/^Envia as alterações para o GitHub\. .*automações/);
    expect(envia.avisos).toEqual([]);
    const soLe = montar({ permissaoDoGithub: 'so-le' });
    expect(soLe.linhas.at(-1)).toBe(
      'A chave só lê: as alterações ficam na plataforma. Para enviá-las, dê a ela a permissão Contents: Read and write.',
    );
    expect(soLe.avisos).toEqual([]); // pode ser de propósito
    expect(montar({ permissaoDoGithub: 'recusada' }).avisos).toEqual([expect.stringContaining('recusou a chave')]);
    expect(montar({ permissaoDoGithub: 'desconhecida' }).avisos).toEqual([expect.stringContaining('Não foi possível conferir')]);
    expect(montar({ permissaoDoGithub: 'recusada', ativo: false }).avisos).toEqual([]);
    expect(montar({ permissaoDoGithub: undefined })).toEqual(montar());
  });

  it('diz se a chave pode criar issues, e avisa do repositório público', () => {
    expect(montar({ permissaoDeIssues: 'cria', repositorioPublico: false })).toMatchObject({ linhas: expect.arrayContaining(['A chave pode criar issues.']), avisos: [] });
    expect(montar({ permissaoDeIssues: 'nao-cria' }).avisos).toEqual([
      'A chave não pode criar issues: os pontos enviados esperam na fila. Dê a ela a permissão Issues: Read and write. Depois, salve o projeto de novo.',
    ]);
    expect(montar({ permissaoDeIssues: 'desligadas' }).avisos).toEqual([
      'As issues estão desligadas no repositório: os pontos enviados esperam na fila. Ligue-as nas configurações dele, no GitHub. Depois, salve o projeto de novo.',
    ]);
    for (const permissaoDoGithub of ['grava', 'desconhecida', 'recusada']) {
      const recusada = montar({ permissaoDeIssues: 'recusada', permissaoDoGithub });
      expect(recusada.avisos).toEqual([expect.stringContaining('recusou a chave')]);
      expect(recusada.linhas.join()).not.toContain('issues');
    }
    expect(montar({ permissaoDeIssues: 'desconhecida' })).toMatchObject({ linhas: expect.arrayContaining(['Permissão para criar issues: Não confirmada.']), avisos: [] });
    expect(montar({ repositorioPublico: true }).avisos).toEqual(['Este repositório é público: a frase e o nome do cliente ficam visíveis a qualquer pessoa.']);
    expect(montar({ permissaoDeIssues: 'nao-cria', repositorioPublico: true, ativo: false }).avisos).toEqual([]);
    expect(montar({ permissaoDeIssues: undefined, repositorioPublico: undefined })).toEqual(montar());
  });

  it('a dica do campo da chave diz o que acontece se ele ficar vazio', () => {
    expect(dicaDaChave('…ab12')).toBe('Cadastrada, termina em ab12. Deixe vazio para manter.');
    expect(dicaDaChave('…')).toBe('Cadastrada. Deixe vazio para manter.');
    expect(dicaDaChave(undefined)).toBe('Não cadastrada.');
  });
});

describe('pessoas', () => {
  const projetos = [{ id: 'loja', nome: 'Loja', ativo: true }, { id: 'agenda', nome: 'Agenda', ativo: false }];
  const pessoa = { id: '1', nome: 'Bia', email: 'bia@exemplo.com', papel: 'cliente', ativo: true, projetos: ['loja', 'agenda'], voce: false };
  const montar = (campos = {}) => montarPessoas({ usuarios: [{ ...pessoa, ...campos }], projetos })[0]!;

  it('o cliente mostra os projetos dele; sem nenhum, avisa', () => {
    expect(montar()).toMatchObject({
      titulo: 'Bia', situacao: 'Cliente', linhas: ['bia@exemplo.com', 'Projetos: Loja, Agenda (desativado)'], avisos: [],
      acoes: ['projetosDaPessoa', 'editarPessoa', 'definirSenha', 'desativarPessoa'],
    });
    expect(montar({ projetos: [] })).toMatchObject({ linhas: ['bia@exemplo.com'], avisos: ['Ainda não tem projeto: não consegue abrir sala.'] });
  });

  it('o administrador vê todos os projetos, e a própria pessoa não se desativa', () => {
    expect(montar({ papel: 'administrador', projetos: [], voce: true })).toMatchObject({
      titulo: 'Bia (você)', situacao: 'Administrador', avisos: [], acoes: ['editarPessoa', 'trocarMinhaSenha'],
    });
  });

  it('a desativada pode ser reativada', () => {
    const item = montar({ ativo: false, projetos: [] });
    expect([item.situacao, item.avisos, item.acoes.at(-1)]).toEqual(['Cliente, desativado: não consegue entrar', [], 'reativarPessoa']);
  });
});

describe('salas', () => {
  const agora = Date.parse('2026-12-25T12:00:00Z');
  const sala = {
    id: 'aaaaaaa1', projetoId: 'loja', projetoNome: 'Loja', donoNome: 'Bia', minha: false, estado: 'pronta', branch: 'main', commit: 'abcdef0123',
    criadaEm: '2026-12-25T10:00:00Z', usadaEm: '2026-12-25T11:00:00Z', tetoUsd: 10, gastoUsd: 1.5,
  };
  const montar = (campos = {}) => montarSalas([{ ...sala, ...campos }], agora)[0]!;

  it('diz de quem é, a situação, o gasto e o último uso', () => {
    const item = montar();
    expect(item).toMatchObject({ titulo: 'Loja, de Bia', situacao: 'Pronta', estado: 'pronta', avisos: [], acoes: ['entrar', 'aumentarTeto', 'conversa', 'encerrar'] });
    expect(item.linhas).toEqual(['US$ 1,50 de US$ 10,00', expect.stringMatching(/^Último uso: há 1 hora · aberta em 25\/12\/2026 às /), 'branch main · abcdef0 · sala aaaaaaa1']);
    expect(montar({ minha: true }).titulo).toBe('Loja, de Bia (você)');
  });

  it('no teto, avisa', () => {
    expect(montar({ gastoUsd: 10 }).avisos).toEqual(['Chegou ao teto: o agente não atende novos pedidos.']);
  });

  it('a sem dono só pode ser encerrada, e não inventa gasto', () => {
    const item = montar({ semDono: true, donoNome: 'sem dono', tetoUsd: 0, gastoUsd: 0 });
    expect([item.titulo, item.acoes]).toEqual(['Loja, sem dono', ['encerrar']]);
    expect(item.linhas.join()).not.toContain('US$');
    expect(item.avisos).toEqual([]);
  });

  it('a vencida que não pôde ser guardada avisa, com o motivo', () => {
    expect(montar({ naoGuardou: 'O git falhou.' })).toMatchObject({
      avisos: ['Venceu por falta de uso, mas as alterações do código não puderam ser guardadas. Por isso, ela não foi encerrada.'], motivo: 'O git falhou.',
    });
  });

  it('a que falhou traz o motivo técnico, e sem o Incus a situação é desconhecida', () => {
    expect(montar({ estado: 'falhou', motivoDaFalha: 'docker' })).toMatchObject({ situacao: 'Não abriu', motivo: 'docker' });
    expect(montar({ estado: undefined }).situacao).toBe('Situação desconhecida');
  });

  it('a ordem não muda com o uso: a mais nova primeiro, e as sem data no fim', () => {
    const lista = ([['a', '2026-12-01T00:00:00Z'], ['b', ''], ['c', '2026-12-03T00:00:00Z'], ['d', '2026-12-01T00:00:00Z']] as const)
      .map(([id, criadaEm]) => ({ ...sala, id, criadaEm }));
    expect(montarSalas(lista, agora).map(({ id }: { id: string }) => id)).toEqual(['c', 'a', 'd', 'b']);
    expect(montarSalas([...lista].reverse(), agora).map(({ id }: { id: string }) => id)).toEqual(['c', 'a', 'd', 'b']);
  });

  it('a encerrada só mostra a conversa', () => {
    const item = montarEncerradas([{ ...sala, encerradaEm: '2026-12-25T11:30:00Z' }])[0]!;
    expect(item).toMatchObject({ titulo: 'Loja, de Bia', acoes: ['conversa'], linhas: ['US$ 1,50 de US$ 10,00', expect.any(String)] });
    expect(item.situacao).toMatch(/^Encerrada em 25\/12\/2026 às /);
    expect(item.avisos).toEqual([]);
    expect(montarEncerradas([{ ...sala, encerradaEm: '2026-12-25T11:30:00Z', semCopia: true }])[0]!.avisos)
      .toEqual(['Não foi possível guardar uma cópia das alterações do código.']);
  });

  it('a branch no GitHub vira um link, e o atraso, um aviso, na aberta e na encerrada', () => {
    const branchNoGithub = 'https://github.com/exemplo/loja/tree/sala/aaaaaaa1';
    const encerrada = (campos: object) => montarEncerradas([{ ...sala, encerradaEm: '2026-12-25T11:30:00Z', ...campos }])[0]!;
    for (const montarUma of [montar, encerrada]) {
      expect(montarUma({ branchNoGithub })).toMatchObject({ acoes: expect.arrayContaining(['verBranch', 'conversa']), avisos: [] });
      expect(montarUma({ branchNoGithub, atrasoDaBranch: 'O GitHub recusou.' }).avisos).toEqual(['A branch no GitHub está atrasada: O GitHub recusou.']);
      const semBranch = montarUma({ atrasoDaBranch: 'O GitHub recusou.' });
      expect(semBranch.avisos).toEqual(['As alterações ainda não estão no GitHub: O GitHub recusou.']);
      expect(semBranch.acoes).not.toContain('verBranch');
    }
  });

  it('os pontos têm a lista deles, e a sala diz o que falta enviar e o que ainda não virou issue', () => {
    const encerrada = (campos: object) => montarEncerradas([{ ...sala, encerradaEm: '2026-12-25T11:30:00Z', ...campos }])[0]!;
    for (const montarUma of [montar, encerrada]) {
      expect(montarUma({}).acoes).not.toContain('pontos');
      const emDia = montarUma({ pontos: { total: 3, pendentes: 0, atrasados: 0, foraDaLista: 0 } });
      expect([emDia.acoes.includes('pontos'), emDia.avisos, emDia.linhas.length]).toEqual([true, [], montarUma({}).linhas.length]);
      const item = montarUma({ pontos: { total: 3, pendentes: 1, atrasados: 2, foraDaLista: 2 } });
      expect(item.linhas).toContain('Há 1 ponto não enviado e 2 mudanças fora da lista.');
      const semPontos = montarUma({ pontos: { total: 0, pendentes: 0, atrasados: 0, foraDaLista: 1 } });
      expect([semPontos.acoes.includes('pontos'), semPontos.linhas.at(-1), semPontos.avisos]).toEqual([true, 'Há 1 mudança fora da lista.', []]);
      expect(item.avisos).toEqual(['2 pontos enviados ainda não viraram issue. O motivo está em "Pontos".']);
      expect(montarUma({ pontos: { total: 3, pendentes: 0, atrasados: 1, foraDaLista: 0 } }).avisos).toEqual(['1 ponto enviado ainda não virou issue. O motivo está em "Pontos".']);
    }
  });

  it('a pergunta do encerramento diz de quem é a sala', () => {
    expect(perguntaDoEncerramento(sala).titulo).toBe('Encerrar a sala de Bia?');
    expect(perguntaDoEncerramento(sala).texto).toContain('Loja');
    expect(perguntaDoEncerramento({ ...sala, minha: true }).titulo).toBe('Encerrar a sua sala?');
    expect(perguntaDoEncerramento({ ...sala, semDono: true }).titulo).toBe('Encerrar a sala sem dono?');
    expect(perguntaDoEncerramento({ ...sala, naoGuardou: 'x' }).texto).toContain('podem se perder');
  });

  it('a pergunta do encerramento diz quantos pontos não foram enviados', () => {
    expect(perguntaDoEncerramento({ ...sala, pontos: { total: 3, pendentes: 2, atrasados: 0, foraDaLista: 1 } }).texto).toMatch(/ Há 2 pontos não enviados e 1 mudança fora da lista\.$/);
    expect(perguntaDoEncerramento(sala).texto).not.toContain('ponto');
  });

  it('a primeira parte das encerradas se renova sem perder as outras já abertas', () => {
    const de = (...ids: string[]) => ids.map((id) => ({ id }));
    const tela = { encerradas: de('5', '4', '3', '2'), haMais: false };
    expect(juntarEncerradas(tela, { encerradas: de('6', '5'), haMais: true })).toEqual({ encerradas: de('6', '5', '4', '3', '2'), haMais: false });
    // Encerraram tantas que as partes não se tocam: juntá-las esconderia as do meio.
    expect(juntarEncerradas(tela, { encerradas: de('9', '8'), haMais: true })).toEqual({ encerradas: de('9', '8'), haMais: true });
    expect(juntarEncerradas({ encerradas: [], haMais: false }, { encerradas: de('1'), haMais: false })).toEqual({ encerradas: de('1'), haMais: false });
  });
});

describe('formulários', () => {
  it('lê o valor em dólares como se escreve aqui, e deixa para o servidor recusar o que é ambíguo', () => {
    for (const [texto, valor] of [['20', 20], [' 20,50 ', 20.5], ['20.5', 20.5], ['1.250,75', 1250.75], ['US$ 7', 7], ['0,5', 0.5]] as const) expect(lerDolares(texto), texto).toBe(valor);
    for (const texto of ['', 'dez', '1.000', '1,2,3', '-5', '1e3', '12.34,5']) expect(typeof lerDolares(texto), texto).toBe('string');
  });

  it('manda só o que mudou, e a chave só se foi digitada', () => {
    const antes = { nome: 'Loja', branch: 'main', dadosFicticios: 'config/a.sql', tetoPorSalaUsd: 2.5, github: '' };
    expect(mudancas(antes, { ...antes })).toEqual({});
    expect(mudancas(antes, { ...antes, nome: 'Loja 2', dadosFicticios: '', github: 'ghp_x' })).toEqual({ nome: 'Loja 2', dadosFicticios: '', github: 'ghp_x' });
  });

  it('os vínculos a criar e a desfazer', () => {
    expect(vinculosAMudar(['a', 'b'], ['b', 'c'])).toEqual([['PUT', 'c'], ['DELETE', 'a']]);
    expect(vinculosAMudar(['a'], ['a'])).toEqual([]);
  });
});
