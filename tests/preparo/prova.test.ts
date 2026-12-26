import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Projeto } from '../../src/projetos/projetos.js';
import type { Pagina, ServicoDaProva } from '../../src/preparo/cliente-da-prova.js';
import { provar, type DependenciasDaProva, type MudancaDeTeste } from '../../src/preparo/prova.js';
import type { Receita } from '../../src/receita.js';
import type { Resultado } from '../../src/comando.js';
import { DEMONSTRACAO, TELA_E_API } from '../apoio/receitas-de-exemplo.js';
import { incusFalso } from '../apoio/incus-falso.js';

const projeto: Projeto = {
  id: 'x', nome: 'X', repositorio: 'https://exemplo.invalid/x.git', branch: 'main', receita: 'r', modelo: 'm', tetoPorSalaUsd: 10, ativo: true,
};
const usuarios = [...DEMONSTRACAO.usuarios, { perfil: 'Cliente', usuario: 'cliente@exemplo.invalid', senha: 'senha-de-mentira-2' }];
const receita: Receita = { ...TELA_E_API, apoio: undefined, prontidao: { ...TELA_E_API.prontidao, limiteSegundos: 0 }, demonstracao: { ...DEMONSTRACAO, usuarios } };
const mudanca: MudancaDeTeste = { arquivo: 'src/tela.html', de: 'Bem-vindo', para: 'Olá,   mundo', pagina: '/inicio' };
const SEGREDO = 'segredo-inventado-do-projeto';
const falha = (erro: string): Resultado => ({ codigo: 1, saida: '', erro });

let pasta: string;
let interceptar: (argumentos: string[]) => Resultado | undefined;
let incus: ReturnType<typeof incusFalso>;
let servico: ServicoFalso;
let desistencia: AbortController;
let extras: Partial<DependenciasDaProva>;
let enderecos: string[];

/** O serviço da VM e a aplicação dela: publicar troca o texto da página. */
class ServicoFalso implements ServicoDaProva {
  texto = 'Bem-vindo ao sistema';
  paginas: Record<string, Partial<Pagina>> = {};
  logins: (Partial<Pagina> | Error)[] = [{}, {}];
  feitos: string[] = [];
  aoPublicar: () => { situacao: string; detalhe?: string } = () => (this.publicado = 'OLÁ, mundo', { situacao: 'publicada' });
  aoDesfazer: () => { situacao: string } = () => (this.publicado = undefined, { situacao: 'desfeita' });
  publicado: string | undefined;
  comDesistencia() { return this; }
  async responde() { return true; }
  async ler(caminho: string, semEntrar = false) {
    this.feitos.push(`ler ${caminho}${semEntrar ? ' sem entrar' : ''}`);
    return { status: 200, texto: this.publicado ?? this.texto, vazia: false, ...this.paginas[caminho] };
  }
  async entrar(usuario: number) {
    this.feitos.push(`entrar ${usuario}`);
    const resposta = this.logins[usuario]!;
    if (resposta instanceof Error) throw resposta;
    return { status: 200, texto: 'Painel', vazia: false, ...resposta };
  }
  async publicar(m: object) { this.feitos.push(`publicar ${JSON.stringify(m)}`); return this.aoPublicar(); }
  async desfazer() { this.feitos.push('desfazer'); return this.aoDesfazer(); }
}

