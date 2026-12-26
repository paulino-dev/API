import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { lerPublico, montarPagina, type NoFalso } from '../apoio/pagina-falsa.js';

beforeEach(() => {
  vi.resetModules();
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});
const passar = (ms = 0) => vi.advanceTimersByTimeAsync(ms);
const ATUALIZACAO = 15_000;

const PROJETO = {
  id: 'loja', nome: 'Loja', repositorio: 'https://github.com/exemplo/loja.git', branch: 'main', receita: 'receitas/loja.json', modelo: 'modelo-a',
  tetoPorSalaUsd: 2.5, ativo: true, chaves: { github: '…ab12', anthropic: '…cd34' }, segredosDeTeste: ['CHAVE_A', 'CHAVE_B'], gastoUsd: 1, imagemBase: 'pronta',
};
const PESSOA = { id: 'p1', nome: 'Bia', email: 'bia@exemplo.com', papel: 'cliente', ativo: true, projetos: ['loja'], voce: false };
const SALA = {
  id: 'aaaaaaa1', projetoId: 'loja', projetoNome: 'Loja', donoNome: 'Bia', minha: false, estado: 'pronta', branch: 'main', commit: 'abc',
  criadaEm: '2026-12-25T10:00:00Z', usadaEm: '2026-12-25T11:00:00Z', tetoUsd: 10, gastoUsd: 1,
};
const ANOTACAO = {
  id: 'k1', projetoId: 'loja', projetoNome: 'Loja', assunto: 'Tela de pedidos', texto: 'Lista os pedidos.', salaId: 'aaaaaaa1', branch: 'main', commit: 'abcdef0123',
  atualizadaEm: '2026-12-25T11:00:00Z', corrigida: false, revisao: 3,
};
const TECNICA = {
  ...ANOTACAO, id: 't1', assunto: 'Recarga', texto: undefined, tipo: 'problema', tecnologias: [{ nome: '.NET', versao: '10' }, { nome: 'Nginx' }], funcionou: 'Reiniciar.',
  naoFuncionou: 'Esperar.', nosOutros: 'nada',
};
type Resposta = { status?: number; dados?: unknown; texto?: string };

async function abrir(aba: string, mudar: Record<string, any> = {}, respostas: Record<string, Resposta> = {}, guardados?: Map<string, string> | null) {
  const dados: Record<string, any> = {
    projetos: [PROJETO], opcoes: { receitas: ['receitas/loja.json', 'receitas/outra.json'], modelos: ['modelo-a', 'modelo-b'] },
    usuarios: [PESSOA], abertas: [SALA], encerradas: [], haMais: false, semIncus: false,
    produto: [ANOTACAO], tecnico: [TECNICA], tecnologias: ['.NET', 'Nginx'], ...mudar,
  };
  const fixas: Record<string, () => Resposta> = {
    'GET sessao': () => ({ dados: { nome: 'Ana', papel: 'administrador' } }),
    'GET admin/projetos': () => ({ dados: { projetos: dados.projetos, opcoes: dados.opcoes } }),
    'GET admin/usuarios': () => ({ dados: { usuarios: dados.usuarios, projetos: dados.projetos } }),
    'GET admin/salas': () => ({ dados: { abertas: dados.abertas, encerradas: dados.encerradas, haMais: dados.haMais, semIncus: dados.semIncus } }),
  };
  const conhecimento = () => ({ dados: { produto: dados.produto, tecnico: dados.tecnico, tecnologias: dados.tecnologias, projetos: dados.projetos, haMais: dados.maisConhecimento ?? { produto: false, tecnico: false }, noLimite: dados.noLimite ?? { produto: [], tecnico: [] }, maximo: 200 } });
  const pagina = montarPagina(lerPublico('admin.html'), (caminho, metodo) => {
    const pedido = `${metodo} ${caminho}`;
    return respostas[pedido] ?? fixas[pedido]?.() ?? (/^GET admin\/conhecimento(\?|$)/.test(pedido) ? conhecimento() : undefined) ?? { status: 204 };
  }, `?aba=${aba}`, guardados);
  await import('../../public/admin.js');
  await passar();
  const { elemento, pedidos, corpos } = pagina;
  const linhas = (lista = aba) => elemento(`lista-${lista}`).children;
  const todos = (no: NoFalso): NoFalso[] => [no, ...no.children.flatMap(todos)];
  const texto = (no: NoFalso) => todos(no).map(({ textContent }) => textContent).filter(Boolean).join('\n');
  const botao = (rotulo: string, i = 0, lista = aba) => todos(linhas(lista)[i]!).find((no) => ['button', 'a'].includes(no.nome) && no.textContent === rotulo)!;
  const clicar = async (no: NoFalso) => { no.focus(); no.emitir('click'); await passar(); };
  const enviar = async (formulario: string, valores: Record<string, string> = {}) => {
    for (const [campo, valor] of Object.entries(valores)) elemento(`${formulario}-${campo}`).value = valor;
    elemento(`${formulario}-formulario`).emitir('submit');
    await passar();
  };
  const confirmar = async (resposta = 'confirmar') => {
    elemento('confirmacao').returnValue = resposta;
    elemento('confirmacao').close();
    await passar();
  };
  /** Os que mudam algo, com o corpo. */
  const mudancas = () => pedidos.flatMap((pedido, i) => (pedido.startsWith('GET') ? [] : [corpos[i] === undefined ? [pedido] : [pedido, corpos[i]]]));
  return { ...pagina, dados, respostas, linhas, texto, botao, clicar, enviar, confirmar, mudancas };
}

describe('abas', () => {
  const visiveis = (elemento: (id: string) => NoFalso) => ['projetos', 'pessoas', 'salas', 'conhecimento'].filter((aba) => !elemento(`painel-${aba}`).hidden);

  it('a do endereço abre, consulta só o que é dela, e as setas mudam a aba, o foco e o endereço', async () => {
    const { elemento, documento, local, pedidos } = await abrir('pessoas');
    expect(visiveis(elemento)).toEqual(['pessoas']);
    expect(pedidos.filter((pedido) => pedido.includes('admin/'))).toEqual(['GET admin/usuarios']);
    const estado = (aba: string) => [elemento(`aba-${aba}`).atributos.get('aria-selected'), elemento(`aba-${aba}`).tabIndex];
    expect([estado('projetos'), estado('pessoas')]).toEqual([['false', -1], ['true', 0]]);
    elemento('aba-pessoas').emitir('keydown', { key: 'ArrowRight' });
    await passar();
    expect([visiveis(elemento), documento.activeElement === elemento('aba-salas'), local.search]).toEqual([['salas'], true, '?aba=salas']);
    expect(pedidos.at(-1)).toBe('GET admin/salas');
    elemento('aba-projetos').emitir('click');
    await passar();
    expect([visiveis(elemento), local.search, documento.title]).toEqual([['projetos'], '?aba=projetos', 'Projetos: administração']);
  });

  it('"voltar" do navegador volta de aba', async () => {
    const { elemento, janela, local } = await abrir('projetos');
    local.search = '?aba=salas';
    janela.emitir('popstate');
    await passar();
    expect(visiveis(elemento)).toEqual(['salas']);
  });

  it('a resposta de uma aba que já não é a vista não atrapalha', async () => {
    const { elemento, linhas } = await abrir('projetos');
    elemento('aba-salas').emitir('click');
    elemento('aba-pessoas').emitir('click');
    await passar();
    expect([linhas('salas').length, linhas('pessoas').length]).toEqual([0, 1]);
  });

  it('sem conexão, avisa e mantém o que mostrava', async () => {
    const { elemento, linhas, respostas } = await abrir('salas');
    respostas['GET admin/salas'] = { status: 404, texto: '<p>túnel</p>' };
    await passar(ATUALIZACAO);
    expect([elemento('aviso').textContent, linhas().length]).toEqual(['Sem conexão com a plataforma. Tentando de novo…', 1]);
  });
});

