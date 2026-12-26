import { describe, expect, it } from 'vitest';
import { carregarConfiguracao } from '../src/config.js';

const ambienteMinimo = { API_BANCO: 'postgres://banco' };

describe('carregarConfiguracao', () => {
  it('lê as variáveis, sem levar as chaves, que ficam no banco', () => {
    const c = carregarConfiguracao({
      ...ambienteMinimo, API_PORTA: '9090', API_DADOS: '/var/api', API_USUARIO: 'dono@exemplo.com', API_SENHA: 'segredo',
      API_SALAS_ATIVAS: '2', API_SALAS_TOTAL: '5', API_PAUSA_APOS_MIN: '10', API_ENCERRAR_APOS_DIAS: '2', API_PREPARO_TETO_USD: '5', API_PREPARO_HORAS: '1', GITHUB_TOKEN: 't', ANTHROPIC_API_KEY: 'chave',
    });
    expect(c).toEqual({
      porta: 9090,
      primeiroAdministrador: { email: 'dono@exemplo.com', senha: 'segredo' },
      pastaDeDados: '/var/api',
      banco: 'postgres://banco',
      limites: { ativas: 2, total: 5 },
      prazos: { pausaAposMin: 10, encerrarAposDias: 2 },
      preparo: { tetoUsd: 5, horas: 1 },
    });
  });

  it('usa a porta 8080, a pasta ./dados, 3 salas ativas de 8, 30 minutos e 7 dias quando não informadas', () => {
    const c = carregarConfiguracao(ambienteMinimo);
    expect(c.limites).toEqual({ ativas: 3, total: 8 });
    expect(c.prazos).toEqual({ pausaAposMin: 30, encerrarAposDias: 7 });
    expect(c.preparo).toEqual({ tetoUsd: 10, horas: 2 });
    expect(c.porta).toBe(8080);
    expect(c.pastaDeDados).toBe('./dados');
  });

  it('API_USUARIO e API_SENHA podem faltar: só o banco diz se ainda são necessárias', () => {
    expect(carregarConfiguracao(ambienteMinimo).primeiroAdministrador).toEqual({});
  });

  it.each([['API_PREPARO_TETO_USD', '1001'], ['API_PREPARO_TETO_USD', '0'], ['API_PREPARO_HORAS', '25'], ['API_PREPARO_HORAS', '1.5']])('recusa %s=%s', (nome, valor) => {
    expect(() => carregarConfiguracao({ ...ambienteMinimo, [nome]: valor })).toThrow(nome);
  });

  it.each([undefined, ''])('recusa a falta de API_BANCO, com %j, citando a variável na mensagem', (valor) => {
    expect(() => carregarConfiguracao({ API_BANCO: valor })).toThrow('API_BANCO');
  });

  it.each(['abc', '80.5', '0', '65536', '-1', ' '])('recusa a porta inválida "%s", citando API_PORTA', (porta) => {
    expect(() => carregarConfiguracao({ ...ambienteMinimo, API_PORTA: porta })).toThrow('API_PORTA');
  });

  it.each(['API_SALAS_ATIVAS', 'API_SALAS_TOTAL', 'API_PAUSA_APOS_MIN', 'API_ENCERRAR_APOS_DIAS'])('recusa %s que não seja um inteiro a partir de 1, citando-a', (nome) => {
    for (const valor of ['0', '-1', '2.5', 'três', ' ', '9'.repeat(20)]) {
      expect(() => carregarConfiguracao({ ...ambienteMinimo, [nome]: valor }), valor).toThrow(nome);
    }
  });
});
