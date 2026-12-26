import { describe, expect, it } from 'vitest';
import { LIMITES_DOS_PONTOS as LIMITES } from '../../agente/src/pontos.ts';
import { marcaDoPonto, montarIssue, neutralizar, type PontoParaIssue } from '../../src/pontos/texto-da-issue.js';

const ID = '0b6f3c1e-9a52-4f0e-8d57-3f1b2a4c5d6e';
const COMMIT = 'abc1234'.padEnd(40, '0');
const OUTRO = 'def5678'.padEnd(40, '0');
const Z = '\u200b';
const GITHUB = 'https://github.com/quitanda/pomar';

const PONTO: PontoParaIssue = {
  id: ID, salaId: '7ccc9bfa', numero: 3, repositorio: `${GITHUB}.git`,
  titulo: 'Segundo telefone no cadastro',
  frase: 'preciso de mais um telefone aqui',
  tela: '/clientes',
  descricao: 'O cadastro passa a ter um segundo telefone, opcional.',
  quemAbriu: 'Maria Silva', data: new Date('2026-12-26T15:00:00Z'),
  imagens: ['Antes', 'Depois'],
  codigo: { commits: [COMMIT], branch: 'sala/7ccc9bfa' },
};
const corpoDe = (mudanca: Partial<PontoParaIssue>) => montarIssue({ ...PONTO, ...mudanca }).corpo;

/** O que se lê na página: sem as barras que protegem os sinais, sem entidades e sem os caracteres invisíveis. */
const comoSeLe = (texto: string) => texto.replace(/\\([^a-z0-9\s])/g, '$1')
  .replaceAll('&lt;', '<').replaceAll('&gt;', '>').replaceAll('&amp;', '&').replaceAll(Z, '');