describe('projetos', () => {
  it('cadastra com os campos de quem administra, e as chaves saem da página ao fechar', async () => {
    const { elemento, clicar, enviar, mudancas, pedidos } = await abrir('projetos', {}, { 'POST admin/projetos': { status: 201, dados: { id: 'novo' } } });
    await clicar(elemento('novo-projeto'));
    expect([elemento('projeto').open, elemento('projeto-area-do-id').hidden, elemento('projeto-branch').value]).toEqual([true, false, '']);
    expect(elemento('projeto-repositorio-imagem').hidden).toBe(true); // ainda não há imagem
    expect(elemento('projeto-receita').children.map(({ value }) => value)).toEqual(['', 'receitas/loja.json', 'receitas/outra.json']);
    await enviar('projeto', { id: 'novo', nome: 'Novo', repositorio: 'r', branch: 'homologacao', github: 'chave-a', anthropic: 'chave-b', receita: 'receitas/outra.json', tetoPorSalaUsd: '12,50' });
    expect(mudancas()).toEqual([['POST admin/projetos', {
      id: 'novo', nome: 'Novo', repositorio: 'r', branch: 'homologacao', github: 'chave-a', anthropic: 'chave-b', receita: 'receitas/outra.json', modelo: 'modelo-a',
      tetoPorSalaUsd: 12.5, tetoDoPreparoUsd: null, dadosFicticios: '', demonstracao: '',
    }]]);
    expect([elemento('projeto').open, elemento('projeto-github').value, elemento('projeto-anthropic').value]).toEqual([false, '', '']);
    expect(elemento('andamento').textContent).toBe('Projeto cadastrado.');
    expect(pedidos.filter((pedido) => pedido === 'GET admin/projetos')).toHaveLength(2);
  });

  it('na edição, as chaves vêm vazias, com o final da cadastrada, e só vai o que mudou', async () => {
    const { elemento, botao, clicar, enviar, mudancas } = await abrir('projetos');
    await clicar(botao('Editar'));
    expect([elemento('projeto-github').value, elemento('projeto-github-dica').textContent]).toEqual(['', 'Cadastrada, termina em ab12. Deixe vazio para manter.']);
    expect([elemento('projeto-area-do-id').hidden, elemento('projeto-tetoPorSalaUsd').value]).toEqual([true, '2,5']);
    expect([elemento('projeto-repositorio-imagem').hidden, elemento('projeto-repositorio-imagem').textContent]).toEqual([false, expect.stringContaining('"Preparar de novo"')]);
    await enviar('projeto', { nome: 'Loja nova' });
    expect(mudancas()).toEqual([['PATCH admin/projetos/loja', { nome: 'Loja nova' }]]);
    await clicar(botao('Editar'));
    await enviar('projeto', { nome: 'Loja' }); // sem mudar nada, a chave é conferida de novo
    expect(mudancas().at(-1)).toEqual(['PATCH admin/projetos/loja', {}]);
  });

  it('o erro fica junto do campo, com o foco nele, e some ao tentar de novo', async () => {
    const recusa = { status: 400, dados: { erro: 'Informe de novo a chave.', campo: 'github' } };
    const { elemento, botao, clicar, enviar, documento, respostas } = await abrir('projetos', {}, { 'PATCH admin/projetos/loja': recusa });
    await clicar(botao('Editar'));
    await enviar('projeto', { repositorio: 'outro' });
    expect([elemento('projeto').open, elemento('projeto-github-erro').textContent, elemento('projeto-erro').textContent]).toEqual([true, 'Informe de novo a chave.', '']);
    expect([elemento('projeto-github').atributos.get('aria-invalid'), documento.activeElement === elemento('projeto-github')]).toEqual(['true', true]);
    respostas['PATCH admin/projetos/loja'] = { status: 503, dados: { erro: 'Sem banco.' } };
    await enviar('projeto');
    expect([elemento('projeto-github-erro').textContent, elemento('projeto-github').atributos.has('aria-invalid'), elemento('projeto-erro').textContent]).toEqual(['', false, 'Sem banco.']);
    expect(elemento('projeto-repositorio').value).toBe('outro');
  });

  it('a tela avisa de que branch e de que valores pode receber', () => {
    const html = lerPublico('admin.html').replace(/\s+/g, ' ');
    expect(html).toContain('Indique a branch de uma versão de teste ou homologação, nunca a de produção. A plataforma não tem como conferir isso.');
    expect(html).toContain('Só valores de teste. Eles entram na sala, onde um cliente pode conseguir vê-los.');
    expect(html).toMatch(/menos de 10 caracteres/);
    expect(html).toMatch(/valor trocado ou removido continua/i);
  });

  it('vários erros aparecem de uma vez, cada um no seu campo, com o foco no primeiro', async () => {
    const problemas = [{ campo: 'github', erro: 'Recusada.' }, { campo: 'anthropic', erro: 'Também.' }];
    const { elemento, botao, clicar, enviar, documento } = await abrir('projetos', {}, {
      'PATCH admin/projetos/loja': { status: 400, dados: { ...problemas[0], problemas } },
    });
    await clicar(botao('Editar'));
    await enviar('projeto', { github: 'x', anthropic: 'y' });
    expect([elemento('projeto-github-erro').textContent, elemento('projeto-anthropic-erro').textContent]).toEqual(['Recusada.', 'Também.']);
    expect(documento.activeElement).toBe(elemento('projeto-github'));
  });

  it('o que não pôde ser conferido é dito depois de salvar', async () => {
    const { elemento, botao, clicar, enviar } = await abrir('projetos', {}, {
      'PATCH admin/projetos/loja': { dados: { avisos: ['Não foi possível conferir a branch agora.'] } },
    });
    await clicar(botao('Editar'));
    await enviar('projeto', { branch: 'outra' });
    expect([elemento('projeto').open, elemento('andamento').textContent]).toEqual([false, 'Projeto atualizado: Loja. Não foi possível conferir a branch agora.']);
  });

  describe('segredos de teste', () => {
    const tudo = (no: NoFalso): NoFalso[] => [no, ...no.children.flatMap(tudo)];
    const linhasDos = (elemento: (id: string) => NoFalso) => elemento('projeto-segredos').children;
    const campos = (linha: NoFalso) => tudo(linha).filter(({ nome }) => nome === 'input');
    const remover = (linha: NoFalso) => tudo(linha).find(({ nome }) => nome === 'button')!;

    it('mostra só os nomes, e envia só o que mudou, entrou ou saiu', async () => {
      const { elemento, botao, clicar, enviar, mudancas, documento } = await abrir('projetos');
      await clicar(botao('Editar'));
      expect(linhasDos(elemento).map((linha) => campos(linha).map(({ type, value }) => [type, value]))).toEqual([[['password', '']], [['password', '']]]);
      expect(tudo(linhasDos(elemento)[0]!).some(({ textContent }) => textContent === 'CHAVE_A')).toBe(true);
      await enviar('projeto');
      expect(mudancas()).toEqual([['PATCH admin/projetos/loja', {}]]);

      await clicar(botao('Editar'));
      await clicar(elemento('projeto-novo-segredo'));
      const [nome, valor] = campos(linhasDos(elemento)[2]!);
      expect(documento.activeElement).toBe(nome);
      [nome!.value, valor!.value] = [' CHAVE_C ', ' valor c '];
      campos(linhasDos(elemento)[0]!)[0]!.value = 'valor a';
      await clicar(remover(linhasDos(elemento)[1]!));
      expect(linhasDos(elemento)).toHaveLength(2);
      expect(documento.activeElement).toBe(elemento('projeto-novo-segredo'));
      await enviar('projeto');
      expect(mudancas().slice(1)).toEqual([['PATCH admin/projetos/loja', { segredosDeTeste: { CHAVE_A: 'valor a', CHAVE_B: null, CHAVE_C: ' valor c ' } }]]);
      expect(linhasDos(elemento)).toEqual([]); // os valores saem da página
    });

    it('no cadastro, vão com o resto; a linha vazia não conta', async () => {
      const { elemento, clicar, enviar, mudancas } = await abrir('projetos');
      await clicar(elemento('novo-projeto'));
      expect(linhasDos(elemento)).toEqual([]);
      for (let i = 0; i < 2; i++) await clicar(elemento('projeto-novo-segredo'));
      const [nome, valor] = campos(linhasDos(elemento)[0]!);
      [nome!.value, valor!.value] = ['CHAVE', 'valor'];
      await enviar('projeto', { id: 'novo' });
      expect(mudancas()[0]![1].segredosDeTeste).toEqual({ CHAVE: 'valor' });
    });

    it('o nome repetido é dito antes de enviar, e o erro da plataforma aparece junto deles', async () => {
      const recusa = { status: 400, dados: { erro: 'CHAVE_A: o valor passa de 4 KB.', campo: 'segredosDeTeste' } };
      const { elemento, botao, clicar, enviar, mudancas, documento } = await abrir('projetos', {}, { 'PATCH admin/projetos/loja': recusa });
      await clicar(botao('Editar'));
      await clicar(elemento('projeto-novo-segredo'));
      const [nome, valor] = campos(linhasDos(elemento)[2]!);
      [nome!.value, valor!.value] = ['CHAVE_A', 'x'];
      await enviar('projeto');
      expect([mudancas(), elemento('projeto-segredosDeTeste-erro').textContent]).toEqual([[], 'O nome CHAVE_A está repetido.']);
      nome!.value = 'CHAVE_Z';
      await enviar('projeto');
      expect(elemento('projeto-segredosDeTeste-erro').textContent).toBe('CHAVE_A: o valor passa de 4 KB.');
      expect(documento.activeElement).toBe(elemento('projeto-segredosDeTeste'));
      expect(valor!.value).toBe('x'); // para corrigir sem digitar tudo de novo
    });
  });

  it('a atualização automática não mexe no formulário nem no foco', async () => {
    const { elemento, botao, clicar, dados, documento, linhas, texto } = await abrir('projetos');
    await clicar(botao('Editar'));
    elemento('projeto-nome').value = 'Pela metade';
    elemento('projeto-nome').focus();
    dados.projetos = [{ ...PROJETO, nome: 'Mudou lá fora' }];
    await passar(ATUALIZACAO);
    expect(texto(linhas()[0]!)).toContain('Mudou lá fora');
    expect([elemento('projeto-nome').value, documento.activeElement === elemento('projeto-nome'), elemento('projeto').open]).toEqual(['Pela metade', true, true]);
  });

  it('a imagem que falta mostra o comando, que pode ser copiado, e a plataforma não o executa', async () => {
    const copiar = vi.fn(async () => {});
    vi.stubGlobal('navigator', { clipboard: { writeText: copiar } });
    const { botao, clicar, linhas, texto, mudancas, elemento } = await abrir('projetos', { projetos: [{ ...PROJETO, imagemBase: 'ausente' }] });
    expect(texto(linhas()[0]!)).toContain('npm run imagem-base -- loja');
    await clicar(botao('Copiar'));
    expect(copiar).toHaveBeenCalledExactlyOnceWith('npm run imagem-base -- loja');
    expect([elemento('andamento').textContent, mudancas()]).toEqual(['Comando copiado.', []]);
  });

  it('desativar pede confirmação; reativar, não', async () => {
    const { botao, clicar, confirmar, mudancas, dados } = await abrir('projetos');
    await clicar(botao('Desativar'));
    await confirmar('cancelar');
    expect(mudancas()).toEqual([]);
    await clicar(botao('Desativar'));
    dados.projetos = [{ ...PROJETO, ativo: false }];
    await confirmar();
    expect(mudancas()).toEqual([['PATCH admin/projetos/loja', { ativo: false }]]);
    await clicar(botao('Reativar'));
    expect(mudancas().at(-1)).toEqual(['PATCH admin/projetos/loja', { ativo: true }]);
  });
});

