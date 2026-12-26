import { describe, expect, it } from 'vitest';
import {
  avisoDeDesativar, avisoDoCadastro, dicaDoRepositorio, limitesDoPreparo, montarPreparo, novidadesDoPreparo, perguntaDoCancelamento, perguntaDoPreparo, preparando,
} from '../../public/admin-preparo.js';
import { dataEHora } from '../../public/inicio-estado.js';

const MIN = 60_000;
const LIMITES = { tetoUsd: 10, horas: 2, provas: 3 };
const ANTERIOR = 'Os clientes continuam usando a versão anterior.';
const PREPARO = {
  id: 'p1', projetoId: 'loja', tipo: 'completo', estado: 'explorando', tetoUsd: 10, gastoUsd: 1.2, trabalhadoMs: 12 * MIN, limiteMs: 120 * MIN, provas: 0,
  tentativas: [] as string[], criadoEm: '2026-12-26T10:00:00Z',
};
const NOVO = { id: 'loja', nome: 'Loja', ativo: true, chaves: { github: '…ab12', anthropic: '…cd34' }, imagemBase: 'ausente', comConhecimento: false, receitaEmUso: null };
type Campos = Record<string, unknown>;
const projeto = (preparo: Campos | undefined, campos: Campos = {}) => ({ ...NOVO, ...(preparo && { preparo: { ...PREPARO, ...preparo } }), ...campos });
const montar = (preparo: Campos | undefined, campos: Campos = {}, cancelados = new Set<string>()) => montarPreparo(projeto(preparo, campos), LIMITES, cancelados);
const EM_USO = { imagemBase: 'pronta' };

