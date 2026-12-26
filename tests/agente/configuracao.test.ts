import { describe, expect, it } from 'vitest';
import { lerConfiguracao } from '../../agente/src/configuracao.ts';

const RECEITA = {
  compilar: 'dotnet build', reiniciarQuando: '/Migrations/', desfazerBanco: 'voltar', instrucoes: 'Siga.',
  sinais: { percebida: 'mudou', aplicada: 'aplicou', caiu: 'caiu' },
  porta: 5133, prontidao: { caminho: '/conta/entrar', status: 200, limiteSegundos: 600 },
};
const completo = () => ({
  API_AGENTE_TOKEN: 'token-segredo', API_AGENTE_MODELO: 'modelo-x', API_AGENTE_RECEITA: JSON.stringify(RECEITA),
  PATH: '/bin', HOME: '/home/sala', LANG: 'C.UTF-8', DOTNET_NOLOGO: '1', OUTRA: 'x',
}) as NodeJS.ProcessEnv;

describe('configuração do serviço', () => {
  it('lê tudo e tira o token do ambiente do processo', () => {
    const ambiente = completo();
    expect(lerConfiguracao(ambiente)).toEqual({
      token: 'token-segredo', modo: 'conversa', modelo: 'modelo-x', pastaDeDados: '/srv/agente-dados',
      receita: RECEITA,
      ambienteDoAgente: { PATH: '/bin', HOME: '/home/sala', LANG: 'C.UTF-8', DOTNET_NOLOGO: '1' },
      segredos: {},
    });
    expect(JSON.stringify(ambiente)).not.toContain('segredo');
    expect(ambiente.PATH).toBe('/bin');
  });

  it('aceita a receita sem compilação, banco nem sinais, e com processos de apoio', () => {
    const { compilar: _c, reiniciarQuando: _r, desfazerBanco: _d, sinais: _s, ...minima } = RECEITA;
    const ler = (receita: object) => {
      const lida = lerConfiguracao({ ...completo(), API_AGENTE_RECEITA: JSON.stringify(receita) });
      return lida.modo === 'preparo' ? undefined : lida.receita;
    };
    const { prontidao } = RECEITA;
    expect(ler(minima)).toEqual({ instrucoes: 'Siga.', porta: 5133, prontidao });
    const apoio = [{ nome: 'api', porta: 3001, caminhos: ['/api'] }, { nome: 'fila', porta: 3002 }];
    expect(ler({ ...RECEITA, apoio })).toEqual({ ...RECEITA, apoio });
    // Uma plataforma de antes não manda o limite.
    expect(ler({ ...minima, prontidao: { caminho: '/', status: 200 } })?.prontidao).toEqual({ caminho: '/', status: 200 });
    // O nome entra num comando.
    for (const ruim of [[{ nome: 'a; b', porta: 1 }], [{ nome: 'a' }], 'x']) expect(() => ler({ ...RECEITA, apoio: ruim })).toThrow('API_AGENTE_RECEITA');
  });

  it('separa os segredos de teste, por nome, e os tira do ambiente do processo', () => {
    const ambiente = { ...completo(), API_AGENTE_SEGREDO_SENHA_DO_PACOTE: 'valor-inventado', API_AGENTE_SEGREDO__X: ' a=b ' };
    const lida = lerConfiguracao(ambiente);
    expect(lida.segredos).toEqual({ SENHA_DO_PACOTE: 'valor-inventado', _X: ' a=b ' });
    expect(JSON.stringify([ambiente, lida.ambienteDoAgente])).not.toMatch(/inventado|SEGREDO/);
  });

  it('no modo de preparo não há receita: diz só o que o projeto já tem', () => {
    const { API_AGENTE_RECEITA: _r, ...semReceita } = completo();
    const ler = (preparo?: string) => lerConfiguracao({ ...semReceita, API_AGENTE_MODO: 'preparo', ...(preparo !== undefined && { API_AGENTE_PREPARO: preparo }) } as NodeJS.ProcessEnv);
    const lida = ler('{"dadosFicticios":true,"demonstracao":false}');
    expect(lida).toMatchObject({ modo: 'preparo', preparo: { dadosFicticios: true, demonstracao: false } });
    expect(lida).not.toHaveProperty('receita');
    for (const ruim of [undefined, '', 'valor-ruim', 'null', '{}', '{"dadosFicticios":"sim","demonstracao":false}']) {
      expect(() => ler(ruim)).toThrow(/API_AGENTE_PREPARO/);
      expect(() => ler(ruim)).not.toThrow(/valor-ruim/);
    }
  });

  it('numa sala, o que é do preparo é ignorado', () => {
    const lida = lerConfiguracao({ ...completo(), API_AGENTE_PREPARO: '{"dadosFicticios":true,"demonstracao":true}' });
    expect(lida.modo).toBe('conversa');
    expect(lida).not.toHaveProperty('preparo');
  });

  it('aceita outra pasta de dados', () => {
    expect(lerConfiguracao({ ...completo(), API_AGENTE_DADOS: '/tmp/d' }).pastaDeDados).toBe('/tmp/d');
  });

  it.each([
    ['API_AGENTE_TOKEN', ''], ['API_AGENTE_MODELO', undefined],
    ['API_AGENTE_RECEITA', 'valor-ruim'], ['API_AGENTE_RECEITA', JSON.stringify({ ...RECEITA, porta: 'valor-ruim' })],
    ['API_AGENTE_RECEITA', JSON.stringify({ ...RECEITA, reiniciarQuando: '(valor-ruim' })],
    ['API_AGENTE_RECEITA', JSON.stringify({ ...RECEITA, prontidao: null })],
    ['API_AGENTE_RECEITA', JSON.stringify({ ...RECEITA, sinais: null })],
    ['API_AGENTE_RECEITA', JSON.stringify({ ...RECEITA, reiniciarQuando: undefined })],
    ['API_AGENTE_RECEITA', JSON.stringify({ ...RECEITA, sinais: { ...RECEITA.sinais, caiu: '(valor-ruim' } })],
    ['API_AGENTE_RECEITA', JSON.stringify({ ...RECEITA, sinais: { ...RECEITA.sinais, aplicada: '' } })],
  ])('%s = %j falha citando só o nome', (nome, valor) => {
    const ler = () => lerConfiguracao({ ...completo(), [nome]: valor });
    expect(ler).toThrow(nome);
    expect(ler).not.toThrow(/valor-ruim|segredo/);
  });
});
