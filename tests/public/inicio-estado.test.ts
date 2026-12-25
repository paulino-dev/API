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
  const estados = (...lista: string[]) => montar({ salas: lista.map((estado, i) => sala({ id: `${i}`, estado, projetoNome: `P${i}` })) }).salas;
  expect(novidades(undefined, estados('pronta'))).toBe('');
  expect(novidades(estados('pronta'), estados('pronta'))).toBe('');
  expect(novidades(estados('criando', 'pronta'), estados('pronta', 'pausada'))).toBe('P0: Pronta para usar. P1: Pausada por falta de uso.');
  expect(novidades(estados('pronta'), estados('pronta', 'criando'))).toBe('');
});
