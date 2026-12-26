import { describe, expect, it } from 'vitest';
import { montarInicio, novidades, ultimoUso } from '../../public/inicio-estado.js';

const PROJETOS = [{ id: 'a', nome: 'Loja' }, { id: 'b', nome: 'Clínica' }];
const sala = (campos: Record<string, unknown> = {}) => ({
  id: '0a1b2c3d', projetoId: 'a', projetoNome: 'Loja', estado: 'pronta', usadaEm: '2026-12-25T12:00:00.000Z', minha: true, ...campos,
});
const montar = (campos: Record<string, unknown> = {}) => montarInicio({ salas: [sala()], projetos: PROJETOS, semVaga: false, ...campos });

describe('as salas', () => {
  it.each([
    ['criando', 'Abrindo a sala…', ['entrar']],
    ['pronta', 'Pronta para usar.', ['entrar']],
    ['pausada', 'Pausada por falta de uso.', ['continuar']],
    ['desligada', 'Não pode mais ser retomada. Encerre-a para abrir outra.', ['encerrar']],
    ['falhou', 'Não foi possível abrir a sala. Tente de novo ou fale com a equipe.', ['tentar', 'encerrar']],
  ])('%s', (estado, situacao, acoes) => {
    expect(montar({ salas: [sala({ estado })] }).salas).toMatchObject([
      { id: '0a1b2c3d', projetoId: 'a', projeto: 'Loja', estado, situacao, acoes, usadaEm: '2026-12-25T12:00:00.000Z' },
    ]);
  });

  it('só as da pessoa, na ordem em que vieram', () => {
    const salas = [sala({ id: '3' }), sala({ id: '1', minha: false }), sala({ id: '2' })];
    expect(montar({ salas }).salas.map(({ id }: { id: string }) => id)).toEqual(['3', '2']);
  });

  it('o gasto, a versão e o motivo da falha só existem para quem os recebe', () => {
    const [doCliente] = montar({ salas: [sala({ estado: 'falhou' })] }).salas;
    expect([doCliente.paraEquipe, doCliente.motivo]).toEqual(['', '']);
    const daEquipe = { estado: 'falhou', branch: 'main', commit: 'abcdef0123', gastoUsd: 1.256, tetoUsd: 10, motivoDaFalha: 'porta em uso' };
    const [doAdministrador] = montar({ salas: [sala(daEquipe)] }).salas;
    expect(doAdministrador).toMatchObject({ paraEquipe: 'US$ 1,26 de US$ 10,00 · branch main · abcdef0', motivo: 'porta em uso' });
    expect(montar({ salas: [sala({ ...daEquipe, commit: '' })] }).salas[0].paraEquipe).toBe('US$ 1,26 de US$ 10,00 · branch main');
  });
});

describe('projeto nunca preparado', () => {
  const NOVO = { id: 'c', nome: 'Novo', semPreparo: true };

  it('não aparece para abrir sala', () => {
    expect(montar({ projetos: [...PROJETOS, NOVO] }).projetos).toEqual(PROJETOS);
  });

  it('se for o único, a página explica; as salas e a vaga não mudam isso', () => {
    const inicio = montar({ salas: [], projetos: [NOVO], semVaga: true });
    expect(inicio).toMatchObject({ projetos: [], vagas: '', mensagem: 'Nenhum dos seus projetos está pronto para abrir sala ainda. Assim que um ficar, ele aparece aqui. Se demorar, fale com a equipe.' });
    expect(montar({ projetos: [NOVO] }).mensagem).toBe('');
  });
});