describe('cada situação diz o que acontece, quanto custa e o que fazer', () => {
  it('na fila: a posição, o que pode gastar e "Cancelar"', () => {
    const naFila = { estado: 'na-fila', posicaoNaFila: 2, gastoUsd: 0, trabalhadoMs: 0, andamento: 'esperando uma vaga entre as salas ativas' };
    expect(montar(naFila)).toEqual({
      estado: 'na-fila', situacao: 'Na fila: 2º lugar', citados: [], acoes: ['cancelarPreparo'],
      textos: [
        'Um projeto é preparado por vez. Este começa sozinho quando chegar a vez, e pode gastar até US$ 10,00 e trabalhar até 2 h.',
        'Agora: esperando uma vaga entre as salas ativas.',
      ],
    });
    expect(montar({ ...naFila, posicaoNaFila: 1 }).situacao).toBe('Na fila: é o próximo');
    expect(montar({ estado: 'na-fila', posicaoNaFila: 1 }).textos.join(' ')).toContain('Tempo de trabalho: 12 min de 2 h · gasto: US$ 1,20 de US$ 10,00'); // voltou à fila com a resposta
  });

  it('na fila sem ter começado, vale o teto de agora do projeto ou da plataforma; a que voltou com a resposta continua com o dela', () => {
    const novo = { estado: 'na-fila', posicaoNaFila: 2, gastoUsd: 0, trabalhadoMs: 0, tetoUsd: 7 };
    expect(montar(novo, { tetoDoPreparoUsd: 3 }).textos[0]).toContain('até US$ 3,00');
    expect(montar(novo).textos[0]).toContain('até US$ 10,00');
    expect(montarPreparo(projeto(novo)).textos[0]).toContain('até US$ 7,00'); // a plataforma de antes não diz o dela
    expect(montar({ ...novo, gastoUsd: 1 }, { tetoDoPreparoUsd: 3 }).textos.join()).toContain('US$ 1,00 de US$ 7,00');
  });

  it('a plataforma de antes não diz quantas provas são', () => {
    expect(montarPreparo(projeto({ estado: 'provando', provas: 2 })).situacao).toBe('Preparando: conferindo se a aplicação funciona, 2ª prova');
  });

  it('o que terminou sem gasto registrado não diz que nada foi gasto, a não ser que nem tenha começado', () => {
    const fim = (preparo: Campos) => montar({ estado: 'interrompido', gastoUsd: 0, ...preparo }).textos[0];
    expect(fim({})).toBe('Levou 12 min. Nenhum gasto registrado até agora.');
    expect(fim({ trabalhadoMs: 0 })).toBe('Nada foi gasto.');
  });

  it.each([
    ['explorando', 'completo', {}, 'Preparando: o agente está montando a aplicação', /instalar e ligar a aplicação/],
    ['provando', 'completo', { provas: 2 }, 'Preparando: conferindo se a aplicação funciona, 2ª prova de 3', /mudança de teste/],
    ['estudando', 'completo', {}, 'Pronto para usar: o agente ainda está estudando o projeto', /Os clientes já podem abrir salas/],
    ['estudando', 'estudo', {}, 'Estudando o projeto', /não muda o que os clientes usam/],
  ])('%s (%s): o que está fazendo, tempo, gasto e "Cancelar"', (estado, tipo, campos, situacao, explicacao) => {
    const item = montar({ estado, tipo, andamento: 'lendo <b>x</b>.', ...campos }, EM_USO);
    expect([item.situacao, item.acoes]).toEqual([situacao, ['cancelarPreparo']]);
    expect(item.textos).toContain('Tempo de trabalho: 12 min de 2 h · gasto: US$ 1,20 de US$ 10,00');
    expect(item.textos).toContain('Agora: lendo <b>x</b>.');
    expect(item.textos.join('\n')).toMatch(explicacao);
    expect(item.textos.includes(ANTERIOR)).toBe(['explorando', 'provando'].includes(estado)); // depois da troca, a nova já vale
  });

  it('aguardando: a pergunta, o aviso, o prazo, "Responder" e "Cancelar"', () => {
    const venceEm = '2027-01-02T10:00:00Z';
    const item = montar({ estado: 'aguardando', pergunta: 'Qual das duas?', venceEm });
    expect(item).toMatchObject({ situacao: 'O agente precisa de uma resposta sua', acoes: ['responderPreparo', 'cancelarPreparo'], citados: [{ rotulo: 'O agente pergunta', texto: 'Qual das duas?' }] });
    expect(item.textos).toContain('Nunca informe senha ou chave de produção.');
    expect(item.textos).toContain(`Nada é gasto enquanto ele espera. Sem resposta até ${dataEHora(venceEm)}, o preparo termina sem ficar pronto.`);
  });

  it('pronto: "Preparar de novo" e, sem conhecimento do produto, "Estudar o projeto"', () => {
    const pronto = { estado: 'pronto', terminadoEm: '2026-12-26T11:00:00Z' };
    const item = montar(pronto, { ...EM_USO, comConhecimento: true });
    expect(item).toEqual({ estado: 'pronto', situacao: `Preparado em ${dataEHora(pronto.terminadoEm)}`, citados: [], textos: ['Levou 12 min e gastou US$ 1,20.'], acoes: ['prepararDeNovo'] });
    expect(montar(pronto, EM_USO).acoes).toEqual(['prepararDeNovo', 'estudarProjeto']);
    expect(montar({ ...pronto, tipo: 'estudo' }, { ...EM_USO, comConhecimento: true }).situacao).toBe(`Estudo terminado em ${dataEHora(pronto.terminadoEm)}`);
    const semTerminar = montar({ ...pronto, aviso: 'O estudo parou.' }, { ...EM_USO, comConhecimento: true });
    expect([semTerminar.citados, semTerminar.acoes]).toEqual([[{ rotulo: 'Aviso', texto: 'O estudo parou.' }], ['prepararDeNovo', 'estudarProjeto']]);
  });

  it.each([['nao-conseguiu', 'O preparo não deu certo'], ['interrompido', 'O preparo foi interrompido']])('%s: motivo, tentativas e "Tentar de novo"', (estado, situacao) => {
    const item = montar({ estado, motivo: 'Faltou o banco.', tentativas: ['npm start', 'docker'], terminadoEm: '2026-12-26T11:00:00Z' });
    expect(item).toMatchObject({
      situacao: `${situacao}, em ${dataEHora('2026-12-26T11:00:00Z')}`, acoes: ['tentarPreparo'],
      citados: [{ rotulo: 'Motivo', texto: 'Faltou o banco.' }, { rotulo: 'O que o agente tentou', texto: '1. npm start\n2. docker' }],
    });
    expect(item.textos).toEqual(['Levou 12 min e gastou US$ 1,20.']);
    expect(montar({ estado, tentativas: [] }).citados).toEqual([]);
  });

  it('o estudo que falhou pode ser tentado de novo, e o projeto, preparado de novo', () => {
    const item = montar({ tipo: 'estudo', estado: 'nao-conseguiu' }, EM_USO);
    expect([item.situacao, item.acoes, item.textos.at(-1)]).toEqual(['O estudo não deu certo', ['tentarPreparo', 'prepararDeNovo'], 'O estudo não muda o que os clientes usam.']);
  });

  it.each(['na-fila', 'explorando', 'provando', 'aguardando', 'nao-conseguiu', 'interrompido'])('com receita anterior, em %s, os clientes continuam com ela; sem, a frase não aparece', (estado) => {
    expect(montar({ estado }, EM_USO).textos).toContain(ANTERIOR);
    expect(montar({ estado }).textos).not.toContain(ANTERIOR);
    expect(montar({ estado }, { imagemBase: 'desconhecida' }).textos).not.toContain(ANTERIOR);
    expect(montar({ estado }, { ...EM_USO, ativo: false }).textos).not.toContain(ANTERIOR); // ninguém abre sala nele
  });

  it('nunca preparado: diz como começar; o que já funciona só ganha as ações', () => {
    expect(montar(undefined)).toMatchObject({ situacao: 'Ainda não foi preparado', textos: ['Toque em "Preparar o projeto" para o agente descobrir como montar a aplicação.'], acoes: ['prepararProjeto'] });
    expect(montar(undefined, { chaves: {} })).toMatchObject({ textos: ['Cadastre as chaves, em "Editar", para poder prepará-lo.'], acoes: [] });
    expect(montar(undefined, EM_USO)).toEqual({ estado: 'nenhum', situacao: '', textos: [], citados: [], acoes: ['prepararDeNovo', 'estudarProjeto'] });
    expect(montar(undefined, { ...EM_USO, ativo: false }).acoes).toEqual([]);
    expect(montar({ estado: 'interrompido' }, { ativo: false }).acoes).toEqual([]);
  });

  it('com a plataforma de antes, que não diz se há conhecimento, o estudo é oferecido só ao que não ficou pronto', () => {
    expect(montar(undefined, { ...EM_USO, comConhecimento: undefined }).acoes).toContain('estudarProjeto');
    expect(montar({ estado: 'pronto' }, { ...EM_USO, comConhecimento: undefined }).acoes).not.toContain('estudarProjeto');
  });

  it('depois de cancelar, espera a máquina sair, sem oferecer de novo; o que vem da VM não tira o "Cancelar"', () => {
    const cancelado = montar({}, {}, new Set(['p1']));
    expect([cancelado.situacao, cancelado.acoes]).toEqual(['Cancelando: o agente já parou', []]);
    expect(montar({ andamento: 'cancelando' }).acoes).toEqual(['cancelarPreparo']);
    expect(montar({ estado: 'interrompido' }, {}, new Set(['p1'])).acoes).toEqual(['tentarPreparo']);
  });

  it('o que o agente simulou aparece à parte, e não faz o estudo parecer incompleto', () => {
    const simulado = 'O e-mail é <b>simulado</b>.';
    const usado = { ...EM_USO, comConhecimento: true };
    const pronto = montar({ estado: 'pronto', simulado }, usado);
    expect([pronto.citados, pronto.acoes]).toEqual([[{ rotulo: 'O que o agente simulou', texto: simulado }], ['prepararDeNovo']]);
    expect(montar({ estado: 'pronto', simulado, aviso: 'O estudo parou.' }, usado).citados.map(({ rotulo }: { rotulo: string }) => rotulo)).toEqual(['O que o agente simulou', 'Aviso']);
    for (const preparo of [{ estado: 'estudando' }, { estado: 'estudando', tipo: 'estudo' }, { estado: 'nao-conseguiu', tipo: 'estudo' }]) {
      expect(montar({ ...preparo, simulado }, usado).citados).toContainEqual({ rotulo: 'O que o agente simulou', texto: simulado });
    }
    // Aqui o texto é da versão que os clientes usam, e não deste preparo.
    for (const estado of ['na-fila', 'explorando', 'provando', 'aguardando', 'nao-conseguiu', 'interrompido']) {
      expect(montar({ estado, simulado, pergunta: 'Qual?' }, usado).citados.at(-1)).toEqual({ rotulo: 'O que o agente simulou na versão em uso', texto: simulado });
    }
  });

  it('uma situação que a tela não conhece não a derruba', () => {
    expect(montar({ estado: 'constructor' })).toMatchObject({ situacao: 'Situação desconhecida', acoes: [] });
  });

  it('o tempo é dito em horas e minutos', () => {
    const tempo = (trabalhadoMs: number) => montar({ trabalhadoMs }).textos.find((texto: string) => texto.startsWith('Tempo'));
    expect(tempo(10_000)).toContain('menos de 1 min de 2 h');
    expect(tempo(65 * MIN)).toContain('1 h 5 min de 2 h');
  });
});