describe('preparo', () => {
  const PREPARO = {
    id: 'p1', projetoId: 'loja', tipo: 'completo', estado: 'explorando', tetoUsd: 10, gastoUsd: 1.2, trabalhadoMs: 60_000, limiteMs: 7_200_000, provas: 0, tentativas: [],
    criadoEm: '2026-12-26T10:00:00Z',
  };
  const com = (preparo: Record<string, unknown> | undefined, campos: Record<string, unknown> = {}) => (
    { projetos: [{ ...PROJETO, comConhecimento: false, ...(preparo && { preparo: { ...PREPARO, ...preparo } }), ...campos }] }
  );
  const ESPERANDO = { estado: 'aguardando', pergunta: 'Qual <b>loja</b>?', venceEm: '2027-01-02T10:00:00Z' };
  const consultas = (pedidos: string[]) => pedidos.filter((pedido) => pedido === 'GET admin/projetos').length;

  it('antes de cadastrar, diz que o preparo começa sozinho e quanto pode gastar, com o teto digitado', async () => {
    const { elemento, clicar, enviar, mudancas, botao } = await abrir('projetos');
    await clicar(elemento('novo-projeto'));
    expect([elemento('projeto-preparo').hidden, elemento('projeto-salvar').textContent, elemento('projeto-receita').value]).toEqual([false, 'Cadastrar', '']);
    for (const chave of ['github', 'anthropic']) {
      elemento(`projeto-${chave}`).value = 'chave';
      elemento(`projeto-${chave}`).emitir('input');
    }
    expect(elemento('projeto-salvar').textContent).toBe('Cadastrar e preparar');
    expect(elemento('projeto-preparo').textContent).toMatch(/começa sozinho.*US\$ 10,00.*2 horas.*nunca a de produção/);
    elemento('projeto-tetoDoPreparoUsd').value = '3,5';
    elemento('projeto-tetoDoPreparoUsd').emitir('input');
    expect(elemento('projeto-preparo').textContent).toContain('US$ 3,50');
    await enviar('projeto', { id: 'novo' });
    expect(mudancas()[0]![1]).toMatchObject({ id: 'novo', tetoDoPreparoUsd: 3.5 });
    expect(mudancas()[0]![1]).not.toHaveProperty('receita'); // sem arquivo, quem a escreve é o agente
    await clicar(botao('Editar'));
    expect([elemento('projeto-preparo').hidden, elemento('projeto-salvar').textContent]).toEqual([true, 'Salvar']);
  });

  it('na edição, esvaziar o teto do preparo volta ao da plataforma, e a dica diz que receita vale', async () => {
    const { elemento, botao, clicar, enviar, mudancas } = await abrir('projetos', com(undefined, { tetoDoPreparoUsd: 3.5, receitaEmUso: { origem: 'preparo', comAjuste: false } }));
    await clicar(botao('Editar'));
    expect(elemento('projeto-tetoDoPreparoUsd').value).toBe('3,5');
    expect(elemento('projeto-receita-dica').textContent).toMatch(/Está em uso a receita que o agente escreveu/);
    expect(elemento('projeto-receita').children.map(({ value }) => value)).toEqual(['receitas/loja.json', 'receitas/outra.json']); // a que existe não pode ser tirada
    await enviar('projeto', { tetoDoPreparoUsd: '' });
    expect(mudancas()).toEqual([['PATCH admin/projetos/loja', { tetoDoPreparoUsd: null }]]);
  });

  it('com um preparo em andamento, atualiza a cada 5 s, só com a aba do navegador visível e sem acumular pedidos', async () => {
    const { documento, pedidos, dados } = await abrir('projetos', com({}));
    expect(consultas(pedidos)).toBe(1);
    await passar(5000);
    expect(consultas(pedidos)).toBe(2);
    documento.hidden = true;
    documento.emitir('visibilitychange');
    await passar(60_000);
    expect(consultas(pedidos)).toBe(2);
    documento.hidden = false;
    documento.emitir('visibilitychange');
    await passar();
    expect(consultas(pedidos)).toBe(3);
    const rapido = globalThis.fetch;
    let soltar = () => {};
    vi.stubGlobal('fetch', async (...args: Parameters<typeof fetch>) => {
      await new Promise<void>((resolve) => { soltar = resolve; });
      return rapido(...args);
    });
    await passar(5000); // esta fica sem resposta
    await passar(14_000);
    expect(consultas(pedidos)).toBe(3);
    vi.stubGlobal('fetch', rapido);
    dados.projetos = com({ estado: 'pronto' }).projetos;
    soltar();
    await passar();
    expect(consultas(pedidos)).toBe(4);
    await passar(5000);
    expect(consultas(pedidos)).toBe(4); // sem nada em andamento, a de sempre
  });

  it('o texto da VM entra como texto, e a mudança de situação é anunciada uma vez', async () => {
    const { elemento, linhas, texto, dados } = await abrir('projetos', com({ andamento: '<img src=x>' }));
    expect(texto(linhas()[0]!)).toContain('Agora: <img src=x>.');
    expect(elemento('anuncio').textContent).toBe('');
    Object.assign(dados, com(ESPERANDO));
    await passar(5000);
    expect(elemento('anuncio').textContent).toBe('Loja: O agente precisa de uma resposta sua.');
    expect(texto(linhas()[0]!)).toContain('Qual <b>loja</b>?');
    await passar(5000);
    expect(elemento('anuncio').textContent).toBe('');
  });

  it('a atualização não mexe no que se digita na resposta nem no foco, também se a situação mudar', async () => {
    const { elemento, botao, clicar, dados, documento } = await abrir('projetos', com(ESPERANDO));
    await clicar(botao('Responder'));
    expect([elemento('resposta').open, elemento('resposta-pergunta').textContent, elemento('resposta-salvar').textContent]).toEqual([true, 'Qual <b>loja</b>?', 'Enviar resposta']);
    elemento('resposta-texto').value = 'Pela met';
    elemento('resposta-texto').focus();
    Object.assign(dados, com({ estado: 'interrompido' }));
    await passar(5000);
    expect([elemento('resposta-texto').value, documento.activeElement === elemento('resposta-texto'), elemento('resposta').open]).toEqual(['Pela met', true, true]);
  });

  it('a resposta recusada continua na tela, e o botão leva aos segredos de teste sem perdê-la', async () => {
    const caminho = 'POST admin/projetos/loja/preparo/resposta';
    const { elemento, botao, clicar, enviar, documento, mudancas, respostas } = await abrir('projetos', com(ESPERANDO), {
      [caminho]: { status: 400, dados: { erro: 'Parece uma chave. Cadastre-a em "Segredos de teste".', campo: 'texto' } },
    });
    await clicar(botao('Responder'));
    elemento('resposta-texto').value = 'a de vendas';
    elemento('resposta-texto').emitir('input');
    await enviar('resposta');
    expect([elemento('resposta').open, elemento('resposta-texto').value, elemento('resposta-texto-erro').textContent]).toEqual([true, 'a de vendas', 'Parece uma chave. Cadastre-a em "Segredos de teste".']);
    expect(documento.activeElement).toBe(elemento('resposta-texto'));
    await clicar(elemento('resposta-segredos'));
    expect([elemento('resposta').open, elemento('projeto').open, documento.activeElement === elemento('projeto-segredosDeTeste')]).toEqual([false, true, true]);
    elemento('projeto-cancelar').emitir('click');
    await clicar(botao('Responder'));
    expect(elemento('resposta-texto').value).toBe('a de vendas');
    delete respostas[caminho];
    await enviar('resposta');
    expect(mudancas().at(-1)).toEqual([caminho, { preparo: 'p1', pergunta: 'Qual <b>loja</b>?', texto: 'a de vendas' }]);
    expect(elemento('resposta').open).toBe(false);
    await clicar(botao('Responder')); // a mesma pergunta, de novo
    expect(elemento('resposta-texto').value).toBe('');
  });

  it('a resposta começada nunca fica no navegador, e a que uma versão anterior deixou é apagada ao abrir', async () => {
    const guardados = new Map([['respostas-ao-agente', '[["p1 Qual?","de outra pessoa"]]']]);
    const { elemento, botao, clicar, janela } = await abrir('projetos', com(ESPERANDO), {}, guardados);
    expect(guardados.size).toBe(0);
    await clicar(botao('Responder'));
    elemento('resposta-texto').value = 'a de vendas';
    elemento('resposta-texto').emitir('input');
    janela.emitir('pagehide');
    expect(guardados.size).toBe(0);
  });

  it('sem acesso ao armazenamento do navegador, a página funciona', async () => {
    const { linhas } = await abrir('projetos', com(ESPERANDO), {}, null);
    expect(linhas()).toHaveLength(1);
  });

  it('se a sessão acaba com uma resposta escrita, avisa para copiá-la, e só vai para a entrada ao fechar', async () => {
    const { elemento, botao, clicar, enviar, local, respostas } = await abrir('projetos', com(ESPERANDO));
    const semSessao = { status: 401, dados: { erro: 'Entre de novo.' } };
    await clicar(botao('Responder'));
    elemento('resposta-texto').value = 'a de vendas';
    Object.assign(respostas, { 'GET admin/projetos': semSessao, 'POST admin/projetos/loja/preparo/resposta': semSessao });
    await passar(5000);
    const AVISO = 'Sua sessão terminou. Copie a resposta antes de entrar de novo.';
    expect([local.replace.mock.calls.length, elemento('resposta').open, elemento('resposta-erro').textContent]).toEqual([0, true, AVISO]);
    await enviar('resposta');
    expect([local.replace.mock.calls.length, elemento('resposta-texto').value, elemento('resposta-erro').textContent]).toEqual([0, 'a de vendas', AVISO]);
    elemento('resposta-cancelar').emitir('click');
    await passar();
    expect(local.replace).toHaveBeenCalledOnce();
  });

  it('se a sessão acaba sem nada escrito, vai para a entrada na hora', async () => {
    const { botao, clicar, local, respostas } = await abrir('projetos', com(ESPERANDO));
    await clicar(botao('Responder'));
    respostas['GET admin/projetos'] = { status: 401, dados: { erro: 'Entre de novo.' } };
    await passar(5000);
    expect(local.replace).toHaveBeenCalledOnce();
  });

  it('o foco numa caixa de texto que a atualização tira passa ao título do projeto', async () => {
    const { linhas, dados, documento } = await abrir('projetos', com(ESPERANDO));
    const todos = (no: NoFalso): NoFalso[] => [no, ...no.children.flatMap(todos)];
    todos(linhas()[0]!).find(({ className }) => className === 'citado')!.focus();
    Object.assign(dados, com({}));
    await passar(5000);
    expect(documento.activeElement).toBe(todos(linhas()[0]!).find(({ nome }) => nome === 'h3'));
  });

  it('cancelar o que nem saiu da fila não fala em parar de gastar', async () => {
    const { elemento, botao, clicar, confirmar } = await abrir('projetos', com({ estado: 'na-fila', posicaoNaFila: 1, gastoUsd: 0, trabalhadoMs: 0 }));
    await clicar(botao('Cancelar'));
    await confirmar();
    expect(elemento('andamento').textContent).toBe('Cancelado: Loja. Ele saiu da fila.');
  });

  it('se a pergunta mudou enquanto se escrevia, a resposta não vai para a outra', async () => {
    const { elemento, botao, clicar, enviar, dados, mudancas } = await abrir('projetos', com(ESPERANDO));
    await clicar(botao('Responder'));
    Object.assign(dados, com({ ...ESPERANDO, pergunta: 'E o banco?' }));
    await passar(5000);
    await enviar('resposta', { texto: 'A de vendas.' });
    expect([mudancas(), elemento('resposta-texto').value]).toEqual([[], 'A de vendas.']);
    expect(elemento('resposta-texto-erro').textContent).toMatch(/pergunta do agente mudou/);
  });

  it('"Cancelar" confirma com o que se perde, e não é oferecido de novo enquanto a máquina sai', async () => {
    const { elemento, botao, clicar, confirmar, mudancas, documento } = await abrir('projetos', com({}));
    await clicar(botao('Cancelar'));
    expect(elemento('confirmacao-titulo').textContent).toBe('Cancelar o preparo de Loja?');
    expect([elemento('confirmacao-voltar').textContent, elemento('confirmacao-confirmar').textContent]).toEqual(['Voltar', 'Cancelar o preparo']);
    await confirmar('cancelar');
    expect(mudancas()).toEqual([]);
    await clicar(botao('Cancelar'));
    await confirmar();
    expect(mudancas()).toEqual([['POST admin/projetos/loja/preparo/cancelar', {}]]);
    expect(botao('Cancelar')).toBeUndefined();
    expect(documento.activeElement!.textContent).toBe('Loja'); // o botão usado sumiu: o foco fica no projeto
  });

  it('"Preparar de novo" e "Estudar o projeto" confirmam, e um clique duplo não pede duas vezes', async () => {
    const { elemento, botao, clicar, confirmar, mudancas } = await abrir('projetos', com(undefined));
    await clicar(botao('Estudar o projeto'));
    expect(elemento('confirmacao-texto').textContent).toContain('US$ 10,00');
    await confirmar();
    await clicar(botao('Preparar de novo'));
    expect(elemento('confirmacao-voltar').textContent).toBe('Cancelar');
    elemento('confirmacao').returnValue = 'confirmar';
    elemento('confirmacao').close();
    expect(botao('Preparar de novo').disabled).toBe(true);
    elemento('confirmacao').emitir('close');
    await passar();
    expect(mudancas()).toEqual([['POST admin/projetos/loja/preparo', { tipo: 'estudo' }], ['POST admin/projetos/loja/preparo', { tipo: 'completo' }]]);
  });

  it('"Tentar de novo" repete o mesmo tipo, e a recusa aparece', async () => {
    const { elemento, botao, clicar, confirmar, mudancas } = await abrir('projetos', com({ tipo: 'estudo', estado: 'interrompido' }), {
      'POST admin/projetos/loja/preparo': { status: 409, dados: { erro: 'Não há imagem.' } },
    });
    await clicar(botao('Tentar de novo'));
    await confirmar();
    expect([mudancas(), elemento('erro').textContent]).toEqual([[['POST admin/projetos/loja/preparo', { tipo: 'estudo' }]], 'Não há imagem.']);
  });

  it('o ajuste no código abre à parte, como texto', async () => {
    const { elemento, botao, clicar } = await abrir('projetos', com(undefined, { receitaEmUso: { origem: 'preparo', comAjuste: true } }), {
      'GET admin/projetos/loja/ajuste': { dados: { ajuste: '-a\n+<b>' } },
    });
    await clicar(botao('Ver ajuste'));
    expect([elemento('ajuste').open, elemento('ajuste-texto').textContent, elemento('ajuste-texto').hidden]).toEqual([true, '-a\n+<b>', false]);
  });

  it('desativar avisa que o preparo em andamento é cancelado', async () => {
    const { elemento, botao, clicar } = await abrir('projetos', com({}));
    await clicar(botao('Desativar'));
    expect(elemento('confirmacao-texto').textContent).toMatch(/preparo em andamento é cancelado.*US\$ 1,20/);
  });
});

