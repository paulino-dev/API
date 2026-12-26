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
import { erroEnorme, LIMITE_DO_ERRO_ENORME_MS } from '../apoio/chaves-inventadas.js';
import { incusFalso } from '../apoio/incus-falso.js';

const projeto: Projeto = {
  id: 'x', nome: 'X', repositorio: 'https://exemplo.invalid/x.git', branch: 'main', receita: 'r', modelo: 'm', tetoPorSalaUsd: 10, ativo: true,
};
const usuarios = [...DEMONSTRACAO.usuarios, { perfil: 'Cliente', usuario: 'cliente@exemplo.invalid', senha: 'senha-de-mentira-2' }];
const receita: Receita = { ...TELA_E_API, apoio: undefined, prontidao: { ...TELA_E_API.prontidao, limiteSegundos: 0 }, demonstracao: { ...DEMONSTRACAO, usuarios } };
const mudanca: MudancaDeTeste = { arquivo: 'src/tela.html', de: 'Bem-vindo', para: 'Olá,   mundo', pagina: '/inicio' };
const PLACA = {
  type: 'nic', network: 'apibr0', name: 'eth0', 'security.port_isolation': 'true', 'security.mac_filtering': 'true', 'security.ipv4_filtering': 'true',
};
const SEGREDO = 'segredo-inventado-do-projeto';
const falha = (erro: string): Resultado => ({ codigo: 1, saida: '', erro });

let pasta: string;
let interceptar: (argumentos: string[]) => Resultado | undefined;
let incus: ReturnType<typeof incusFalso>;
let servico: ServicoFalso;
let ocultarDaVm: ((texto: string) => string) | undefined;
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
  proximas: (Partial<Pagina> | Error)[] = []; // o que as próximas leituras mostram, antes de a página ficar como deve
  comDesistencia() { return this; }
  async responde() { return true; }
  async ler(caminho: string, semEntrar = false) {
    this.feitos.push(`ler ${caminho}${semEntrar ? ' sem entrar' : ''}`);
    const antes = this.proximas.shift();
    if (antes instanceof Error) throw antes;
    return { status: 200, texto: this.publicado ?? this.texto, vazia: false, ...this.paginas[caminho], ...antes };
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
    servico: (host, _token, ocultar) => (enderecos.push(host), (ocultarDaVm = ocultar), servico),
    prazos: { intervaloMs: 1, paginasMs: 20, textoMs: 20, remocaoMs: 50 }, ...extras,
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
  expect(ocultarDaVm!(`a ${SEGREDO} ${usuarios[0]!.senha}`)).toBe('a *** ***');
  expect(resultado).toEqual({ passou: true, versao: incus.instancias.get('api-nova-x')!.config!['user.api.imagem'], temposMs: expect.any(Object) });
  expect(Object.keys((resultado as { temposMs: object }).temposMs)).toEqual(['imagem', 'sala', 'paginas', 'publicar', 'desfazer']);
  expect(nomes()).toEqual(['api-base-x', 'api-nova-x', 'sala-x-0a1b2c3d']);
  expect(incus.instancias.get('api-nova-x')).toMatchObject({ status: 'Stopped', config: { 'user.api.imagem': expect.any(String) } });
  expect(servico.feitos).toEqual([
    'ler / sem entrar', 'entrar 0', 'entrar 1', 'ler /inicio',
    'publicar {"arquivo":"src/tela.html","de":"Bem-vindo","para":"Olá,   mundo"}', 'ler /inicio', 'desfazer', 'ler /inicio',
  ]);
  expect(enderecos.every((host) => host === '10.77.0.23')).toBe(true);
});