describe('salas do mesmo projeto', () => {
  const as = (minuto: number, segundo = 0) => new Date(2026, 11, 25, 9, minuto, segundo).toISOString();
  const aberturas = (...salas: ReturnType<typeof sala>[]) => montar({ salas }).salas.map(({ abertura }: { abertura: string }) => abertura);

  it('só elas levam a data de abertura', () => {
    expect(aberturas(sala({ criadaEm: as(5) }))).toEqual(['']);
    expect(aberturas(sala({ criadaEm: as(5) }), sala({ criadaEm: as(7) }), sala({ projetoId: 'b', criadaEm: as(5) })))
      .toEqual(['aberta em 25/12/2026 às 09:05', 'aberta em 25/12/2026 às 09:07', '']);
    expect(aberturas(sala({ criadaEm: as(5) }), sala({ criadaEm: as(5), minha: false }))).toEqual(['']);
  });

  it('no mesmo minuto, também os segundos; sem a data gravada, diz isso', () => {
    expect(aberturas(sala({ criadaEm: as(5, 1) }), sala({ criadaEm: as(5, 9) })))
      .toEqual(['aberta em 25/12/2026 às 09:05:01', 'aberta em 25/12/2026 às 09:05:09']);
    expect(aberturas(sala({ criadaEm: '' }), sala({ criadaEm: as(5) }))).toEqual(['sem data de abertura', 'aberta em 25/12/2026 às 09:05']);
  });

  it('a novidade diz de qual delas é', () => {
    const [antes, depois] = ['criando', 'pronta'].map((estado) => montar({ salas: [sala({ id: '1', estado, criadaEm: as(5) }), sala({ id: '2', criadaEm: as(7) })] }).salas);
    expect(novidades(antes, depois)).toBe('Loja, aberta em 25/12/2026 às 09:05: Pronta para usar.');
  });
});

describe('abrir', () => {
  it('nenhuma sala: diz isso e oferece abrir', () => {
    expect(montar({ salas: [] })).toMatchObject({ mensagem: 'Você não tem nenhuma sala aberta.', projetos: PROJETOS, vagas: '' });
  });

  it('nenhum projeto: diz com quem falar, e não oferece abrir', () => {
    expect(montar({ salas: [], projetos: [] })).toMatchObject({
      mensagem: 'Você ainda não tem acesso a nenhum projeto. Fale com a equipe.', projetos: [], vagas: '',
    });
  });

  it('quem perdeu o projeto continua com a sala, sem poder abrir outra', () => {
    expect(montar({ projetos: [] })).toMatchObject({ salas: [{ id: '0a1b2c3d' }], projetos: [], mensagem: '' });
  });

  it('vagas esgotadas: explica, e continua listando as salas', () => {
    expect(montar({ semVaga: true })).toMatchObject({
      salas: [{ id: '0a1b2c3d' }], projetos: PROJETOS,
      vagas: 'Todas as vagas estão ocupadas agora. Assim que uma ficar livre, você poderá abrir uma sala aqui.',
    });
    expect(montar({ projetos: [], semVaga: true }).vagas).toBe(''); // não há o que abrir
  });
});

it.each([
  [-5000, 'agora há pouco'], [59_000, 'agora há pouco'], [60_000, 'há 1 minuto'], [59 * 60_000, 'há 59 minutos'],
  [3_600_000, 'há 1 hora'], [23.9 * 3_600_000, 'há 23 horas'], [24 * 3_600_000, 'há 1 dia'], [6.5 * 86_400_000, 'há 6 dias'],
])('último uso, %i ms depois: %s', (ms, texto) => {
  expect(ultimoUso('2026-12-25T12:00:00.000Z', Date.parse('2026-12-25T12:00:00.000Z') + ms)).toBe(texto);
});

it('sem a data, não diz nada', () => expect(ultimoUso('', 0)).toBe(''));

it('novidades: só o que mudou desde a última vez, para o leitor de tela', () => {
  const estados = (...lista: string[]) => montar({ salas: lista.map((estado, i) => sala({ id: `${i}`, estado, projetoId: `p${i}`, projetoNome: `P${i}` })) }).salas;
  expect(novidades(undefined, estados('pronta'))).toBe('');
  expect(novidades(estados('pronta'), estados('pronta'))).toBe('');
  expect(novidades(estados('criando', 'pronta'), estados('pronta', 'pausada'))).toBe('P0: Pronta para usar. P1: Pausada por falta de uso.');
  expect(novidades(estados('pronta'), estados('pronta', 'criando'))).toBe('');
});