describe('pessoas', () => {
  it('cadastra, e a senha não fica na página', async () => {
    const { elemento, clicar, enviar, mudancas } = await abrir('pessoas', {}, { 'POST admin/usuarios': { status: 201, dados: { id: 'p2' } } });
    await clicar(elemento('nova-pessoa'));
    expect(elemento('pessoa-papel').value).toBe('cliente');
    await enviar('pessoa', { nome: 'Caio', email: 'caio@exemplo.com', senha: 'senha do caio' });
    expect(mudancas()).toEqual([['POST admin/usuarios', { nome: 'Caio', email: 'caio@exemplo.com', papel: 'cliente', senha: 'senha do caio' }]]);
    expect([elemento('pessoa').open, elemento('pessoa-senha').value]).toEqual([false, '']);
  });

  it('edita o nome e o papel, menos o próprio papel', async () => {
    const eu = { ...PESSOA, id: 'eu', nome: 'Ana', papel: 'administrador', voce: true };
    const { elemento, botao, clicar, enviar, mudancas } = await abrir('pessoas', { usuarios: [PESSOA, eu] });
    await clicar(botao('Editar'));
    expect([elemento('pessoa-area-do-email').hidden, elemento('pessoa-area-da-senha').hidden, elemento('pessoa-papel').disabled]).toEqual([true, true, false]);
    await enviar('pessoa', { papel: 'administrador' });
    expect(mudancas()).toEqual([['PATCH admin/usuarios/p1', { papel: 'administrador' }]]);
    await clicar(botao('Editar', 1));
    expect(elemento('pessoa-papel').disabled).toBe(true);
  });

  it('os projetos são marcados numa lista, e só a diferença é enviada; o que falhou pode ser repetido', async () => {
    const projetos = [PROJETO, { ...PROJETO, id: 'b', nome: '<b>B</b>' }, { ...PROJETO, id: 'c', nome: 'C' }];
    const { elemento, botao, clicar, enviar, mudancas, respostas } = await abrir('pessoas', { projetos }, { 'DELETE admin/projetos/loja/clientes/p1': { status: 503, dados: { erro: 'Sem banco.' } } });
    await clicar(botao('Projetos'));
    const caixas = elemento('vinculos-opcoes').children.map((opcao) => opcao.children[0]!);
    expect(caixas.map(({ checked }) => checked)).toEqual([true, false, false]);
    expect(elemento('vinculos-opcoes').children[1]!.children[1]!.textContent).toBe('<b>B</b>');
    [caixas[0]!.checked, caixas[1]!.checked] = [false, true];
    await enviar('vinculos');
    expect(mudancas()).toEqual([['PUT admin/projetos/b/clientes/p1'], ['DELETE admin/projetos/loja/clientes/p1']]);
    expect([elemento('vinculos').open, elemento('vinculos-erro').textContent]).toEqual([true, 'Sem banco.']);
    delete respostas['DELETE admin/projetos/loja/clientes/p1'];
    await enviar('vinculos');
    expect([mudancas().slice(2), elemento('vinculos').open]).toEqual([[['DELETE admin/projetos/loja/clientes/p1']], false]);
  });

  it('a senha de outra pessoa não pede a atual; a própria pede, e leva à entrada', async () => {
    const eu = { ...PESSOA, id: 'eu', nome: 'Ana', papel: 'administrador', voce: true };
    const { elemento, botao, clicar, enviar, mudancas, local } = await abrir('pessoas', { usuarios: [PESSOA, eu] });
    await clicar(botao('Definir nova senha'));
    expect(elemento('senha-area-da-atual').hidden).toBe(true);
    await enviar('senha', { senha: 'senha nova da bia' });
    expect(mudancas()).toEqual([['PATCH admin/usuarios/p1', { senha: 'senha nova da bia' }]]);
    expect(elemento('senha-senha').value).toBe('');
    await clicar(botao('Trocar minha senha', 1));
    expect(elemento('senha-area-da-atual').hidden).toBe(false);
    await enviar('senha', { senhaAtual: 'a de agora', senha: 'a que vem depois' });
    expect(mudancas().at(-1)).toEqual(['PATCH admin/usuarios/eu', { senha: 'a que vem depois', senhaAtual: 'a de agora' }]);
    expect(local.replace).toHaveBeenCalledExactlyOnceWith(expect.stringContaining('/_plataforma/entrar.html?volta='));
  });

  it('desativar confirma, e a recusa do servidor aparece', async () => {
    const { elemento, botao, clicar, confirmar } = await abrir('pessoas', {}, { 'PATCH admin/usuarios/p1': { status: 409, dados: { erro: 'É o último.' } } });
    await clicar(botao('Desativar'));
    expect(elemento('confirmacao-titulo').textContent).toBe('Desativar Bia?');
    await confirmar();
    expect(elemento('erro').textContent).toBe('É o último.');
  });
});

