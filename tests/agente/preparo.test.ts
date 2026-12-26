import { execFileSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Anotacoes, type NovaAnotacao } from '../../agente/src/anotacoes.ts';
import { definirFerramentasDeConhecimento } from '../../agente/src/ferramentas.ts';
import { CapturaDoPreparo, criarFerramentasDoPreparo, definirFerramentasDoPreparo, Preparo } from '../../agente/src/preparo.ts';
import { conferirReceita } from '../../agente/src/receita.ts';
import { DEMONSTRACAO, SEM_RECARGA } from '../apoio/receitas-de-exemplo.js';

const SEGREDO = 'segredo-de-teste-"1"';
const PAGINA = '<h1>Bem-vindo à loja</h1>\n<p>Novidades</p>\n<p>Novidades</p>\n';
const MUDANCA = { arquivo: 'public/index.php', de: 'Bem-vindo à loja', para: 'Loja de teste', pagina: '/' };
const RECEITA = { ...SEM_RECARGA };
const COMO_RODAR: NovaAnotacao = {
  sobre: 'tecnico', tipo: 'como-rodar', tecnologias: [{ nome: 'PHP', versao: '8.3' }], assunto: 'Site em PHP sem framework', funcionou: 'Instale php-cli.',
};

let pasta: string;
let projeto: string;
let dados: string;
let anotacoes: Anotacoes;
const git = (...argumentos: string[]) => execFileSync('git', ['-C', projeto, '-c', 'user.name=t', '-c', 'user.email=t@t.invalid', ...argumentos], { encoding: 'utf8' });