describe('antes de gastar', () => {
  const limites = limitesDoPreparo(undefined);

  it('o cadastro diz o limite, o tempo e que branch usar', () => {
    expect(limites).toEqual({ tetoUsd: 10, horas: 2 });
    expect(limitesDoPreparo({ preparo: { tetoUsd: 5, horas: 1 } })).toEqual({ tetoUsd: 5, horas: 1 });
    const aviso = avisoDoCadastro(10, limites);
    for (const trecho of ['Com as duas chaves', 'Sem as duas chaves, o projeto só é cadastrado', 'começa sozinho', 'US$ 10,00', '2 horas', 'chave da Anthropic', 'teste ou homologação, nunca a de produção']) expect(aviso).toContain(trecho);
    expect(avisoDoCadastro('dez', limites)).toContain('até o teto informado acima');
    expect(avisoDoCadastro(3, { tetoUsd: 10, horas: 1 })).toMatch(/US\$ 3,00.*1 hora\b/);
  });

  it('preparar, tentar de novo e estudar dizem o custo e o que acontece com os clientes', () => {
    const comTeto = { ...projeto(undefined, EM_USO), tetoDoPreparoUsd: 3 };
    const deNovo = perguntaDoPreparo(comTeto, 'completo', limites);
    expect([deNovo.titulo, deNovo.botao]).toEqual(['Preparar Loja de novo?', 'Preparar de novo']);
    expect(deNovo.texto).toMatch(/US\$ 3,00.*2 horas.*Os clientes continuam usando a versão de hoje, que só é trocada se a nova funcionar\./s);
    expect(perguntaDoPreparo(projeto(undefined), 'completo', limites)).toMatchObject({ titulo: 'Preparar Loja?', botao: 'Preparar', texto: expect.stringMatching(/US\$ 10,00.*só podem abrir sala quando ele ficar pronto/s) });
    expect(perguntaDoPreparo(projeto({ estado: 'nao-conseguiu' }), 'completo', limites)).toMatchObject({ titulo: 'Preparar Loja de novo?', texto: expect.stringMatching(/monta a aplicação de novo.*aproveitando o que já tiver anotado.*Os US\$ 1,20 já gastos não voltam/s) });
    expect(perguntaDoPreparo(comTeto, 'estudo', limites)).toMatchObject({ titulo: 'Estudar Loja?', botao: 'Estudar', texto: expect.stringMatching(/US\$ 3,00.*Nada muda no que os clientes usam/s) });
  });

  it('cancelar diz o que se perde e o que já foi gasto', () => {
    const texto = (preparo: Campos, campos: Campos = {}) => perguntaDoCancelamento(projeto(preparo, campos)).texto;
    expect(texto({ estado: 'na-fila', gastoUsd: 0, trabalhadoMs: 0 })).toBe('Ele sai da fila. Nada foi gasto.');
    expect(texto({ estado: 'explorando' })).toMatch(/se perde.*já anotou fica.*US\$ 1,20 até agora.*não volta; o valor final aparece na lista\./s);
    for (const semGasto of [{ estado: 'explorando', gastoUsd: 0 }, { estado: 'explorando', gastoUsd: 0, trabalhadoMs: 0 }]) {
      expect(texto(semGasto)).toContain('O que já foi gasto não volta; o valor final aparece na lista.'); // a chamada em curso só conta quando acaba
      expect(texto(semGasto)).not.toContain('Nada foi gasto');
    }
    expect(texto({ estado: 'aguardando' }, EM_USO)).toContain(ANTERIOR);
    expect(texto({ estado: 'estudando' })).toMatch(/já está pronto e continua assim.*já anotou fica/s);
    expect(perguntaDoCancelamento(projeto({ tipo: 'estudo', estado: 'estudando' })).titulo).toBe('Cancelar o estudo de Loja?');
  });
});