describe('salas', () => {
  it('nomes de fora entram como texto, e "Entrar" é um link para a sala', async () => {
    const { linhas, texto, botao } = await abrir('salas', { abertas: [{ ...SALA, donoNome: '<img src=x>' }] });
    expect(texto(linhas()[0]!)).toContain('Loja, de <img src=x>');
    expect(botao('Entrar').href).toBe('/_plataforma/sala.html?sala=aaaaaaa1');
    expect(lerPublico('admin.js') + lerPublico('chat-mensagens.js')).not.toMatch(/innerHTML|insertAdjacentHTML|outerHTML/);
  });

  it('a branch abre no GitHub, em outra aba', async () => {
    const branchNoGithub = 'https://github.com/exemplo/loja/tree/sala/aaaaaaa1';
    const { botao } = await abrir('salas', { abertas: [{ ...SALA, branchNoGithub }] });
    expect(botao('Branch no GitHub')).toMatchObject({ nome: 'a', href: branchNoGithub, target: '_blank', rel: 'noopener' });
    expect(botao('Entrar').target).not.toBe('_blank');
  });

  it('encerrar pede confirmação, diz de quem é, e uma sala ocupada não trava as outras', async () => {
    const outra = { ...SALA, id: 'bbbbbbb2', donoNome: 'Caio', criadaEm: '2026-12-25T09:00:00Z' };
    const { elemento, botao, clicar, confirmar, mudancas, dados, documento } = await abrir('salas', { abertas: [SALA, outra] });
    await clicar(botao('Encerrar'));
    expect(elemento('confirmacao-titulo').textContent).toBe('Encerrar a sala de Bia?');
    dados.abertas = [outra];
    elemento('confirmacao').returnValue = 'confirmar';
    elemento('confirmacao').close();
    expect([botao('Encerrar').disabled, botao('Encerrar', 1).disabled, elemento('andamento').textContent]).toEqual([true, false, 'Encerrando a sala: Loja, de Bia…']);
    await passar();
    expect(mudancas()).toEqual([['DELETE salas/aaaaaaa1']]);
    expect(elemento('andamento').textContent).toBe('Sala encerrada: Loja, de Bia.');
    expect(documento.activeElement).toBe(elemento('titulo-salas')); // a linha com o foco sumiu
    await confirmar('cancelar');
    expect(mudancas()).toHaveLength(1);
  });

  it('encerrar sem conseguir guardar as alterações diz isso, e o aviso fica', async () => {
    const { elemento, botao, clicar, confirmar } = await abrir('salas', { abertas: [SALA] }, { 'DELETE salas/aaaaaaa1': { dados: { alteracoes: 'nao-guardadas' } } });
    await clicar(botao('Encerrar'));
    await confirmar('confirmar');
    await passar(30_000);
    expect(elemento('andamento').textContent)
      .toBe('Sala encerrada: Loja, de Bia. Não foi possível guardar uma cópia das alterações.');
  });

  it('o teto novo é lido como se escreve aqui, e a recusa fica no campo', async () => {
    const { elemento, botao, clicar, enviar, mudancas, respostas } = await abrir('salas', {}, { 'PATCH admin/salas/aaaaaaa1': { status: 400, dados: { erro: 'Maior que o gasto.', campo: 'tetoUsd' } } });
    await clicar(botao('Aumentar teto'));
    expect(elemento('teto-sala').textContent).toBe('Loja, de Bia: US$ 1,00 de US$ 10,00.');
    await enviar('teto', { tetoUsd: '0,5' });
    expect([elemento('teto-tetoUsd-erro').textContent, elemento('teto').open]).toEqual(['Maior que o gasto.', true]);
    delete respostas['PATCH admin/salas/aaaaaaa1'];
    await enviar('teto', { tetoUsd: '25,50' });
    expect(mudancas()).toEqual([['PATCH admin/salas/aaaaaaa1', { tetoUsd: 0.5 }], ['PATCH admin/salas/aaaaaaa1', { tetoUsd: 25.5 }]]);
    expect(elemento('teto').open).toBe(false);
  });

  it('a atualização mantém os elementos e o foco, também quando entra uma sala nova na frente', async () => {
    const { linhas, botao, dados, documento } = await abrir('salas');
    const [linha, encerrar] = [linhas()[0], botao('Encerrar')];
    encerrar.focus();
    dados.abertas = [SALA, { ...SALA, id: 'bbbbbbb2', criadaEm: '2026-12-25T11:00:00Z' }];
    await passar(ATUALIZACAO);
    expect([linhas().length, linhas()[1] === linha, documento.activeElement === encerrar]).toEqual([2, true, true]);
  });

  it('as encerradas vêm em partes, e as já abertas ficam depois da atualização', async () => {
    const encerrada = (id: string) => ({ ...SALA, id, encerradaEm: '2026-12-25T11:30:00Z' });
    const { elemento, linhas, clicar, dados } = await abrir('salas', { encerradas: [encerrada('0000000c'), encerrada('0000000b')], haMais: true }, {
      'GET admin/salas?antes=0000000b': { dados: { encerradas: [encerrada('0000000a')], haMais: false } },
    });
    expect([linhas('encerradas').length, elemento('mais-encerradas').hidden]).toEqual([2, false]);
    await clicar(elemento('mais-encerradas'));
    expect([linhas('encerradas').length, elemento('mais-encerradas').hidden]).toEqual([3, true]);
    dados.encerradas = [encerrada('0000000d'), encerrada('0000000c')];
    await passar(ATUALIZACAO);
    expect([linhas('encerradas').length, elemento('mais-encerradas').hidden]).toEqual([4, true]);
  });

  it('a conversa da encerrada abre em partes, só para ler', async () => {
    const evento = (n: number, tipo: string, texto: string) => ({ n, quando: '2026-12-25T10:00:00Z', tipo, texto });
    const { elemento, botao, clicar, texto, respostas } = await abrir('salas', { abertas: [], encerradas: [{ ...SALA, encerradaEm: '2026-12-25T11:30:00Z' }] }, {
      'GET admin/salas/aaaaaaa1/conversa?desde=0': { dados: { eventos: [evento(1, 'pedido', '<script>x</script>'), evento(2, 'resposta', '**Pronto**')], proxima: 99 } },
      'GET admin/salas/aaaaaaa1/conversa?desde=99': { status: 503, dados: { erro: 'Sem banco.' } },
    });
    await clicar(botao('Conversa', 0, 'encerradas'));
    expect(elemento('conversa-titulo').textContent).toBe('Conversa: Loja, de Bia');
    const mensagens = elemento('conversa-mensagens');
    expect(mensagens.children.map(({ className }) => className)).toEqual(['mensagem cliente', 'mensagem agente']);
    expect(texto(mensagens)).toContain('<script>x</script>');
    await clicar(elemento('conversa-mais'));
    expect([elemento('recado-conversa').textContent, elemento('conversa-mais').hidden]).toEqual(['Sem banco.', false]);
    respostas['GET admin/salas/aaaaaaa1/conversa?desde=99'] = { dados: { eventos: [evento(2, 'resposta', 'repetida'), evento(3, 'resposta', 'Mais')] } };
    await clicar(elemento('conversa-mais'));
    expect([mensagens.children.length, elemento('conversa-mais').hidden]).toEqual([3, true]);
  });

  it('sem conversa, diz; e a de uma sala não aparece na de outra', async () => {
    const { elemento, botao, clicar } = await abrir('salas', {}, { 'GET admin/salas/aaaaaaa1/conversa?desde=0': { dados: { eventos: [] } } });
    await clicar(botao('Conversa'));
    expect([elemento('recado-conversa').textContent, elemento('conversa-mensagens').hidden]).toEqual(['Nenhuma conversa nesta sala.', true]);
  });
});