beforeEach(() => {
  pasta = mkdtempSync(join(tmpdir(), 'api-prova-'));
  interceptar = () => undefined;
  incus = incusFalso((argumentos) => interceptar(argumentos));
  incus.instancias.set('api-base-x', { status: 'Stopped', config: { 'user.api.imagem': 'v1' } });
  incus.instancias.set('sala-x-0a1b2c3d', { status: 'Running', config: { 'user.api.projeto': 'x', 'user.api.estado': 'pronta' } });
  servico = new ServicoFalso();
  desistencia = new AbortController();
  extras = {};
  enderecos = [];
  vi.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => {
  vi.restoreAllMocks();
  rmSync(pasta, { recursive: true, force: true });
});

let pacotes: string[] = [];
async function obterCodigo() {
  const arquivoTar = join(mkdtempSync(join(pasta, 'tar-')), 'x.tar.gz');
  writeFileSync(arquivoTar, 'código');
  pacotes.push(arquivoTar);
  return { arquivoTar, commit: 'a'.repeat(40) };
}

function fazer(entrega: { receita?: Receita; mudanca?: MudancaDeTeste | undefined } = {}) {
  return provar({
    incus: incus.cliente, obterCodigo, empacotarAgente: async (destino) => writeFileSync(destino, 'agente'),
    segredosDeTeste: async () => ({ SENHA: SEGREDO }), verificarProntidao: async () => 200,
    servico: (host) => (enderecos.push(host), servico),
    prazos: { intervaloMs: 1, textoMs: 20, remocaoMs: 50 }, ...extras,
  }, projeto, { receita, mudanca, ...entrega }, desistencia.signal);
}
const nomes = () => [...incus.instancias.keys()].sort();
const SO_AS_DE_ANTES = ['api-base-x', 'sala-x-0a1b2c3d'];
const provas = () => nomes().filter((nome) => nome.startsWith('prova-'));

async function reprovar(etapa: string, motivo: RegExp | string, entrega?: Parameters<typeof fazer>[0]) {
  const resultado = await fazer(entrega);
  expect(resultado).toEqual({ passou: false, etapa, motivo: expect.stringMatching(motivo) });
  expect(nomes()).toEqual(SO_AS_DE_ANTES);
  for (const pacote of pacotes.splice(0)) expect(existsSync(pacote)).toBe(false);
  const texto = JSON.stringify(resultado);
  for (const secreto of [SEGREDO, ...usuarios.map(({ senha }) => senha)]) expect(texto).not.toContain(secreto);
  expect(Buffer.byteLength((resultado as { motivo: string }).motivo)).toBeLessThanOrEqual(8 * 1024);
  return resultado;
}

it('a que passa deixa só a candidata, e conta os tempos', async () => {
  const resultado = await fazer();
  expect(resultado).toEqual({ passou: true, temposMs: expect.any(Object) });
  expect(Object.keys((resultado as { temposMs: object }).temposMs)).toEqual(['imagem', 'sala', 'paginas', 'publicar', 'desfazer']);
  expect(nomes()).toEqual(['api-base-x', 'api-nova-x', 'sala-x-0a1b2c3d']);
  expect(incus.instancias.get('api-nova-x')).toMatchObject({ status: 'Stopped', config: { 'user.api.imagem': expect.any(String) } });
  expect(servico.feitos).toEqual([
    'ler / sem entrar', 'entrar 0', 'entrar 1', 'ler /inicio',
    'publicar {"arquivo":"src/tela.html","de":"Bem-vindo","para":"Olá,   mundo"}', 'ler /inicio', 'desfazer', 'ler /inicio',
  ]);
  expect(enderecos.every((host) => host === '10.77.0.23')).toBe(true);
});

it('a VM de prova recebe os segredos de teste e o modo de prova, e nada da plataforma', async () => {
  await fazer();
  const { conteudo } = incus.enviados.findLast(({ destino }) => destino.endsWith('api-agente.env'))!;
  expect(conteudo).toContain('API_AGENTE_MODO="prova"');
  expect(conteudo).toContain(SEGREDO);
  expect(conteudo).toMatch(/API_AGENTE_TOKEN="[0-9a-f]{64}"/);
  const outra = incus.enviados.length;
  incus.instancias.delete('api-nova-x');
  await fazer();
  const tokens = incus.enviados.filter(({ destino }) => destino.endsWith('api-agente.env')).map(({ conteudo }) => /TOKEN="(.*)"/.exec(conteudo)![1]);
  expect(outra).toBeGreaterThan(0);
  expect(new Set(tokens).size).toBe(2); // um por prova
  expect(JSON.stringify(incus.chamadas)).not.toContain(tokens[0]);
});

it('sem mudança de teste, confere só as páginas', async () => {
  expect(await fazer({ mudanca: undefined })).toMatchObject({ passou: true });
  expect(servico.feitos).toEqual(['ler / sem entrar', 'entrar 0', 'entrar 1']);
});

describe('reprova, e destrói a VM de prova e a candidata', () => {
  it('a imagem que não constrói', async () => {
    interceptar = (argumentos) => (argumentos.at(-1) === 'instalar-node' ? falha(`${SEGREDO} não serve\n${'x\n'.repeat(20_000)}`) : undefined);
    await reprovar('imagem', /instalar-node/);
    expect(servico.feitos).toEqual([]);
  });

  it('a aplicação que não responde', async () => {
    extras.verificarProntidao = async () => undefined;
    interceptar = (argumentos) => (argumentos.at(-1)?.startsWith('journalctl') ? { codigo: 0, saida: `porta ocupada, ${SEGREDO}, ${usuarios[0]!.senha}`, erro: '' } : undefined);
    await reprovar('sala', /A aplicação não respondeu 200 em \/ [^]*porta ocupada, \*\*\*, \*\*\*/);
  });

  it.each([
    ['status 404', { status: 404 }, /respondeu 404/], ['status 500', { status: 500 }, /respondeu 500/],
    ['vazia', { vazia: true, texto: '' }, /vazia/], ['com tela de erro', { telaDeErro: `vite-error-overlay ${SEGREDO}` }, /tela de erro.*vite-error-overlay \*\*\*/],
  ])('a página inicial com problema: %s', async (_qual, pagina, motivo) => {
    servico.paginas['/'] = pagina;
    await reprovar('paginas', motivo);
  });

  it('o usuário de demonstração que continua na tela de login', async () => {
    servico.logins[1] = new Error('o login de demonstração não foi aceito.');
    await reprovar('paginas', /usuário de demonstração 2.*login de demonstração não foi aceito/);
  });

  it('a página com problema depois de entrar', async () => {
    servico.logins[0] = { status: 500 };
    await reprovar('paginas', /usuário de demonstração 1.*respondeu 500/);
  });

  it('o texto a trocar que não existe no arquivo', async () => {
    servico.aoPublicar = () => { throw new Error('O arquivo src/tela.html não tem o texto a trocar.'); };
    await reprovar('publicar', /não tem o texto a trocar/);
  });

  it('a publicação que não sobe', async () => {
    servico.aoPublicar = () => ({ situacao: 'nao-subiu', detalhe: `erro na linha 3 ${SEGREDO}` });
    await reprovar('publicar', /não subiu[^]*erro na linha 3 \*\*\*/);
  });

  it('o texto novo que não aparece na página', async () => {
    servico.aoPublicar = () => ({ situacao: 'publicada' });
    await reprovar('publicar', /"Olá, {3}mundo" não apareceu em \/inicio/);
  });

  it('o texto novo que já estava na página, e não provaria nada', async () => {
    servico.texto = 'olá, mundo';
    await reprovar('publicar', /já aparecia/);
  });

  it('o texto que não some ao desfazer', async () => {
    servico.aoDesfazer = () => ({ situacao: 'desfeita' });
    await reprovar('desfazer', /continua em \/inicio/);
  });

  it('o desfazer que falha', async () => {
    servico.aoDesfazer = () => ({ situacao: 'falhou' });
    await reprovar('desfazer', /não pôde ser desfeita/);
  });

  it('a receita recusada, antes de criar qualquer VM', async () => {
    extras.conferirReceita = async () => { throw new Error('O campo "porta" não serve.'); };
    await reprovar('receita', /"porta"/);
    expect(incus.chamadas).toEqual([]);
  });

  it.each<[string, Partial<Record<keyof MudancaDeTeste, unknown>>]>([
    ['arquivo fora', { arquivo: '../../etc/passwd' }], ['arquivo absoluto', { arquivo: '/etc/passwd' }], ['arquivo do git', { arquivo: 'a/.git/config' }],
    ['arquivo com barra invertida', { arquivo: '..\\x' }], ['arquivo com controle', { arquivo: 'a\nb' }], ['arquivo longo', { arquivo: 'a'.repeat(501) }],
    ['de vazio', { de: '' }], ['de longo', { de: 'a'.repeat(501) }], ['de igual a para', { para: 'Bem-vindo' }], ['para só com espaços', { para: '  ' }], ['para que não é texto', { para: 1 }],
    ['página de fora', { pagina: '//fora.invalid/' }], ['página com esquema', { pagina: 'https://fora.invalid/' }], ['página com barra invertida', { pagina: '/\\fora.invalid' }],
    ['página da plataforma', { pagina: '/_plataforma/' }], ['página da plataforma, disfarçada', { pagina: '/x/../_plataforma/' }], ['página longa', { pagina: `/${'a'.repeat(2000)}` }],
  ])('a mudança de teste inválida, antes de criar qualquer VM: %s', async (_qual, campos) => {
    await reprovar('receita', /mudança de teste/, { mudanca: { ...mudanca, ...campos } as MudancaDeTeste });
    expect(incus.chamadas).toEqual([]);
  });
});

describe('interrompida', () => {
  const INTERROMPIDA = { passou: false, etapa: expect.any(String), motivo: 'A prova foi interrompida.' };

  it('antes de começar, não cria nada', async () => {
    desistencia.abort();
    expect(await fazer()).toEqual(INTERROMPIDA);
    expect(incus.chamadas).toEqual([]);
  });

  it.each([
    ['criando a candidata', (a: string[]) => a[0] === 'launch'], ['preparando a candidata', (a: string[]) => a.at(-1) === 'instalar-node'],
    ['copiando a VM de prova', (a: string[]) => a[0] === 'copy'], ['subindo a VM de prova', (a: string[]) => a[0] === 'start'],
  ])('%s, apaga tudo o que criou', async (_quando, eAgora) => {
    interceptar = (argumentos) => { if (eAgora(argumentos)) desistencia.abort(); return undefined; };
    expect(await fazer()).toEqual(INTERROMPIDA);
    expect(nomes()).toEqual(SO_AS_DE_ANTES);
  });

  it('com o serviço, também', async () => {
    servico.aoPublicar = () => { desistencia.abort(); throw new Error('cortado'); };
    expect(await fazer()).toEqual(INTERROMPIDA);
    expect(nomes()).toEqual(SO_AS_DE_ANTES);
  });
});

it('não apaga uma VM com o nome da candidata que não seja da plataforma', async () => {
  incus.instancias.set('api-nova-x', { status: 'Running', config: {} });
  expect(await fazer()).toMatchObject({ passou: false, etapa: 'imagem', motivo: expect.stringContaining('não foi criada pela plataforma') });
  expect(incus.instancias.has('api-nova-x')).toBe(true);
});

it('insiste na remoção que o Incus recusa', async () => {
  let recusas = 0;
  interceptar = (argumentos) => (argumentos[0] === 'delete' && recusas++ < 3 ? falha('Instance is busy') : undefined);
  await fazer();
  expect(provas()).toEqual([]);
});

it('a prova que passou, mas cuja VM não sai, vale assim mesmo, com um aviso', async () => {
  interceptar = (argumentos) => (argumentos[0] === 'delete' ? falha('Instance is busy') : undefined);
  expect(await fazer()).toMatchObject({ passou: true });
  expect(console.error).toHaveBeenCalledWith(expect.stringContaining('não pôde ser apagada'), expect.stringMatching(/^prova-x-/), expect.any(String));
});
