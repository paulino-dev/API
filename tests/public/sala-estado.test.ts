import { describe, expect, it } from 'vitest';
import { avisoDaConsulta, enderecoDaSala, etapaAparece, idDaSala, nomeDaTela } from '../../public/sala-estado.js';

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

  it('sala que não está disponível, com ou sem falha na consulta: semSala', () => {
    expect(nomeDaTela(null, '')).toBe('semSala');
    expect(nomeDaTela(null, 'Erro interno.')).toBe('semSala');
  });

  it('com sala, uma falha na consulta mantém o último estado conhecido', () => {
    expect(nomeDaTela({ estado: 'pronta' }, 'Erro interno.')).toBe('pronta');
  });

  it('se a sessão passou a outra sala: outraSala, seja qual for o estado desta', () => {
    expect(nomeDaTela({ estado: 'pronta' }, '', true)).toBe('outraSala');
    expect(nomeDaTela({ estado: 'criando' }, 'Erro interno.', true)).toBe('outraSala');
  });
});

describe('o endereço da sala', () => {
  it('leva o id, e o devolve', () => {
    expect(enderecoDaSala('0a1b2c3d')).toBe('/_plataforma/sala.html?sala=0a1b2c3d');
    expect(idDaSala('?sala=0a1b2c3d&x=1')).toBe('0a1b2c3d');
  });

  it.each(['', '?sala=', '?sala=0A1B2C3D', '?sala=0a1b2c3', '?sala=0a1b2c3d4', '?sala=../../x', '?sala=0a1b2c3d%0A', '?outra=0a1b2c3d'])('"%s" não é de sala nenhuma', (consulta) => {
    expect(idDaSala(consulta)).toBeUndefined();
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