describe('os pontos de uma sala', () => {
  const LISTA = 'GET admin/salas/aaaaaaa1/pontos';
  const RETIRADA = 'POST admin/salas/aaaaaaa1/pontos/2/retirada';
  const GITHUB = 'https://github.com/exemplo/loja';
  const [C1, C2, C3] = ['1', '2', '3'].map((numero) => numero.repeat(40)) as [string, string, string];
  const ponto = (numero: number, campos: Record<string, unknown> = {}) => (
    { numero, titulo: `Ponto ${numero}`, descricao: 'O que muda.', frase: 'preciso disso', situacao: 'rascunho', commits: [], ...campos });
  const naFila = ponto(2, { situacao: 'na-fila', enviadoPor: 'Bia', enviadoEm: '2026-12-26T12:00:00Z', atraso: 'A chave não pode criar issues.', podeDevolver: true });
  const comPontos = { ...SALA, pontos: { total: 2, pendentes: 1, atrasados: 1 } };

  async function abrirPontos(pontos: unknown[], { encerrada = false, foraDaLista = [] as unknown[] } = {}) {
    const lista = { encerrada, pontos, foraDaLista };
    const salas = encerrada ? { abertas: [], encerradas: [{ ...comPontos, encerradaEm: '2026-12-26T13:00:00Z' }] } : { abertas: [comPontos] };
    const pagina = await abrir('salas', salas, { [LISTA]: { dados: lista } });
    const todos = (no: NoFalso): NoFalso[] => [no, ...no.children.flatMap(todos)];
    const itens = () => pagina.elemento('pontos-lista').children;
    const visivel = (no: NoFalso): boolean => !no.hidden && (!no.pai || visivel(no.pai));
    const textos = (i: number) => todos(itens()[i]!).filter((no) => visivel(no) && no.textContent && no.className !== 'so-leitor').map(({ textContent }) => textContent);
    const links = (i: number) => todos(itens()[i]!).filter(({ nome }) => nome === 'a');
    const devolver = (i: number) => todos(itens()[i]!).find((no) => no.nome === 'button' && no.textContent === 'Devolver ao cliente')!;
    await pagina.clicar(pagina.botao('Pontos (2)', 0, encerrada ? 'encerradas' : 'salas'));
    return { ...pagina, lista, itens, visivel, textos, links, devolver };
  }

  it('sem pontos, não há o que abrir, e o número do botão acompanha a lista', async () => {
    const { botao, dados } = await abrir('salas');
    expect(botao('Pontos (2)')).toBeUndefined();
    dados.abertas = [comPontos];
    await passar(ATUALIZACAO);
    const este = botao('Pontos (2)');
    expect(este.nome).toBe('button');
    dados.abertas = [{ ...comPontos, pontos: { ...comPontos.pontos, total: 3 } }];
    await passar(ATUALIZACAO);
    expect(botao('Pontos (3)')).toBe(este);
  });

  it.each([false, true])('a sala só com mudanças fora da lista abre o diálogo com elas (encerrada: %s)', async (encerrada) => {
    const so = { ...SALA, encerradaEm: '2026-12-26T13:00:00Z', pontos: { total: 0, pendentes: 0, atrasados: 0, foraDaLista: 2 } };
    const { botao, clicar, elemento } = await abrir('salas', encerrada ? { abertas: [], encerradas: [so] } : { abertas: [so] }, {
      [LISTA]: { dados: { encerrada, pontos: [], foraDaLista: [{ mudanca: 1, resumo: 'Menu azul' }, { mudanca: 2, resumo: 'Rodapé' }] } },
    });
    await clicar(botao('Mudanças fora da lista (2)', 0, encerrada ? 'encerradas' : 'salas'));
    expect([elemento('pontos-da-sala').open, elemento('pontos-conteudo').hidden, elemento('pontos-lista').hidden, elemento('pontos-fora').hidden]).toEqual([true, false, true, false]);
    expect(elemento('pontos-lista-de-fora').children.map(({ textContent }) => textContent)).toEqual(['Menu azul', 'Rodapé']);
  });

  it('mostra a situação, a issue e os commits, com links seguros, e o texto de fora entra como texto', async () => {
    const { elemento, textos, links, itens, visivel, devolver } = await abrirPontos([
      ponto(1, {
        situacao: 'enviado', titulo: '<img src=x>', enviadoPor: 'Bia', enviadoEm: '2026-12-26T12:00:00Z', tela: '/clientes', simulado: 'o envio', desfeito: 'parte',
        issue: { numero: 12, endereco: `${GITHUB}/issues/12` }, motivoDasImagens: 'O GitHub não aceitou.', depois: { mudanca: 1, tela: 0 },
        commits: [{ commit: C1, endereco: `${GITHUB}/commit/${C1}` }, { commit: C2, desfeito: true }, { commit: C3, foraDoGithub: true }],
      }),
      naFila, ponto(3, { situacao: 'criando' }), ponto(4, { situacao: 'impossivel', atraso: 'O repositório mudou.', commits: [{ commit: C1 }] }), ponto(5, { fraseDe: 'Ana', desfeito: 'tudo' }),
    ], { foraDaLista: [{ mudanca: 9, resumo: 'Menu azul' }] });
    expect([elemento('pontos-da-sala').open, elemento('pontos-titulo').textContent]).toEqual([true, 'Pontos: Loja, de Bia']);
    expect(textos(0)).toEqual(expect.arrayContaining([
      '1. <img src=x>', 'Enviado', expect.stringMatching(/^Bia enviou em 26\/12\/2026 às /), 'Issue #12', 'As imagens não estão na issue: O GitHub não aceitou.',
      'Parte das mudanças foi desfeita na sala.', 'Tela: /clientes', 'Bia disse: “preciso disso”', 'O que muda.', 'Simulado na sala, sem efeito real: o envio',
      '1111111', '2222222 (desfeito)', '3333333 (fora do GitHub)',
    ]));
    expect(links(0).map(({ href, target, rel }) => [href, target, rel])).toEqual([
      [`${GITHUB}/issues/12`, '_blank', 'noopener noreferrer'], [`${GITHUB}/commit/${C1}`, '_blank', 'noopener noreferrer'],
    ]);
    expect([1, 2, 3, 4].map((i) => textos(i)[1])).toEqual(['Na fila', 'Criando a issue', 'Não foi possível enviar', 'Ainda não enviado']);
    expect(textos(1)).toContain('Atraso: A chave não pode criar issues.');
    expect(textos(3)).toEqual(expect.arrayContaining(['Motivo: O repositório mudou.', '1111111'])); // sem saber se o commit está no GitHub, não diz nada
    expect(textos(4)).toEqual(expect.arrayContaining(['Todas as mudanças foram desfeitas na sala.', 'Ana disse: “preciso disso”']));
    expect(itens().map((_, i) => visivel(devolver(i)))).toEqual([false, true, false, false, false]);
    expect([elemento('pontos-fora').hidden, elemento('pontos-lista-de-fora').children.map(({ textContent }) => textContent)]).toEqual([false, ['Menu azul']]);
  });

  it('um endereço que não é do GitHub não vira link', async () => {
    const { links, textos } = await abrirPontos([ponto(1, { situacao: 'enviado', issue: { numero: 12, endereco: 'javascript:alert(1)' }, commits: [{ commit: C1, endereco: 'https://github.com.exemplo.invalid/x' }] })]);
    expect(links(0)).toEqual([]);
    expect(textos(0)).toEqual(expect.arrayContaining(['Issue #12', '1111111']));
  });

  it('devolver diz o efeito, confirma, atualiza a lista e deixa o foco no ponto', async () => {
    const { elemento, clicar, devolver, confirmar, textos, lista, mudancas, documento, itens, pedidos } = await abrirPontos([ponto(1), naFila]);
    expect(textos(1)).toContain('O ponto volta para a lista de quem abriu a sala, sem ser enviado.');
    await clicar(devolver(1));
    expect([elemento('confirmacao-titulo').textContent, elemento('confirmacao-texto').textContent, elemento('confirmacao-confirmar').textContent])
      .toEqual(['Devolver “Ponto 2” ao cliente?', 'O ponto volta para a lista de quem abriu a sala, sem ser enviado.', 'Devolver']);
    await confirmar('cancelar');
    expect(mudancas()).toEqual([]);
    await clicar(devolver(1));
    lista.pontos = [ponto(1), ponto(2)];
    documento.activeElement = documento.body; // o botão se desligou
    await confirmar();
    expect(mudancas()).toEqual([[RETIRADA, {}]]);
    expect([textos(1)[1], elemento('pontos-recado').textContent, elemento('pontos-erro').textContent]).toEqual(['Ainda não enviado', 'Devolvido: Ponto 2.', '']);
    expect(itens()[1]!.contains(documento.activeElement as unknown as NoFalso)).toBe(true);
    expect(pedidos.at(-1)).toBe('GET admin/salas'); // a contagem mudou
  });

  it('na sala encerrada, diz antes que ninguém poderá enviar de novo', async () => {
    const { elemento, clicar, devolver } = await abrirPontos([naFila], { encerrada: true });
    await clicar(devolver(0));
    expect(elemento('confirmacao-texto').textContent).toBe(
      'O ponto volta para a lista de quem abriu a sala, sem ser enviado. Como a sala foi encerrada, ninguém poderá enviá-lo de novo.');
  });

  it('a recusa aparece no diálogo, com a lista de agora', async () => {
    const { elemento, clicar, devolver, confirmar, respostas, lista, textos } = await abrirPontos([ponto(1), naFila]);
    respostas[RETIRADA] = { status: 409, dados: { erro: 'Este ponto não está mais na fila.' } };
    lista.pontos = [ponto(1), ponto(2, { situacao: 'criando' })];
    await clicar(devolver(1));
    await confirmar();
    expect([elemento('pontos-erro').textContent, elemento('pontos-recado').textContent, textos(1)[1]]).toEqual(['Não foi possível devolver “Ponto 2”: Este ponto não está mais na fila.', '', 'Criando a issue']);
  });

  it('sem conseguir atualizar depois de devolver, diz as duas coisas e mantém a lista', async () => {
    const { elemento, clicar, devolver, confirmar, respostas, itens } = await abrirPontos([ponto(1), naFila]);
    await clicar(devolver(1));
    respostas[LISTA] = { status: 503, dados: { erro: 'Sem banco.' } };
    await confirmar();
    expect([elemento('pontos-recado').textContent, elemento('pontos-erro').textContent, itens().length])
      .toEqual(['Devolvido: Ponto 2.', 'Não foi possível atualizar a lista: Sem banco.', 2]);
  });

  it('se a lista não abre, diz o motivo; e a de uma sala não aparece na de outra', async () => {
    const outra = { ...comPontos, id: 'bbbbbbb2', donoNome: 'Caio' };
    const { elemento, botao, clicar } = await abrir('salas', { abertas: [comPontos, outra] }, {
      [LISTA]: { dados: { encerrada: false, pontos: [naFila], foraDaLista: [] } }, 'GET admin/salas/bbbbbbb2/pontos': { status: 503, dados: { erro: 'Sem banco.' } },
    });
    await clicar(botao('Pontos (2)'));
    expect(elemento('pontos-lista').children).toHaveLength(1);
    elemento('pontos-da-sala').close();
    await clicar(botao('Pontos (2)', 1));
    expect([elemento('pontos-lista').children.length, elemento('pontos-erro').textContent, elemento('pontos-recado').textContent]).toEqual([0, 'Sem banco.', '']);
  });
});

