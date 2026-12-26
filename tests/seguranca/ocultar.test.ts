import { describe, expect, it } from 'vitest';
import { criarFiltro } from '../../agente/src/segredos.ts';
import { senhasProcuradas } from '../../agente/src/segredos.ts';
import { CHAVES_INVENTADAS, FEITOS_PARA_DEMORAR, TEXTOS_TECNICOS } from '../apoio/chaves-inventadas.js';
import { GUARDADO, ocultarSegredos } from '../../src/seguranca/ocultar.js';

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

describe('num texto enorme', () => {
  const [inicioDaChave, fimDaChave] = ['BEGIN', 'END'].map((parte) => `-----${parte} RSA PRIVATE KEY-----`);
  const CORPO = Array.from({ length: 6 }, (_, i) => `MIIlinha${i}inventada`).join('\n');
  const DE_TESTE = 'cavalo certo\nbateria grampo';
  const SENHA = 'Senha inventada 77';
  const ocultar = (texto: string) => ocultarSegredos(texto, [DE_TESTE], [SENHA]);

  it.each(FEITOS_PARA_DEMORAR)('o de 1 MB feito para demorar com %s não prende a plataforma', (pedaco) => {
    const texto = pedaco.repeat(2 ** 20 / pedaco.length);
    const inicio = performance.now();
    ocultar(`Falha no comando\n${texto}`);
    ocultar(texto);
    expect(performance.now() - inicio).toBeLessThan(3000);
  });

  const PARES = `${inicioDaChave}\n${fimDaChave}\n`;
  const BEARER = 'Bearer '.repeat(2400);
  const encadear = (quantos: number) => Array.from({ length: quantos }, (_, i) => `${i} `.padEnd(4096, `v${i} `) + `${i + 1} `);
  it.each<[string, () => string, string[]]>([
    ['marcas de chave privada', () => PARES.repeat(2 ** 20 / PARES.length) + BEARER, []],
    ['muito texto comum', () => 'uma linha\n'.repeat(6_000_000) + BEARER, []],
    ['marcas até o fim', () => PARES.repeat(2 ** 20 / PARES.length), []],
    ['uma palavra sem fim', () => 'a'.repeat(2 ** 20), []],
    ['uma primeira linha só de credenciais', () => BEARER + 'ok\n'.repeat(2 ** 18), []],
    ['muitos segredos do maior tamanho', () => 'ok '.repeat(2 ** 18) + BEARER, Array.from({ length: 70 }, (_, i) => `${i}ã&"`.repeat(700))],
    ['segredos que se encadeiam', () => encadear(8).join('').repeat(4) + BEARER, encadear(70)],
    ['um segredo que se repete nele mesmo', () => 'ab '.repeat(2 ** 18), Array.from({ length: 70 }, (_, i) => 'ab '.repeat(1300 + i))],
  ])('o corte não prende a plataforma: %s', (_qual, texto, segredos) => {
    const feito = `Falha\n${texto()}`;
    const inicio = performance.now();
    ocultarSegredos(feito, segredos);
    ocultarSegredos(feito.slice(6), segredos);
    expect(performance.now() - inicio).toBeLessThan(3000);
  }, 200_000);

  it('ficam a primeira linha e o fim; o que cabe fica inteiro', () => {
    const limpo = ocultar(`Falha no comando "npm ci": ${CHAVES_INVENTADAS[0]![1]}\n${'uma linha\n'.repeat(100_000)}a causa: ${DE_TESTE}.`);
    expect(limpo).toMatch(/^Falha no comando "npm ci": \*\*\*\n\[…\]\n(uma )?linha\n[^]*a causa: \*\*\*\.$/);
    expect(limpo.length).toBeLessThan(GUARDADO.primeiraLinha + GUARDADO.fim + 10);
    const curto = 'uma linha\n'.repeat(1700);
    expect(ocultar(curto)).toBe(curto);
  });

  // O corte passa por cada posição do segredo, e um pouco antes e depois dele.
  it.each<[string, string, string[]]>([
    ['uma chave', CHAVES_INVENTADAS[0]![1], [CHAVES_INVENTADAS[0]![1]]],
    ['um JWT', CHAVES_INVENTADAS.at(-1)![1], CHAVES_INVENTADAS.at(-1)![1].split('.')],
    ['um segredo de teste com espaço e quebra de linha', DE_TESTE, DE_TESTE.split(/\s/)],
    ['um segredo de teste colado em outra palavra', `${DE_TESTE}xyz`, DE_TESTE.split(/\s/)],
    ['uma senha de demonstração', SENHA, ['Senha', 'inventada']],
    ['um cabeçalho', 'Authorization: Bearer opaco.inventado.1234', ['opaco', 'inventado', '1234']],
    ['um endereço', 'postgres://ana:segredo-inventado@banco/x', ['segredo', 'inventado']],
    ['uma chave privada', `${inicioDaChave}\n${CORPO}\n${fimDaChave}`, CORPO.split('\n')],
    ['uma chave privada sem o fim', `${inicioDaChave}\n${CORPO}\n${'QUJD\n'.repeat(3000)}`, [...CORPO.split('\n'), 'QUJD']],
  ])('nenhum pedaço escapa quando o corte passa por %s', (_qual, segredo, partes) => {
    // Dois caracteres seguidos já seriam um pedaço, mas também aparecem por acaso: conta o começo e o fim de cada parte, com quatro.
    const pedacos = partes.flatMap((parte) => [parte.slice(0, 4), parte.slice(-4)]);
    const escapou = (texto: string) => {
      const limpo = ocultar(texto);
      return pedacos.filter((pedaco) => limpo.includes(pedaco));
    };
    for (let antes = -3; antes <= Math.min(segredo.length, 250) + 3; antes++) {
      const depois = GUARDADO.fim - segredo.length + antes;
      if (depois >= 0) expect(escapou(`Falha\n${'ok '.repeat(9000)}${segredo} ${'ok '.repeat(6000).slice(0, Math.max(0, depois - 1))}`), `fim, ${antes}`).toEqual([]);
      const aEsquerda = 'ok '.repeat(1000).slice(-Math.max(0, GUARDADO.primeiraLinha - antes));
      expect(escapou(`${aEsquerda} ${segredo} ${'ok '.repeat(9000)}`), `primeira linha, ${antes}`).toEqual([]);
    }
  });

  it('a primeira linha que termina no meio de um segredo de teste também não mostra o começo dele', () => {
    expect(ocultar(`Falhou com ${DE_TESTE}\n${'ok '.repeat(9000)}`)).not.toContain('cavalo');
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