it('o erro enorme de um comando da receita não prende a plataforma, e o segredo que o corte parte não aparece', async () => {
  interceptar = (a) => (a.at(-1)!.includes('useradd') ? falha(erroEnorme(SEGREDO)) : undefined);
  const inicio = performance.now();
  const { motivo } = await reprovar('imagem', /a causa$/) as { motivo: string };
  expect(performance.now() - inicio).toBeLessThan(LIMITE_DO_ERRO_ENORME_MS);
  expect(motivo).not.toMatch(/segredo|inventado/);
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

it('nem a imagem nem a VM de prova, montada como uma sala, têm o `sudo` completo do preparo', async () => {
  await fazer();
  const regras = incus.chamadas.map((argumentos) => argumentos.at(-1)!).filter((comando) => comando.includes('NOPASSWD'));
  expect(regras).toEqual([expect.stringContaining('sala ALL=(root) NOPASSWD: /usr/bin/systemctl restart api-app')]);
  expect(JSON.stringify(incus.chamadas)).not.toMatch(/NOPASSWD: ALL|api-preparo/);
});

it('na construção, na prova e na sala, a VM não fala por outro endereço; a imagem fica sem placa, e cada cópia ganha a sua', async () => {
  const placas: Record<string, unknown> = {};
  interceptar = (argumentos) => {
    if (argumentos.at(-1)!.includes('useradd')) placas.construcao = structuredClone(incus.instancias.get('api-nova-x')!.placas);
    if (argumentos[0] === 'start') placas.prova = structuredClone(incus.instancias.get(argumentos[1]!)!.placas);
    if (argumentos[0] === 'snapshot') placas.imagem = structuredClone(incus.instancias.get('api-nova-x')!.placas);
    return undefined;
  };
  expect(await fazer()).toMatchObject({ passou: true });
  expect(placas).toEqual({ construcao: { eth0: PLACA }, prova: { eth0: PLACA }, imagem: {} });
  // Como uma sala faria: a cópia do snapshot só tem a placa do perfil.
  await incus.cliente.copiar('api-nova-x/pronta', 'sala-x-ffffffff');
  expect(incus.instancias.get('sala-x-ffffffff')!.placas).toEqual({ eth0: PLACA });
});

it('se a placa própria não puder ser retirada, não há imagem', async () => {
  interceptar = (argumentos) => (argumentos[1] === 'device' ? falha('Error: ocupado') : undefined);
  await reprovar('imagem', /ocupado/);
  expect(incus.chamadas.some(([operacao]) => operacao === 'snapshot')).toBe(false);
});

it('sem mudança de teste, confere só as páginas', async () => {
  expect(await fazer({ mudanca: undefined })).toMatchObject({ passou: true });
  expect(servico.feitos).toEqual(['ler / sem entrar', 'entrar 0', 'entrar 1']);
});

describe('espera o servidor de desenvolvimento, que compila no primeiro acesso', () => {
  it('a página inicial e os logins são lidos de novo até darem certo', async () => {
    servico.proximas = [new Error('o prazo de 60 s terminou.'), { vazia: true, texto: '' }, { status: 502 }];
    const [primeiro] = servico.logins;
    servico.logins[0] = new Error('o login de demonstração não foi aceito.');
    const entrar = servico.entrar.bind(servico);
    servico.entrar = async (usuario) => entrar(usuario).finally(() => (servico.logins[0] = primeiro!));
    expect(await fazer()).toMatchObject({ passou: true });
    expect(servico.feitos.slice(0, 7)).toEqual([...Array(4).fill('ler / sem entrar'), 'entrar 0', 'entrar 0', 'entrar 1']);
  });

  it('a página da mudança também, e a que ainda carregava não serve de comparação', async () => {
    const publicar = servico.publicar.bind(servico);
    servico.paginas['/'] = {};
    servico.ler = ((ler) => async (caminho: string, semEntrar?: boolean) => {
      if (caminho === '/inicio' && !servico.feitos.includes('ler /inicio')) servico.proximas = [{ status: 503 }, { texto: 'Carregando…', carregando: true }];
      return ler(caminho, semEntrar);
    })(servico.ler.bind(servico));
    servico.publicar = async (m) => { expect(servico.feitos.filter((feito) => feito === 'ler /inicio')).toHaveLength(3); return publicar(m); };
    expect(await fazer()).toMatchObject({ passou: true });
  });

  it('a que nunca para de carregar é aceita depois de algumas leituras', async () => {
    servico.paginas['/inicio'] = { carregando: true };
    expect(await fazer({ mudanca: { ...mudanca, de: '<h1>' } })).toMatchObject({ passou: true });
  });

  it('o texto novo que só aparece com a página inteira também conta como já presente', async () => {
    servico.texto = 'olá, mundo';
    servico.logins = [{}, {}];
    const entrar = servico.entrar.bind(servico);
    servico.entrar = async (usuario) => { if (usuario === 1) servico.proximas = [{ texto: 'Carregando…', carregando: true }]; return entrar(usuario); };
    await reprovar('publicar', /já aparecia/);
  });
});

describe('o desfazer precisa mostrar a página de antes', () => {
  const desfazerPara = (...paginas: Partial<Pagina>[]) => {
    servico.aoDesfazer = () => { servico.publicado = undefined; servico.proximas = paginas; return { situacao: 'desfeita' }; };
  };
  const outras = (pagina: Partial<Pagina>) => Array<Partial<Pagina>>(500).fill(pagina);

  it.each([['"Carregando…"', 'Carregando…'], ['a tela de login', 'Usuário\nSenha\nEntrar']])('não basta o texto novo sumir: %s', async (_qual, texto) => {
    desfazerPara(...outras({ texto }));
    await reprovar('desfazer', /não voltou a mostrar/);
  });

  it('espera por ela', async () => {
    desfazerPara({ texto: 'Carregando…' }, { texto: 'Entrar' }, new Error('o prazo terminou') as never);
    expect(await fazer()).toMatchObject({ passou: true });
  });

  it('quando "de" não aparece na página, vale voltar o que a publicação tirou, mesmo que outra parte mude sozinha', async () => {
    servico.texto = 'Menu\nBem-vindo\n12:01';
    servico.aoPublicar = () => (servico.publicado = 'Menu\nOlá, mundo\n12:02', { situacao: 'publicada' });
    desfazerPara({ texto: 'Menu\nCarregando…' }, { texto: 'Menu\nBem-vindo\n12:03' });
    const semTexto = { ...mudanca, de: '<h1>Bem-vindo</h1>' };
    expect(await fazer({ mudanca: semTexto })).toMatchObject({ passou: true });
    incus.instancias.delete('api-nova-x');
    desfazerPara(...outras({ texto: 'Menu\nCarregando…' }));
    await reprovar('desfazer', /não voltou a mostrar/, { mudanca: semTexto });
  });

  it('quando o texto novo contém "de", basta "de" à vista, mesmo com um relógio na mesma linha', async () => {
    const maior = { ...mudanca, de: 'Bem-vindo', para: 'Bem-vindo à prova' };
    servico.texto = 'Bem-vindo 12:01';
    servico.aoPublicar = () => (servico.publicado = 'Bem-vindo à prova 12:02', { situacao: 'publicada' });
    servico.aoDesfazer = () => { servico.publicado = undefined; servico.texto = 'Bem-vindo 12:03'; return { situacao: 'desfeita' }; };
    expect(await fazer({ mudanca: maior })).toMatchObject({ passou: true });
    incus.instancias.delete('api-nova-x');
    servico.texto = 'Bem-vindo 12:01';
    desfazerPara(...outras({ texto: 'Carregando…' }));
    await reprovar('desfazer', /não voltou a mostrar/, { mudanca: maior });
  });

  it('quando a mudança só acrescentou, a página inteira de antes precisa estar lá', async () => {
    servico.texto = 'Menu\nTabela';
    servico.aoPublicar = () => (servico.publicado = 'Menu\nOlá, mundo\nTabela', { situacao: 'publicada' });
    desfazerPara(...outras({ texto: 'Menu' }));
    const acrescimo = { ...mudanca, de: '<table>' };
    await reprovar('desfazer', /não voltou a mostrar/, { mudanca: acrescimo });
    servico.proximas = [];
    desfazerPara();
    expect(await fazer({ mudanca: acrescimo })).toMatchObject({ passou: true });
  });
});

describe('o espaço em disco', () => {
  const GIB = 2 ** 30;
  it('sem o das cópias que a prova faz, para antes de criar qualquer VM', async () => {
    incus.armazenamento.usado = 991 * GIB;
    await reprovar('espaco', /são precisos 10 GiB livres.*há 9 GiB/);
    expect(incus.chamadas.every(([operacao]) => operacao === 'query')).toBe(true);
  });

  it('pede o de cada cópia quando o armazenamento as faz inteiras', async () => {
    incus.armazenamento = { driver: 'dir', total: 1000 * GIB, usado: 971 * GIB };
    await reprovar('espaco', /são precisos 30 GiB livres.*há 29 GiB/);
  });

  it.each<[string, string, Resultado]>([
    ['falha', '/resources', falha('não autorizado')], ['sem o total', '/resources', { codigo: 0, saida: '{}', erro: '' }],
    ['perfil sem armazenamento', '/profiles/api-sala', { codigo: 0, saida: '{}', erro: '' }],
  ])('se o Incus não disser quanto há, avisa e segue: %s', async (_qual, caminho, resposta) => {
    const avisos = vi.spyOn(console, 'warn').mockImplementation(() => {});
    interceptar = (argumentos) => (argumentos[1]?.endsWith(caminho) ? resposta : undefined);
    expect(await fazer()).toMatchObject({ passou: true });
    expect(avisos).toHaveBeenCalledWith(expect.stringContaining('não foi possível conferir o espaço'), expect.any(String));
  });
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

it('não apaga a candidata que outra preparação construiu depois de esta perder a reserva', async () => {
  servico.logins[0] = { status: 500 };
  const entrar = servico.entrar.bind(servico);
  servico.entrar = async (usuario) => {
    incus.instancias.set('api-nova-x', { status: 'Running', config: { 'user.api.imagem': 'de-outra' } });
    return entrar(usuario);
  };
  expect(await fazer()).toMatchObject({ passou: false, etapa: 'paginas' });
  expect(incus.instancias.get('api-nova-x')?.config).toEqual({ 'user.api.imagem': 'de-outra' });
  expect(provas()).toEqual([]);
});

it('a candidata que sobrou de uma prova anterior sai antes de construir a nova', async () => {
  incus.instancias.set('api-nova-x', { status: 'Stopped', config: { 'user.api.imagem': 'antiga' } });
  servico.logins[0] = { status: 500 };
  await reprovar('paginas', /respondeu 500/);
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