describe('conhecimento', () => {
  it('mostra as duas listas, com a origem, e o texto de fora entra como texto', async () => {
    const { linhas, texto, botao } = await abrir('conhecimento', { produto: [{ ...ANOTACAO, texto: '<img src=x>\nlinha 2' }] });
    const [produto, tecnica] = [texto(linhas()[0]!), texto(linhas('tecnico')[0]!)];
    expect(produto).toContain('Tela de pedidos');
    expect(produto).toContain('<img src=x>\nlinha 2');
    expect(produto).toContain('Loja · sala aaaaaaa1 · branch main · abcdef0');
    for (const trecho of ['Problema e solução', '.NET 10, Nginx', 'O que funcionou:\nReiniciar.', 'O que não funcionou:\nEsperar.', 'Só este projeto usa']) expect(tecnica).toContain(trecho);
    expect([botao('Usar em outros projetos', 0, 'tecnico') !== undefined, botao('Usar em outros projetos') === undefined]).toEqual([true, true]);
    expect(lerPublico('admin-conhecimento.js') + lerPublico('admin-lista.js') + lerPublico('admin-pontos.js') + lerPublico('partes.js') + lerPublico('pontos-imagens.js') + lerPublico('admin-preparo.js') + lerPublico('admin-segredos.js')).not.toMatch(/innerHTML|insertAdjacentHTML|outerHTML/);
  });

  it('os filtros consultam de novo, e a atualização os mantém', async () => {
    const { elemento, pedidos, dados } = await abrir('conhecimento');
    expect(elemento('filtro-projeto').children.map(({ value, textContent }) => [value, textContent])).toEqual([['', 'Todos os projetos'], ['loja', 'Loja']]);
    const antes = elemento('filtro-tecnologia').children[0];
    elemento('filtro-projeto').value = 'loja';
    elemento('filtro-projeto').emitir('change');
    elemento('filtro-tecnologia').value = '.NET';
    elemento('filtro-tecnologia').emitir('change');
    await passar();
    expect(pedidos.at(-1)).toBe('GET admin/conhecimento?projeto=loja&tecnologia=.NET');
    expect(elemento('filtro-tecnologia').children[0]).toBe(antes); // sem opção nova, a lista aberta não é refeita
    dados.tecnologias = ['Vue'];
    await passar(ATUALIZACAO);
    expect(pedidos.at(-1)).toBe('GET admin/conhecimento?projeto=loja&tecnologia=.NET');
    expect([elemento('filtro-tecnologia').value, elemento('filtro-tecnologia').children.map(({ value }) => value)]).toEqual(['.NET', ['', '.NET', 'Vue']]);
  });

  it('sem nada, diz; com filtro, diz que é por causa dele', async () => {
    const { elemento } = await abrir('conhecimento', { produto: [], tecnico: [] });
    expect([elemento('vazio-conhecimento').textContent, elemento('vazio-tecnico').textContent]).toEqual(['Nenhuma anotação ainda.', 'Nenhuma anotação ainda.']);
    elemento('filtro-tecnologia').value = '.NET';
    elemento('filtro-tecnologia').emitir('change');
    await passar();
    expect([elemento('vazio-conhecimento').textContent, elemento('vazio-tecnico').textContent]).toEqual(['Nenhuma anotação ainda.', 'Nenhuma anotação com este filtro.']);
  });

  it('corrige só o que mudou, com a revisão lida; a recusa aparece no formulário', async () => {
    const { elemento, botao, clicar, enviar, mudancas, respostas } = await abrir('conhecimento');
    await clicar(botao('Corrigir'));
    expect([elemento('anotacao-titulo').textContent, elemento('anotacao-texto').value]).toEqual(['Corrigir: Tela de pedidos', 'Lista os pedidos.']);
    expect([elemento('anotacao-area-do-produto').hidden, elemento('anotacao-area-tecnica').hidden]).toEqual([false, true]);
    respostas['PATCH admin/conhecimento/k1'] = { status: 400, dados: { erro: 'Traz uma chave.' } };
    await enviar('anotacao', { texto: 'Outro.' });
    expect([elemento('anotacao').open, elemento('anotacao-erro').textContent]).toEqual([true, 'Traz uma chave.']);
    delete respostas['PATCH admin/conhecimento/k1'];
    await enviar('anotacao');
    expect(mudancas().at(-1)).toEqual(['PATCH admin/conhecimento/k1', { texto: 'Outro.', revisao: 3 }]);
    await clicar(botao('Corrigir'));
    await enviar('anotacao');
    expect(mudancas()).toHaveLength(2); // nada mudou
  });

  it('as tecnologias são editadas uma por linha', async () => {
    const { elemento, botao, clicar, enviar, mudancas } = await abrir('conhecimento');
    await clicar(botao('Corrigir', 0, 'tecnico'));
    expect(elemento('anotacao-tecnologias').value).toBe('.NET: 10\nNginx');
    await enviar('anotacao', { tecnologias: ' .NET : 9 \n\nSQL Server', naoFuncionou: '' });
    expect(mudancas()).toEqual([['PATCH admin/conhecimento/t1', { tecnologias: [{ nome: '.NET', versao: '9' }, { nome: 'SQL Server' }], naoFuncionou: '', revisao: 3 }]]);
  });

  it('a linha de tecnologia que ninguém tocou volta como era, mesmo com dois-pontos no nome ou na versão', async () => {
    const tecnologias = [{ nome: 'Padrão A:B' }, { nome: 'Imagem', versao: 'base:3' }, { nome: 'Node', versao: '22' }];
    const { elemento, botao, clicar, enviar, mudancas } = await abrir('conhecimento', { tecnico: [{ ...TECNICA, tecnologias }] });
    await clicar(botao('Corrigir', 0, 'tecnico'));
    const antes = elemento('anotacao-tecnologias').value as string;
    await enviar('anotacao', { tecnologias: antes.replace('Node: 22', 'Node: 24') });
    expect(mudancas()[0]![1].tecnologias).toEqual([...tecnologias.slice(0, 2), { nome: 'Node', versao: '24' }]);
  });

  it.each([
    ['apagar', /assunto.*Apague-a/, false, ''], ['corrigir', /Corrija-a/, false, 'A correção vale também para os outros projetos.'],
    ['liberar', /versão atual.*"Usar em outros projetos"/, true, ''], ['corrigir-e-liberar', /Corrija-a e depois toque em "Usar em outros projetos"/, false, ''],
  ])('a retida diz como voltar aos outros projetos: %s', async (saida, frase, podeLiberar, dica) => {
    const liberada = saida.endsWith('liberar') ? { liberada: { tecnologias: [], funcionou: 'velha' } } : {};
    const { elemento, linhas, texto, botao, clicar } = await abrir('conhecimento', { tecnico: [{ ...TECNICA, nosOutros: 'retida', saida, ...liberada }] });
    expect(texto(linhas('tecnico')[0]!)).toMatch(/Não vai aos outros projetos/);
    expect(texto(linhas('tecnico')[0]!)).toMatch(frase);
    expect(botao('Usar em outros projetos', 0, 'tecnico') !== undefined).toBe(podeLiberar);
    expect(botao('Corrigir', 0, 'tecnico') !== undefined).toBe(saida !== 'apagar');
    if (saida === 'apagar') return;
    await clicar(botao('Corrigir', 0, 'tecnico'));
    expect(elemento('anotacao-dica').textContent).toBe(dica);
  });

  it('diz que projetos chegaram ao máximo de anotações, em cada lista', async () => {
    const { elemento, dados } = await abrir('conhecimento', { noLimite: { produto: [], tecnico: ['Loja', 'Horta'] } });
    expect([elemento('limite-conhecimento').hidden, elemento('limite-tecnico').hidden]).toEqual([true, false]);
    expect(elemento('limite-tecnico').textContent).toMatch(/200 anotações.*Loja, Horta/);
    dados.noLimite = { produto: [], tecnico: [] };
    await passar(ATUALIZACAO);
    expect(elemento('limite-tecnico').hidden).toBe(true);
  });

  it('as listas vêm em partes: "Mostrar mais" pede outra, a atualização a mantém, e o filtro recomeça', async () => {
    const muitas = Array.from({ length: 51 }, (_, i) => ({ ...TECNICA, id: `t${i}`, assunto: `Recarga ${i}` }));
    const { elemento, clicar, pedidos, dados, documento, botao } = await abrir('conhecimento', { tecnico: muitas.slice(0, 50), maisConhecimento: { produto: false, tecnico: true } });
    expect([elemento('mais-conhecimento').hidden, elemento('mais-tecnico').hidden]).toEqual([true, false]);
    Object.assign(dados, { tecnico: muitas, maisConhecimento: { produto: false, tecnico: false } });
    await clicar(elemento('mais-tecnico'));
    expect(pedidos.at(-1)).toBe('GET admin/conhecimento?tecnicas=100');
    expect([elemento('mais-tecnico').hidden, documento.activeElement === botao('Usar em outros projetos', 50, 'tecnico')]).toEqual([true, true]);
    await passar(ATUALIZACAO);
    expect(pedidos.at(-1)).toBe('GET admin/conhecimento?tecnicas=100');
    elemento('filtro-projeto').value = 'loja';
    elemento('filtro-projeto').emitir('change');
    await passar();
    expect(pedidos.at(-1)).toBe('GET admin/conhecimento?projeto=loja');
  });

  it('apagar pede confirmação, e diz quando os outros projetos também a perdem', async () => {
    const { elemento, botao, clicar, confirmar, mudancas } = await abrir('conhecimento', { tecnico: [{ ...TECNICA, nosOutros: 'atual' }] });
    expect(botao('Apagar').querySelector('span')!.textContent).toBe(': Tela de pedidos, Loja'); // para o leitor de tela
    await clicar(botao('Apagar', 0, 'tecnico'));
    expect(elemento('confirmacao-texto').textContent).toContain('outros projetos');
    await confirmar('cancelar');
    expect(mudancas()).toEqual([]);
    await clicar(botao('Apagar'));
    await confirmar();
    expect(mudancas()).toEqual([['DELETE admin/conhecimento/k1']]);
  });

  it('"Usar em outros projetos" manda a revisão lida, e some quando a versão atual já é usada', async () => {
    const { elemento, linhas, texto, botao, clicar, mudancas, dados } = await abrir('conhecimento', { tecnico: [{ ...TECNICA, nosOutros: 'anterior', liberada: { tecnologias: [{ nome: '.NET', versao: '9' }], funcionou: 'Versão velha.' } }] });
    expect(texto(linhas('tecnico')[0]!)).toContain('Os outros projetos ainda recebem a versão anterior (.NET 9).\nO que funcionou:\nVersão velha.');
    dados.tecnico = [{ ...TECNICA, nosOutros: 'atual' }];
    await clicar(botao('Usar em outros projetos', 0, 'tecnico'));
    expect(mudancas()).toEqual([['POST admin/conhecimento/t1/liberar', { revisao: 3 }]]);
    expect([botao('Usar em outros projetos', 0, 'tecnico'), elemento('andamento').textContent]).toEqual([undefined, 'Em uso em outros projetos: Recarga.']);
  });

  it('a proposta do agente aparece ao lado da correção, e pode ser aceita ou descartada', async () => {
    const proposta = { texto: 'Do agente.', salaId: 'bbbbbbb2', branch: 'main', commit: 'fedcba9876', em: '2026-12-25T11:30:00Z' };
    const { linhas, texto, botao, clicar, confirmar, mudancas } = await abrir('conhecimento', { produto: [{ ...ANOTACAO, corrigida: true, proposta }] });
    expect(texto(linhas()[0]!)).toMatch(/Corrigida pelo administrador[^]*O agente propõe outro texto \(sala bbbbbbb2 · branch main · fedcba9\)\.\nDo agente\./);
    await clicar(botao('Descartar proposta'));
    await clicar(botao('Aceitar proposta'));
    await confirmar();
    expect(mudancas()).toEqual([
      ['POST admin/conhecimento/k1/proposta', { aceitar: false, revisao: 3 }], ['POST admin/conhecimento/k1/proposta', { aceitar: true, revisao: 3 }],
    ]);
  });
});

describe('cabeçalho', () => {
  it.each([['administrador', ['Suas salas', 'Administração']], ['cliente', ['Suas salas']]])('para %s: %j', async (papel, links) => {
    const pagina = montarPagina(lerPublico('inicio.html'), (caminho) => (
      caminho === 'sessao' ? { dados: { nome: 'Ana', papel } } : { dados: { salas: [], projetos: [], semVaga: false } }
    ));
    await import('../../public/inicio.js');
    await passar();
    expect(pagina.elemento('cabecalho').children[0]!.children.map(({ textContent }) => textContent)).toEqual(links);
  });
});
