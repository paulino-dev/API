import { describe, expect, it } from 'vitest';
import { avisoDaConsulta, etapaAparece, nomeDaTela } from '../../public/sala-estado.js';

const SEM_CONEXAO = 'Sem conexão com a plataforma. Tentando de novo…';

describe('avisoDaConsulta', () => {
  it('erro respondido pelo servidor: a mensagem dele', () => {
    const erro = Object.assign(new Error('Erro interno da plataforma.'), { status: 500 });
    expect(avisoDaConsulta(erro)).toBe('Erro interno da plataforma.');
  });

  it('falha de rede: sem conexão', () => {
    expect(avisoDaConsulta(new TypeError('Failed to fetch'))).toBe(SEM_CONEXAO);
  });

  it('prazo esgotado: sem conexão', () => {
    expect(avisoDaConsulta(new DOMException('signal timed out', 'TimeoutError'))).toBe(SEM_CONEXAO);
  });
});

describe('nomeDaTela', () => {
  it('antes da primeira resposta: consultando', () => {
    expect(nomeDaTela(undefined, '')).toBe('consultando');
  });

  it('se a primeira consulta falhar: indisponível', () => {
    expect(nomeDaTela(undefined, 'Erro interno.')).toBe('indisponivel');
  });

  it('sem sala, com ou sem falha na consulta: semSala', () => {
    expect(nomeDaTela(null, '')).toBe('semSala');
    expect(nomeDaTela(null, 'Erro interno.')).toBe('semSala');
  });

  it('com sala, uma falha na consulta mantém o último estado conhecido', () => {
    expect(nomeDaTela({ estado: 'pronta' }, 'Erro interno.')).toBe('pronta');
  });
});

describe('etapaAparece', () => {
  it('a de dados só aparece na sala que passa por ela', () => {
    expect(etapaAparece({ temposMs: {} }, 'vm')).toBe(true);
    expect(etapaAparece({ temposMs: {} }, 'dados')).toBe(false);
    expect(etapaAparece({ temposMs: {}, comDadosFicticios: true }, 'dados')).toBe(true);
    expect(etapaAparece({ temposMs: {}, etapa: 'dados' }, 'dados')).toBe(true);
    expect(etapaAparece({ temposMs: { dados: 1 } }, 'dados')).toBe(true);
  });

  it('a do agente só aparece com um agente configurado', () => {
    expect(etapaAparece({ temposMs: {}, comDadosFicticios: true }, 'agente')).toBe(false);
    expect(etapaAparece({ temposMs: {}, comAgente: true }, 'agente')).toBe(true);
    expect(etapaAparece({ temposMs: {}, etapa: 'agente' }, 'agente')).toBe(true);
    expect(etapaAparece({ temposMs: { agente: 1 } }, 'agente')).toBe(true);
  });
});