it('desativar diz o que acontece com o preparo', () => {
  expect(avisoDeDesativar(projeto({ estado: 'na-fila', gastoUsd: 0, trabalhadoMs: 0 }))).toBe('O preparo sai da fila. Nada foi gasto.');
  expect(avisoDeDesativar(projeto({ tipo: 'estudo' }))).toMatch(/^O estudo em andamento é cancelado\. .*US\$ 1,20 até agora.*não volta/);
  expect(avisoDeDesativar(projeto({ estado: 'pronto' }))).toBe('');
});

it('mudar de repositório: o que fazer depois, com o nome do botão que estará na lista', () => {
  expect(dicaDoRepositorio(projeto(undefined))).toBe('');
  expect(dicaDoRepositorio(projeto({ estado: 'nao-conseguiu' }))).toBe('');
  expect(dicaDoRepositorio(projeto(undefined, EM_USO))).toMatch(/"Preparar de novo".*o que as salas usam hoje/);
  expect(dicaDoRepositorio(projeto({ estado: 'nao-conseguiu' }, EM_USO))).toContain('"Tentar de novo"');
  expect(dicaDoRepositorio(projeto({}, EM_USO))).toMatch(/preparo em andamento usa o código do anterior/);
  for (const estado of ['aguardando', 'na-fila']) { // a que voltou para a fila com a resposta também para
    expect(dicaDoRepositorio(projeto({ estado }, EM_USO))).toBe('Se mudar o repositório ou a branch, o preparo que está esperando não continua: cancele-o e comece outro, na lista.');
  }
  expect(dicaDoRepositorio(projeto({ estado: 'na-fila', gastoUsd: 0, trabalhadoMs: 0 }))).toBe('');
});

it('o leitor de tela só ouve a mudança de situação', () => {
  const antes = [projeto({ estado: 'explorando' }), projeto(undefined, { id: 'b', nome: 'B' })];
  expect(novidadesDoPreparo(antes, [projeto({ gastoUsd: 9, andamento: 'x' }), antes[1]])).toBe('');
  expect(novidadesDoPreparo(antes, [projeto({ estado: 'aguardando' }), projeto({ estado: 'na-fila', posicaoNaFila: 1 }, { id: 'b', nome: 'B' })]))
    .toBe('Loja: O agente precisa de uma resposta sua. B: Na fila: é o próximo.');
  expect(novidadesDoPreparo(undefined, antes)).toBe('');
});

it('só o que ainda pode mudar sozinho faz a tela se atualizar mais depressa', () => {
  const quais = ['na-fila', 'explorando', 'provando', 'estudando', 'aguardando', 'pronto', 'nao-conseguiu', 'interrompido'].filter((estado) => preparando(projeto({ estado })));
  expect([quais, preparando(projeto(undefined))]).toEqual([['na-fila', 'explorando', 'provando', 'estudando', 'aguardando'], false]);
});
