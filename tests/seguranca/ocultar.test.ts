import { describe, expect, it } from 'vitest';
import { criarFiltro } from '../../agente/src/segredos.ts';
import { senhasProcuradas } from '../../agente/src/segredos.ts';
import { CHAVES_INVENTADAS, TEXTOS_TECNICOS } from '../apoio/chaves-inventadas.js';
import { ocultarSegredos } from '../../src/seguranca/ocultar.js';

// O filtro da sala e o da plataforma precisam achar os mesmos.
describe.each([
  ['da plataforma', (texto: string, valor: string) => ocultarSegredos(texto, [valor])],
  ['da sala', (texto: string, valor: string) => criarFiltro([valor])(texto).replaceAll('[removido]', '***')],
])('o filtro %s', (_qual, limpar) => {
  it.each(['  senha com pontas\t', 'se"nha\\ in/ventada', 'ação & ção=1'])('acha %j sem as pontas, num endereço e num JSON', (valor) => {
    const [limpo, noJson] = [valor.trim(), JSON.stringify(valor)];
    expect(limpar(`a ${limpo}; ${encodeURIComponent(limpo)}; ${noJson}; b`, valor)).toMatch(/^a \*\*\*; \*\*\*; "\s*\*\*\*(\\t)?"; b$/);
    expect(limpar(`a ${valor} b`, valor)).not.toContain(limpo);
  });
});

describe('criarFiltro, no fim de um texto que ainda está chegando', () => {
  it.each(['senha-inventada-123', 'curta-1234', '  "aspas" no valor  '])('nunca mostra mais da metade de %j, em nenhuma forma', (valor) => {
    const limpar = criarFiltro([valor], { chegando: true });
    for (const forma of [valor.trim(), encodeURIComponent(valor.trim()), JSON.stringify(valor.trim()).slice(1, -1)]) {
      for (let tamanho = Math.ceil(forma.length / 2); tamanho <= forma.length; tamanho++) {
        expect(limpar(`é ${forma.slice(0, tamanho)}`), String(tamanho)).toBe('é [removido]');
      }
    }
  });

  it('num texto já terminado, só o valor inteiro sai', () => {
    const [terminado, chegando] = [criarFiltro(['teste12345']), criarFiltro(['teste12345'], { chegando: true })];
    expect(terminado('Vou fazer um teste')).toBe('Vou fazer um teste');
    expect(chegando('Vou fazer um teste')).toBe('Vou fazer um [removido]');
    expect(terminado('É teste12345')).toBe('É [removido]');
  });
});

describe('ocultarSegredos', () => {
  it('tira os valores dados, também como aparecem num endereço e num JSON, e o resto do texto fica', () => {
    const valor = 'se"nha/ inventada$1';
    const texto = `antes ${valor}; https://x.invalid/?k=${encodeURIComponent(valor)}; ${JSON.stringify({ valor })}; depois`;
    expect(ocultarSegredos(texto, [valor])).toBe('antes ***; https://x.invalid/?k=***; {"valor":"***"}; depois');
  });

  it('o que contém outro sai inteiro', () => {
    expect(ocultarSegredos('a senha-inventada-longa b senha-inventada', ['senha-inventada', 'senha-inventada-longa'])).toBe('a *** b ***');
  });

  it.each(CHAVES_INVENTADAS)('tira a chave inteira: %s', (_qual, chave) => expect(ocultarSegredos(`x ${chave} y`)).toBe('x *** y'));
  it('a da Anthropic, depois de uma quebra de linha escrita, como num JSON', () => {
    for (const chave of [CHAVES_INVENTADAS[0]![1], 'sk-ant-x1']) expect(ocultarSegredos(`{"erro":"a\\n${chave}\\nb"}`)).toBe('{"erro":"a\\n***\\nb"}');
  });
  it('a da Anthropic, colada em outra palavra', () => expect(ocultarSegredos(`x${CHAVES_INVENTADAS[0]![1]} y`)).toBe('x*** y'));

  it('um texto feito para demorar, do maior tamanho que vem da VM de prova, não prende a plataforma', () => {
    const inicio = performance.now();
    for (const pedaco of ['eyJaaaaaa-', 'xoxb-', 'sk-ant', 'sk-proj-', 'xapp-1-']) ocultarSegredos(pedaco.repeat(16_000 / pedaco.length));
    expect(performance.now() - inicio).toBeLessThan(2000);
  });
  it.each(TEXTOS_TECNICOS)('deixa o texto técnico comum: %s', (_de, texto) => expect(ocultarSegredos(texto)).toBe(texto));

  it('sem valores, continua tirando o que tem forma de credencial', () => {
    expect(ocultarSegredos('https://ana:segredo@x.invalid ghp_abc123 Bearer abc sk-ant-x1')).toBe('https://***@x.invalid *** Bearer *** ***');
    const [inicio, fim] = ['BEGIN', 'END'].map((parte) => `-----${parte} RSA PRIVATE KEY-----`);
    expect(ocultarSegredos(`a AKIA${'X1'.repeat(8)} b\n${inicio}\nabc\n${fim}\nc ${inicio}\ncortada`)).toBe('a *** b\n***\nc ***');
  });
});

describe('as senhas da demonstração', () => {
  it('são achadas inteiras, não como pedaço de outra palavra', () => {
    const ocultar = (texto: string) => ocultarSegredos(texto, [], ['demo123', 'Senha@1!', '654321']);
    expect(ocultar(`a 'demo123' b=demo123; c:demo123\ndemo123 "\\ndemo123"`)).toBe(`a '***' b=***; c:***\n*** "\\n***"`);
    expect(ocultar('x Senha@1! y; Senha%401! z')).toBe('x ***! y; ***! z'.replaceAll('***!', '***'));
    expect(ocultar('demo1234 meudemo123 demo123_x 6543210')).toBe('demo1234 meudemo123 demo123_x 6543210');
  });

  it.each(['admin', 'senha', 'postgres', 'a1', 'demo1', 'password', 'development'])('"%s", curta ou comum, não é procurada', (senha) => {
    expect(senhasProcuradas([senha])).toEqual([]);
    expect(ocultarSegredos(`o ${senha} falhou`, [], [senha])).toBe(`o ${senha} falhou`);
  });
});