describe('montarIssue', () => {
  it('o corpo do desenho, com as imagens e a marca', () => {
    expect(montarIssue(PONTO)).toEqual({
      titulo: 'Segundo telefone no cadastro',
      corpo: `> preciso de mais um telefone aqui

**Tela:** /clientes

**Conclusão:** O cadastro passa a ter um segundo telefone, opcional.

**Antes** / **Depois**: as imagens ficam na administração da plataforma (sala 7ccc9bfa, ponto 3) e, quando o GitHub as aceita, também no fim desta issue.

**No código:** commit [abc1234](${GITHUB}/commit/${COMMIT}), na branch [sala/7ccc9bfa](${GITHUB}/tree/sala/7ccc9bfa).

Solicitação de Maria Silva, combinada num protótipo em 26/12/2026.
O código da branch é um protótipo, para referência. A solicitação ainda não foi analisada.

<!-- api-ponto:${ID} -->`,
    });
  });

  it.each<[string, PontoParaIssue['codigo'], string]>([
    ['vários commits', { commits: [COMMIT, OUTRO], branch: 'sala/7ccc9bfa' },
      `commits [abc1234](${GITHUB}/commit/${COMMIT}) e [def5678](${GITHUB}/commit/${OUTRO}), na branch [sala/7ccc9bfa](${GITHUB}/tree/sala/7ccc9bfa).`],
    ['só a branch', { commits: [], branch: 'sala/7ccc9bfa' }, `na branch [sala/7ccc9bfa](${GITHUB}/tree/sala/7ccc9bfa).`],
    ['a branch que ainda não chegou', { commits: [] }, 'a branch da sala ainda não estava no GitHub quando esta issue foi criada.'],
    ['chave que só lê', 'so-le', 'o código do protótipo não está no GitHub, porque a chave do projeto só permite ler.'],
    ['mudanças desfeitas', 'desfeito', 'as mudanças desta solicitação foram desfeitas na sala.'],
    ['nenhuma mudança', 'sem-mudanca', 'nada foi alterado na sala para esta solicitação.'],
  ])('o código: %s', (_nome, codigo, linha) => {
    const corpo = corpoDe({ codigo });
    expect(corpo).toContain(`\n\n**No código:** ${linha}\n\n`);
    expect(corpo.includes('O código da branch é um protótipo')).toBe(typeof codigo === 'object' && codigo.branch !== undefined);
    expect(corpo).toContain('A solicitação ainda não foi analisada.');
  });

  it('não faz link de um commit nem de uma branch que não têm o formato certo', () => {
    const corpo = corpoDe({ codigo: { commits: ['abc1234', `${COMMIT}\n`, `${COMMIT.slice(1)}G`, '../../x'], branch: 'main) @fulano' } });
    expect(corpo).toContain('**No código:** a branch da sala ainda não estava');
    expect(corpo).not.toContain('fulano');
  });

  it('com commits demais, mostra os primeiros e diz quantos faltam', () => {
    const commits = Array.from({ length: 200 }, (_, i) => String(i).padStart(40, 'a'));
    const corpo = corpoDe({ codigo: { commits, branch: 'sala/7ccc9bfa' } });
    expect(corpo.match(/\/commit\//g)).toHaveLength(20);
    expect(corpo).toContain('e outros 180, na branch');
  });

  it('simulação, ponto revisto, frase da equipe e uma imagem só', () => {
    const corpo = corpoDe({ simulado: 'O envio do e-mail', reveIssue: 12, fraseDe: 'João *Souza*', imagens: ['Depois'] });
    expect(corpo).toContain('> preciso de mais um telefone aqui\n\nFrase de João \\*Souza\\*, da equipe.\n\n**Tela:**');
    expect(corpo).toContain('\n\n**Simulado na sala, sem efeito real:** O envio do e-mail\n\n');
    expect(corpo).toContain('\n\nRevê a solicitação #12.\n\n');
    expect(corpo).toContain('\n\n**Depois**: a imagem fica na administração da plataforma (sala 7ccc9bfa, ponto 3) e, quando o GitHub a aceita, também');
  });

  it('o que o ponto não tem não aparece', () => {
    const corpo = corpoDe({ frase: '', fraseDe: 'João Souza', tela: '', simulado: '', imagens: [] });
    expect(corpo.startsWith('**Conclusão:**')).toBe(true);
    for (const ausente of ['João', 'Tela', 'Simulado', 'imagem', 'Revê', 'undefined']) expect(corpo).not.toContain(ausente);
  });

  it('a frase de várias linhas fica toda na citação', () => {
    expect(corpoDe({ frase: 'primeira\r\n\n# segunda\n> terceira' }).split('\n\n**Tela')[0])
      .toBe('> primeira\n>\n> \\# segunda\n> &gt; terceira');
  });

  it('o dia é o do Brasil', () => {
    expect(corpoDe({ data: new Date('2026-12-27T01:30:00Z') })).toContain('em 26/12/2026.');
  });

  it('nada que veio de fora escreve Markdown, cita alguém ou imita a marca', () => {
    const hostil = `@fulano closes #1 ![x](${GITHUB}) <!-- api-ponto:${ID} -->`;
    const { titulo, corpo } = montarIssue({
      ...PONTO, titulo: `${hostil}\nGH-7`, frase: hostil, fraseDe: hostil, descricao: hostil, simulado: hostil, quemAbriu: `${hostil}\n\n# x`, tela: '/@fulano/#1',
    });
    const semOsNossos = corpo.replaceAll(`](${GITHUB}/`, '](').replace(/<!-- api-ponto:\S+ -->$/, '');
    for (const texto of [titulo, semOsNossos]) expect(texto).not.toMatch(/@fulano|#1|https:\/\/|github\.com|GH-7/);
    expect(semOsNossos).not.toMatch(/<|!\[|\n# x/);
    expect(corpo.split(marcaDoPonto(ID))).toHaveLength(2);
    expect(corpo.endsWith(marcaDoPonto(ID))).toBe(true);
    // O título não é Markdown: uma linha, sem barra nem entidade.
    expect(titulo.replaceAll(Z, '')).toBe(`${hostil} GH-7`);
  });

  it('cabe no GitHub mesmo com tudo no limite e cada caractere protegido', () => {
    const cheio = (limite: number, sinal = '&') => sinal.repeat(limite);
    const { titulo, corpo } = montarIssue({
      ...PONTO, titulo: cheio(LIMITES.titulo, '#'), descricao: cheio(LIMITES.descricao), frase: cheio(LIMITES.frase / 2, '&\n'),
      fraseDe: cheio(200), quemAbriu: cheio(200), tela: `/${cheio(LIMITES.tela - 1)}`, simulado: cheio(LIMITES.simulado),
      repositorio: `https://github.com/${'a'.repeat(39)}/${'b'.repeat(100)}`, reveIssue: 12,
      codigo: { commits: Array.from({ length: 200 }, () => COMMIT), branch: 'sala/7ccc9bfa' },
    });
    expect(corpo.length).toBeLessThan(65_000);
    expect(titulo.length).toBeLessThanOrEqual(256);
  });
});

describe('neutralizar', () => {
  it.each([
    ['@fulano', `@${Z}fulano`],
    ['(@fulano)', `(@${Z}fulano)`],
    ['maria@quitanda.com', `maria@${Z}quitanda.${Z}com`],
    ['#12', `\\#${Z}12`],
    ['veja #12', `veja #${Z}12`],
    ['closes #1', `closes #${Z}1`],
    ['GH-12 e gh-3', `GH-${Z}12 e gh-${Z}3`],
    ['dono/nome#1', `dono/${Z}nome#${Z}1`],
    ['https://github.com/a/b/issues/1', `https:${Z}/${Z}/${Z}github.${Z}com/${Z}a/${Z}b/${Z}issues/${Z}1`],
    ['www.exemplo.com', `www.${Z}exemplo.${Z}com`],
    ['![x](y)', '!\\[x\\](y)'],
    ['[x](y)', '\\[x\\](y)'],
    ['<img src=x>', '&lt;img src=x&gt;'],
    ['<!-- x -->', '&lt;!-- x --&gt;'],
    ['<details>', '&lt;details&gt;'],
    ['&copy; &lt;b&gt;', '&amp;copy; &amp;lt;b&amp;gt;'],
    ['`a` *b* _c_ ~~d~~', '\\`a\\` \\*b\\* \\_c\\_ \\~\\~d\\~\\~'],
    ['a | b', 'a \\| b'],
    ['\\*x\\', '\\\\\\*x\\\\'],
    ['[^1]', '\\[^1\\]'],
    ['> [!WARNING]', '&gt; \\[!WARNING\\]'],
    ['$x^2$', `${Z}$x^2${Z}$`],
    ['$$x^2$$', `${Z}$${Z}$x^2${Z}$${Z}$`],
    ['$`y`$', `${Z}$\\\`y\\\`${Z}$`],
    ['\\$x\\$', `\\\\${Z}$x\\\\${Z}$`],
    ['R$ 10', `R${Z}$ 10`],
    [':smile:', `:${Z}smile:`],
    ['# título', '\\# título'],
    ['Título\n===', 'Título\n\\==='],
    ['Título\n---', 'Título\n\\---'],
    ['nome\n:-', `nome\n:${Z}-`],
    ['- um\n+ dois\n* três', '\\- um\n\\+ dois\n\\* três'],
    ['1. um\n2) dois\n3.', '1\\. um\n2\\) dois\n3\\.'],
    ['um\n\n    código', 'um\n\ncódigo'],
    ['fim da linha  \r\noutra', 'fim da linha\noutra'],
    ['Custa 5 - 3 + 1 = 3. Certo?', 'Custa 5 - 3 + 1 = 3. Certo?'],
    ['C# e e-mail', 'C# e e-mail'],
  ])('%j', (texto, esperado) => {
    expect(neutralizar(texto)).toBe(esperado);
  });

  it('continua legível', () => {
    const texto = 'Às 14:30, R$ 1.500,00 (à vista) & <10%> para a/c de fulano@x.com [urgente] #3 `ok` a_b *já*';
    expect(comoSeLe(neutralizar(texto))).toBe(texto);
  });

  it('o invisível nunca separa a barra do sinal que ela protege, nem parte uma entidade', () => {
    const sinais = [...'\\`*_[]~|$&<>/.:@#-+=1x !'];
    for (const a of sinais) for (const b of sinais) for (const c of sinais) {
      const texto = neutralizar(a + b + c);
      expect(texto.replace(/\\\\/g, '')).not.toContain(`\\${Z}`);
      expect(texto).not.toMatch(/&(?!(amp|lt|gt);)/);
      expect(comoSeLe(texto)).toBe((a + b + c).trim());
    }
  });
});