beforeEach(() => {
  pasta = mkdtempSync(join(tmpdir(), 'preparo-'));
  projeto = join(pasta, 'projeto');
  dados = join(pasta, 'dados');
  mkdirSync(join(projeto, 'public'), { recursive: true });
  mkdirSync(join(projeto, 'páginas'));
  writeFileSync(join(projeto, 'páginas/início "novo".html'), 'Olá, visitante');
  writeFileSync(join(projeto, 'public/index.php'), PAGINA);
  symlinkSync('public/index.php', join(projeto, 'atalho.php'));
  git('init', '-q');
  git('add', '-A');
  git('commit', '-qm', 'inicial');
  git('update-ref', 'refs/sala/origem', 'HEAD');
  anotacoes = new Anotacoes(dados);
  vi.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => {
  vi.restoreAllMocks();
  rmSync(pasta, { recursive: true, force: true });
});

function abrir(tem: Partial<{ dadosFicticios: boolean; demonstracao: boolean }> = {}) {
  const preparo = new Preparo({ pastaDeDados: dados, projeto, tem: { dadosFicticios: false, demonstracao: false, ...tem }, segredos: [SEGREDO], anotacoes });
  const avisos: unknown[] = [];
  const captura = { tela: vi.fn(async () => Buffer.from('png')) };
  const ferramentas = definirFerramentasDoPreparo(preparo, captura, (aviso) => avisos.push(aviso));
  async function usar(nome: string, entrada: object) {
    const resultado = await ferramentas.find(({ name }) => name === nome)!.handler(entrada as never, undefined);
    const texto = (resultado.content as { text?: string }[]).map((parte) => parte.text ?? '').join('\n');
    return { texto, erro: resultado.isError ?? false, encerra: resultado._meta?.['claude/endTurn'] === true, conteudo: resultado.content };
  }
  const entregar = (receita: object = {}, mudanca: object = {}) => usar('entregar_receita', { receita: { ...RECEITA, ...receita }, mudanca: { ...MUDANCA, ...mudanca } });
  return { preparo, usar, entregar, avisos, captura, nomes: ferramentas.map(({ name }) => name) };
}

it('as ferramentas são só as do preparo: as da sala não existem nele', () => {
  const { nomes, preparo, captura } = abrir();
  expect(nomes).toEqual(['entregar_receita', 'perguntar', 'desistir', 'capturar_tela']);
  const deConhecimento = definirFerramentasDeConhecimento(anotacoes, []);
  expect(deConhecimento.map(({ name }) => name)).toEqual(['anotar_produto', 'anotar_tecnico', 'consultar_conhecimento']);
  expect(criarFerramentasDoPreparo(preparo, captura, () => {}, deConhecimento)).toMatchObject({ type: 'sdk', name: 'preparo' });
});

describe('entregar_receita', () => {
  beforeEach(() => void anotacoes.acrescentar(COMO_RODAR));

  it('guarda a entrega como a plataforma a lê, só com os campos conhecidos, e encerra o turno', async () => {
    const { entregar, preparo } = abrir();
    expect(preparo.desfecho).toBeNull();
    expect(await entregar({ demonstracao: DEMONSTRACAO, estranho: 1 }, { estranho: 1 })).toMatchObject({ erro: false, encerra: true });
    expect(preparo.desfecho).toEqual({ tipo: 'receita', receita: conferirReceita({ ...RECEITA, demonstracao: DEMONSTRACAO }), mudanca: MUDANCA });
  });

  it.each([
    ['porta', { porta: 80 }], ['prontidao.limiteSegundos', { prontidao: { caminho: '/', status: 200, limiteSegundos: 9999 } }],
    ['imagemBase', { imagemBase: '--vm' }], ['agente.instrucoes', { agente: {} }], ['variaveis.UID', { variaveis: { UID: '1' } }],
    ['tecnologias', { tecnologias: undefined }], ['tecnologias', { tecnologias: [] }],
  ])('recusa como a plataforma e diz o campo errado: %s', async (campo, receita) => {
    const { entregar, preparo } = abrir();
    const { texto, erro, encerra } = await entregar(receita);
    expect([erro, encerra, preparo.desfecho]).toEqual([true, false, null]);
    expect(texto).toContain(`"${campo}"`);
  });

  it.each([
    ['não existe', { arquivo: 'public/outro.php' }, /public\/outro\.php/], ['não tem o texto', { de: 'Olá' }, /não tem o texto de "de"/],
    ['é um atalho', { arquivo: 'atalho.php' }, /atalho\.php não é um arquivo versionado/], ['fica fora do projeto', { arquivo: '../fora' }, /"arquivo"/],
    ['tem o texto mais de uma vez', { de: 'Novidades' }, /2 vezes/], ['é uma pasta', { arquivo: 'public' }, /public/],
    ['teria o texto de antes dentro do novo', { para: 'Bem-vindo à loja nova' }, /"para" não pode conter "de"/],
  ])('mudanca: recusa quando o arquivo %s', async (_caso, mudanca, motivo) => {
    const { entregar, preparo } = abrir();
    const { texto, erro } = await entregar({}, mudanca);
    expect(erro).toBe(true);
    expect(texto).toMatch(motivo);
    expect(preparo.desfecho).toBeNull();
  });

  it('o que foi simulado vai junto; em branco, é como não informar; com um segredo ou uma senha, é recusado', async () => {
    const com = (preparo: ReturnType<typeof abrir>, simulado: unknown) => preparo.usar('entregar_receita', { receita: { ...RECEITA, demonstracao: DEMONSTRACAO }, mudanca: MUDANCA, simulado });
    for (const [simulado, esperado] of [['O e-mail é simulado.', 'O e-mail é simulado.'], [' ', undefined]] as const) {
      const novo = abrir();
      expect((await com(novo, simulado)).erro).toBe(false);
      expect((novo.preparo.desfecho as { simulado?: string }).simulado).toBe(esperado);
      novo.preparo.esquecer();
    }
    for (const simulado of [`Usei ${SEGREDO}.`, `Entra com ${DEMONSTRACAO.usuarios[0]!.senha}.`, 'a'.repeat(501), 4]) {
      const novo = abrir();
      const { texto, erro } = await com(novo, simulado);
      expect([erro, novo.preparo.desfecho]).toEqual([true, null]);
      expect(texto).toContain('"simulado"');
      expect(texto).not.toMatch(/segredo-de-teste|senha-de-mentira/);
    }
  });

  it('o que vale é o código do repositório com o ajuste, e não o que o agente deixou na pasta', async () => {
    writeFileSync(join(projeto, 'public/index.php'), PAGINA.replace('loja', 'padaria'));
    writeFileSync(join(projeto, 'gerado.html'), 'Só aqui');
    const { entregar, preparo } = abrir();
    const mudanca = { de: 'Bem-vindo à padaria' };
    expect((await entregar({}, mudanca)).texto).toMatch(/não tem o texto/);
    expect((await entregar({}, { arquivo: 'gerado.html', de: 'Só aqui' })).texto).toMatch(/gerado\.html/);
    const antes = git('status', '--porcelain');
    const ajuste = git('diff');
    expect((await entregar({ ajuste: ajuste.replace('Bem-vindo à loja', 'Outra coisa') }, mudanca)).texto).toMatch(/"ajuste" não se aplica/);
    expect(await entregar({ ajuste }, mudanca)).toMatchObject({ erro: false });
    expect(preparo.desfecho).toMatchObject({ receita: { ajuste } });
    expect(git('status', '--porcelain')).toBe(antes);
  });

  it('aceita um caminho com acento, espaço e aspas', async () => {
    expect(await abrir().entregar({}, { arquivo: 'páginas/início "novo".html', de: 'Olá, visitante' })).toMatchObject({ erro: false });
  });

  it('um commit feito pelo agente também não conta', async () => {
    writeFileSync(join(projeto, 'public/index.php'), PAGINA.replace('loja', 'padaria'));
    git('commit', '-qam', 'meu');
    expect((await abrir().entregar({}, { de: 'Bem-vindo à padaria' })).erro).toBe(true);
  });

  it('recusa um segredo de teste, sem repeti-lo, e a senha de demonstração escrita num comando', async () => {
    const { entregar } = abrir();
    const comSegredo = await entregar({ servicos: [`login --senha '${SEGREDO}'`] });
    expect(comSegredo).toMatchObject({ erro: true, texto: expect.stringMatching(/segredo de teste/) });
    expect(comSegredo.texto).not.toContain(SEGREDO);
    const comSenha = await entregar({ demonstracao: DEMONSTRACAO, servicos: ['criar gerente senha-de-mentira-1'] });
    expect(comSenha.texto).toMatch(/\$DEMONSTRACAO_SENHA_1/);
    expect(comSenha.texto).not.toContain('senha-de-mentira-1');
  });

  it.each([['igual ao usuário', { usuario: 'Gerente1', senha: 'gerente1' }], ['só de números', { senha: '12345678' }]])('recusa a senha de demonstração %s', async (_caso, usuario) => {
    const demonstracao = { ...DEMONSTRACAO, usuarios: [{ ...DEMONSTRACAO.usuarios[0]!, ...usuario }] };
    expect(await abrir().entregar({ demonstracao })).toMatchObject({ erro: true, texto: expect.stringMatching(/senha do usuário de demonstração 1/) });
  });

  it('se o projeto tem dados fictícios, a receita precisa aplicá-los', async () => {
    const { entregar } = abrir({ dadosFicticios: true });
    expect((await entregar()).texto).toMatch(/"aplicarDados"/);
    expect((await entregar({ aplicarDados: 'aplicar' })).erro).toBe(false);
  });

  it('se o projeto já tem usuários de demonstração, a receita não traz outros', async () => {
    const { entregar } = abrir({ demonstracao: true });
    expect((await entregar({ demonstracao: DEMONSTRACAO })).texto).toMatch(/já tem usuários de demonstração/);
    expect((await entregar()).erro).toBe(false);
  });
});

describe('a anotação como-rodar', () => {
  it('sem ela, a receita é recusada, dizendo o que fazer; com ela, é aceita', async () => {
    const { entregar, preparo } = abrir();
    anotacoes.acrescentar({ ...COMO_RODAR, tipo: 'dica' } as NovaAnotacao);
    const { texto, erro } = await entregar();
    expect(erro).toBe(true);
    expect(texto).toMatch(/`anotar_tecnico`.*`como-rodar`/);
    expect(preparo.desfecho).toBeNull();
    anotacoes.acrescentar(COMO_RODAR);
    expect((await entregar()).erro).toBe(false);
  });

  it('o agente que não consegue anotar não fica preso: na quarta vez, a receita passa sem ela', async () => {
    const { entregar } = abrir();
    for (let vez = 0; vez < 3; vez++) expect((await entregar()).erro).toBe(true);
    expect((await entregar()).erro).toBe(false);
  });
});

describe('perguntar e desistir', () => {
  it('encerram o turno e guardam o que foi dito, sem os segredos', async () => {
    const primeiro = abrir();
    expect(await primeiro.usar('perguntar', { pergunta: `Qual das duas? ${SEGREDO}` })).toMatchObject({ erro: false, encerra: true });
    expect(primeiro.preparo.desfecho).toEqual({ tipo: 'pergunta', pergunta: 'Qual das duas? [removido]' });
    primeiro.preparo.esquecer();
    expect(await primeiro.usar('desistir', { motivo: 'É um programa Windows.', tentativas: ['Li o projeto.'] })).toMatchObject({ erro: false, encerra: true });
    expect(primeiro.preparo.desfecho).toEqual({ tipo: 'desistencia', motivo: 'É um programa Windows.', tentativas: ['Li o projeto.'] });
  });

  it('vazios ou grandes demais são recusados, e o turno segue', async () => {
    const { usar, preparo } = abrir();
    for (const [nome, entrada, campo] of [
      ['perguntar', { pergunta: ' ' }, 'pergunta'], ['perguntar', { pergunta: 'x'.repeat(2001) }, 'pergunta'],
      ['desistir', { motivo: '', tentativas: [] }, 'motivo'], ['desistir', { motivo: 'm', tentativas: Array(31).fill('t') }, 'tentativas'],
    ] as const) {
      const { texto, erro, encerra } = await usar(nome, entrada);
      expect([erro, encerra]).toEqual([true, false]);
      expect(texto).toContain(`"${campo}"`);
    }
    expect(preparo.desfecho).toBeNull();
  });

  it('vale o primeiro desfecho do pedido', async () => {
    const { usar, preparo } = abrir();
    await usar('perguntar', { pergunta: 'Qual?' });
    expect(await usar('desistir', { motivo: 'm', tentativas: [] })).toMatchObject({
      erro: false, encerra: true, texto: expect.stringMatching(/já terminou/), // com erro, o SDK não encerraria o turno
    });
    expect(preparo.desfecho).toMatchObject({ tipo: 'pergunta' });
  });
});

describe('o desfecho guardado', () => {
  it('sobrevive ao reinício do serviço e é apagado no pedido seguinte', async () => {
    await abrir().usar('perguntar', { pergunta: 'Qual?' });
    const depois = abrir().preparo;
    expect(depois.desfecho).toEqual({ tipo: 'pergunta', pergunta: 'Qual?' });
    depois.esquecer();
    expect(depois.desfecho).toBeNull();
    expect(abrir().preparo.desfecho).toBeNull();
    depois.esquecer(); // sem nenhum, não falha
  });

  it('um arquivo estragado, ou mexido, não vale', () => {
    for (const conteudo of ['{"tipo":', '{"tipo":"outro"}', JSON.stringify({ tipo: 'receita', receita: { ...RECEITA, porta: 1 }, mudanca: MUDANCA })]) {
      writeFileSync(join(dados, 'desfecho.json'), conteudo);
      expect(abrir().preparo.desfecho).toBeNull();
    }
  });

  it('o que não pôde ser gravado não conta, e o que não pôde ser apagado lança, mas já não vale', async () => {
    const { usar, preparo } = abrir();
    chmodSync(dados, 0o500);
    expect(await usar('perguntar', { pergunta: 'Qual?' })).toMatchObject({ erro: true, encerra: false });
    expect(preparo.desfecho).toBeNull();
    chmodSync(dados, 0o700);
    await usar('perguntar', { pergunta: 'Qual?' });
    chmodSync(dados, 0o500);
    expect(() => preparo.esquecer()).toThrow();
    expect(preparo.desfecho).toBeNull();
    chmodSync(dados, 0o700);
  });

  it('a receita de um pedido que já foi trocado por outro não vira o desfecho deste', async () => {
    anotacoes.acrescentar(COMO_RODAR);
    const { entregar, preparo } = abrir();
    const entrega = entregar();
    preparo.esquecer();
    expect((await entrega).erro).toBe(true);
    expect(preparo.desfecho).toBeNull();
    expect(existsSync(join(dados, 'desfecho.json'))).toBe(false);
  });
});

describe('capturar_tela', () => {
  it('mostra a porta que o agente disser, e avisa o que está fazendo', async () => {
    const { usar, captura, avisos } = abrir();
    const apoio = [{ porta: 3001, caminhos: ['/api'] }];
    const { conteudo } = await usar('capturar_tela', { porta: 5173, apoio, caminho: '/', largura: 'celular' });
    expect(captura.tela).toHaveBeenCalledWith({ porta: 5173, apoio }, '/', 'celular');
    expect(conteudo).toEqual([{ type: 'image', data: Buffer.from('png').toString('base64'), mimeType: 'image/png' }]);
    expect(avisos).toEqual(['conferindo']);
    captura.tela.mockRejectedValueOnce(new Error('recusou a conexão'));
    expect(await usar('capturar_tela', { porta: 1, caminho: '/', largura: 'celular' })).toMatchObject({ erro: true, texto: expect.stringContaining('recusou a conexão') });
  });

  it('reaproveita o navegador da mesma aplicação, e fecha o da anterior', async () => {
    const abertas: { opcoes: unknown; tela: ReturnType<typeof vi.fn>; fechar: ReturnType<typeof vi.fn> }[] = [];
    const captura = new CapturaDoPreparo('/d/demonstracao.json', (opcoes) => {
      const nova = { opcoes, tela: vi.fn(async () => Buffer.from('')), fechar: vi.fn(async () => {}) };
      abertas.push(nova);
      return nova;
    });
    await captura.tela({ porta: 1 }, '/', 'celular');
    await captura.tela({ porta: 1 }, '/a', 'celular');
    await captura.tela({ porta: 2 }, '/', 'celular');
    expect(abertas.map(({ opcoes }) => opcoes)).toMatchObject([{ porta: 1, demonstracao: '/d/demonstracao.json' }, { porta: 2 }]);
    expect(abertas[0]!.fechar).toHaveBeenCalledOnce();
    await captura.fechar();
    expect(abertas[1]!.fechar).toHaveBeenCalledOnce();
  });
});
