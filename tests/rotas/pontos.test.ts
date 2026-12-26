import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import http, { type IncomingMessage } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buffer } from 'node:stream/consumers';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { abrirBanco, type Banco } from '../../src/banco/banco.js';
import { Chat } from '../../src/chat/chat.js';
import { Conhecimento } from '../../src/conhecimento/conhecimento.js';
import { guardarImagem } from '../../src/pontos/imagens.js';
import { Pontos, type ListaDePontos } from '../../src/pontos/pontos.js';
import { Projetos } from '../../src/projetos/projetos.js';
import type { Sala } from '../../src/salas/gerente.js';
import { Salas } from '../../src/salas/salas.js';
import { criarCifra } from '../../src/seguranca/cifra.js';
import { criarServidor } from '../../src/servidor.js';
import { Sessoes } from '../../src/usuarios/sessoes.js';
import { Usuarios } from '../../src/usuarios/usuarios.js';
import { abrirSessao, criarEsquemaDeTeste, type EsquemaDeTeste } from '../apoio/banco-de-teste.js';
import { GerenteFalso, novaSala } from '../apoio/gerente-falso.js';
import { preparosParados } from '../apoio/preparos-parados.js';
import { criarRaizDeTeste, DADOS } from '../apoio/projeto-de-teste.js';
import { desfeita, mudanca, registrar, tela } from '../apoio/sala-com-pontos.js';
import { ContasFalsas } from '../apoio/servico-falso.js';

const ID = novaSala().id;
const PNG = Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), Buffer.from('imagem')]);
const MUDOU = 'A lista mudou. Confira de novo.';
const MUDOU_ANTES_DO_ENVIO = 'A lista mudou. Confira de novo antes de enviar.';
const SEM_LIGACAO = 'Sem ligação com a sala. Tente de novo em instantes.';

let esquema: EsquemaDeTeste | undefined;
let banco: Banco;
let sessoes: Sessoes;
let projetos: Projetos;
let pontos: Pontos;
let raiz: string;
let pastaDeDados: string;
let cookies: Record<'dona' | 'outra' | 'equipe', string>;
beforeAll(async () => {
  esquema = await criarEsquemaDeTeste();
  banco = await abrirBanco(esquema.url);
  sessoes = new Sessoes(banco);
  raiz = criarRaizDeTeste();
  projetos = new Projetos(banco, criarCifra(randomBytes(32)), raiz);
  pontos = new Pontos(banco, projetos);
  pastaDeDados = mkdtempSync(join(tmpdir(), 'api-pontos-'));
});
afterAll(async () => {
  await banco?.fechar();
  await esquema?.apagar();
  for (const pasta of [raiz, pastaDeDados]) rmSync(pasta, { recursive: true, force: true });
});
beforeEach(async () => {
  await banco.consultar('TRUNCATE usuarios, projetos CASCADE');
  await projetos.criar({ ...DADOS, id: 'demo', nome: 'Demonstração' });
  const criar = async (nome: string, papel: string) => {
    const [{ id }] = await banco.consultar<{ id: string }>(
      `INSERT INTO usuarios (nome, email, resumo_da_senha, papel) VALUES ($1, lower($1) || '@exemplo.com', 'x', $2) RETURNING id`, [nome, papel],
    ) as [{ id: string }];
    return { id, cookie: `plataforma_sessao=${await abrirSessao(banco, sessoes, id)}` };
  };
  const [dona, outra, equipe] = [await criar('Bia', 'cliente'), await criar('Caio', 'cliente'), await criar('Ana', 'administrador')];
  cookies = { dona: dona.cookie, outra: outra.cookie, equipe: equipe.cookie };
  await banco.consultar(`INSERT INTO salas (id, projeto_id, usuario_id, branch, teto_usd) VALUES ($1, 'demo', $2, 'main', 10)`, [ID, dona.id]);
  await pontos.receber(ID, [
    mudanca(1, 1, { telas: [tela('/clientes')] }), registrar(2, 1, { mudancas: [1], tela: '/clientes' }), registrar(3, 2), mudanca(4, 2),
  ]);
});

const encerramentos: (() => void)[] = [];
afterEach(() => {
  for (const encerrar of encerramentos.splice(0)) encerrar();
  vi.restoreAllMocks();
});

/** `ocupada`: o que se sabe do agente. `buscar`: o que falta trazer da VM. */
async function subir({ estado = 'pronta' as Sala['estado'], ocupada = (estado === 'pronta' ? false : undefined) as boolean | undefined, buscar = async () => estado === 'pronta' } = {}) {
  const chat = new Chat({ pastaDeDados, contas: new ContasFalsas(), conectar: () => { throw new Error('sem agente'); } });
  const agente = vi.spyOn(chat, 'ocupada').mockReturnValue(ocupada);
  const avisos = vi.spyOn(chat, 'avisarPontos');
  const buscarPontos = vi.fn<(salaId: string, prazoMs: number) => Promise<boolean>>(buscar);
  const usos: string[] = [];
  const gerente = new GerenteFalso([novaSala({ estado })], { host: '127.0.0.1', porta: 1 });
  const salas = new Salas({ banco, projetos, gerente, limites: { ativas: 3, total: 8 }, pastaDeDados });
  const servidor = criarServidor({
    salas, projetos, chat, pontos, buscarPontos, pastaDeDados, sessoes, usuarios: new Usuarios(banco, sessoes), conhecimento: new Conhecimento(banco, projetos),
    preparos: preparosParados(banco, projetos), usou: (id) => usos.push(id), porQueNaoGuardou: () => undefined, verificarProntidao: async () => 200,
    conferirPermissao: async () => undefined, conferirCadastro: async () => ({ problemas: [] }), pastaPublica: raiz,
    lerDemonstracao: () => { throw new Error('sem demonstração'); },
  });
  servidor.listen(0, '127.0.0.1');
  await once(servidor, 'listening');
  encerramentos.push(() => { servidor.close(); servidor.closeAllConnections(); });
  const { port } = servidor.address() as AddressInfo;
  async function pedir(metodo: string, caminho: string, corpo?: unknown, quem: keyof typeof cookies = 'dona') {
    const pedido = http.request({
      host: '127.0.0.1', port, method: metodo, path: `/_plataforma/api/${caminho}`, agent: false, headers: { cookie: cookies[quem] },
    });
    pedido.end(corpo === undefined ? '' : typeof corpo === 'string' ? corpo : JSON.stringify(corpo));
    const [resposta] = (await once(pedido, 'response')) as [IncomingMessage];
    const bytes = await buffer(resposta);
    const json = String(resposta.headers['content-type']).startsWith('application/json');
    return { status: resposta.statusCode, dados: json ? JSON.parse(bytes.toString()) : undefined, bytes, cabecalhos: resposta.headers };
  }
  const agir = async (acao: string, corpo: unknown, quem?: keyof typeof cookies) => {
    const { status, dados } = await pedir('POST', `sala/pontos/${acao}?sala=${ID}`, corpo, quem);
    return dados ? { status, ...dados } : { status };
  };
  const ler = async (quem?: keyof typeof cookies) => (await pedir('GET', `sala/pontos?sala=${ID}`, undefined, quem)).dados as ListaDePontos & { podeMexer: boolean };
  return { pedir, agir, ler, agente, avisos, buscarPontos, usos, gerente };
}

const daVez = async () => (await pontos.daSala(ID)).revisao;
const situacoes = async () => (await pontos.daSala(ID)).pontos.map(({ numero, situacao }) => [numero, situacao]);
const acoes = (revisao: number) => [
  ['incluir', { mudanca: 2, revisao }], ['editar', { numero: 1, titulo: 'Outro', revisao }], ['remover', { numero: 1, revisao }],
  ['enviar', { numeros: [1], revisao }], ['cancelar', { numero: 1 }],
] as const;
const IMAGEM = (campos = 'mudanca=1&tela=0&momento=antes') => `sala/pontos/imagem?sala=${ID}&${campos}`;

describe('quem pode', () => {
  it('outra pessoa recebe o mesmo 404 da sala que não existe, em tudo', async () => {
    const { pedir, agir } = await subir();
    await guardarImagem(pastaDeDados, ID, { mudanca: 1, tela: 0, momento: 'antes' }, PNG);
    const naoExiste = { status: 404, dados: { erro: 'Sala não encontrada.' } };
    expect(await pedir('GET', 'sala/pontos?sala=ffffffff')).toMatchObject(naoExiste);
    expect(await pedir('GET', 'sala/pontos')).toMatchObject(naoExiste);
    for (const caminho of [`sala/pontos?sala=${ID}`, IMAGEM()]) expect(await pedir('GET', caminho, undefined, 'outra')).toMatchObject(naoExiste);
    const antes = await pontos.daSala(ID);
    for (const [acao, corpo] of acoes(antes.revisao)) expect(await agir(acao, corpo, 'outra'), acao).toEqual({ status: 404, erro: 'Sala não encontrada.' });
    expect(await pontos.daSala(ID)).toEqual(antes);
  });

  it('quem abriu lê e mexe; o administrador lê a sala de outra pessoa, e não mexe', async () => {
    const { agir, ler, usos } = await subir();
    const lista = await ler();
    expect(lista).toEqual({ ...(await pontos.daSala(ID)), podeMexer: true });
    expect(await ler('equipe')).toEqual({ ...lista, podeMexer: false });
    for (const [acao, corpo] of acoes(lista.revisao)) {
      expect(await agir(acao, corpo, 'equipe'), acao).toEqual({ status: 403, erro: 'Só quem abriu a sala pode fazer isso.' });
    }
    expect(await ler()).toEqual(lista);
    expect(usos).toEqual([]);
  });
});

describe('mexer na lista', () => {
  it('inclui, edita, remove, envia e cancela; cada ação avisa as outras telas e conta como uso', async () => {
    const { agir, avisos, usos, buscarPontos } = await subir();
    expect(await agir('incluir', { mudanca: 2, revisao: await daVez() })).toEqual({ status: 204 });
    expect(await agir('editar', { numero: 3, titulo: 'Menu azul', descricao: 'O menu fica azul.', revisao: await daVez() })).toEqual({ status: 204 });
    expect((await pontos.daSala(ID)).pontos[2]).toMatchObject({ numero: 3, titulo: 'Menu azul', descricao: 'O menu fica azul.', frase: 'pedido 2' });
    expect(await agir('remover', { numero: 2, revisao: await daVez() })).toEqual({ status: 204 });
    expect(await agir('enviar', { numeros: [1, 3], revisao: await daVez() })).toEqual({ status: 204 });
    expect(await agir('cancelar', { numero: 3 })).toEqual({ status: 204 });
    expect(await situacoes()).toEqual([[1, 'na-fila'], [3, 'rascunho']]);
    expect(avisos.mock.calls).toEqual(Array(5).fill([ID]));
    expect(usos).toEqual(Array(5).fill(ID));
    expect(buscarPontos).toHaveBeenCalledTimes(2); // ao incluir e ao enviar
  });

  it('o que não serve recebe 400 com o motivo, e o da edição diz de qual campo é', async () => {
    const { agir, avisos } = await subir();
    const revisao = await daVez();
    for (const corpo of ['{', '[]', {}, { numero: 1 }, { numero: 1, revisao: '1' }]) expect((await agir('remover', corpo)).status).toBe(400);
    expect(await agir('editar', { numero: 1, titulo: 'x'.repeat(121), revisao })).toMatchObject({ status: 400, campo: 'titulo', erro: expect.stringContaining('título') });
    expect(await agir('editar', { numero: 1, titulo: 'Bom', descricao: ' ', revisao })).toMatchObject({ status: 400, campo: 'descricao', erro: expect.stringContaining('descrição') });
    expect((await agir('enviar', { numeros: [], revisao })).status).toBe(400);
    expect((await agir('editar', { numero: 1, descricao: 'x'.repeat(70_000), revisao })).status).toBe(413);
    expect(await agir('remover', { numero: 9, revisao })).toEqual({ status: 404, erro: 'Este ponto não está mais na lista.' });
    expect(avisos).not.toHaveBeenCalled();
  });

  it('com a lista de outra revisão, como a de outra aba, nada muda', async () => {
    const { agir } = await subir();
    const antiga = await daVez();
    await agir('editar', { numero: 1, titulo: 'De outra aba', revisao: antiga });
    for (const [acao, corpo] of acoes(antiga).slice(0, 4)) expect(await agir(acao, corpo), acao).toEqual({ status: 409, erro: acao === 'enviar' ? MUDOU_ANTES_DO_ENVIO : MUDOU });
    expect(await situacoes()).toEqual([[1, 'rascunho'], [2, 'rascunho']]);
  });
});

describe('com o agente', () => {
  it.each([['trabalhando', true], ['sem que se saiba, com a sala no ar', undefined]])('%s: só cancelar pode', async (_caso, ocupada) => {
    const { agir, ler, agente, buscarPontos } = await subir();
    await agir('enviar', { numeros: [1], revisao: await daVez() });
    buscarPontos.mockClear();
    agente.mockReturnValue(ocupada);
    for (const [acao, corpo] of acoes(await daVez()).slice(0, 4)) {
      expect(await agir(acao, corpo), acao).toEqual({ status: 409, erro: 'Espere o agente terminar.' });
    }
    expect(buscarPontos).not.toHaveBeenCalled();
    expect((await ler()).podeMexer).toBe(true);
    expect(await agir('cancelar', { numero: 1 })).toEqual({ status: 204 });
  });

  it('que começou durante a busca do que faltava: também espera', async () => {
    const { agir, agente, buscarPontos } = await subir();
    buscarPontos.mockImplementation(async () => { agente.mockReturnValue(true); return true; });
    expect(await agir('incluir', { mudanca: 2, revisao: await daVez() })).toEqual({ status: 409, erro: 'Espere o agente terminar.' });
  });
});

describe('o que falta na VM', () => {
  it.each([['incluir', { mudanca: 2 }], ['enviar', { numeros: [1] }]])('%s busca antes e, se algo chegou, pede para conferir de novo', async (acao, corpo) => {
    const { agir } = await subir({ buscar: async () => { await pontos.receber(ID, [desfeita(5, 1)]); return true; } });
    const revisao = await daVez();
    expect(await agir(acao, { ...corpo, revisao })).toEqual({ status: 409, erro: acao === 'enviar' ? MUDOU_ANTES_DO_ENVIO : MUDOU });
    expect(await situacoes()).toEqual([[1, 'rascunho'], [2, 'rascunho']]);
    expect(await agir(acao, { ...corpo, revisao: await daVez() })).toEqual({ status: 204 });
  });

  it.each([
    ['sem ligação', async () => false], ['com uma falha', async () => { throw new Error('detalhe técnico'); }],
  ])('%s, com a sala no ar: 503, e nada muda', async (_caso, buscar) => {
    const { agir } = await subir({ buscar });
    for (const [acao, corpo] of [['incluir', { mudanca: 2 }], ['enviar', { numeros: [1] }]] as const) {
      expect(await agir(acao, { ...corpo, revisao: await daVez() })).toEqual({ status: 503, erro: SEM_LIGACAO });
    }
    expect(await situacoes()).toEqual([[1, 'rascunho'], [2, 'rascunho']]);
  });

  it.each(['pausada', 'desligada'] as const)('com a sala %s, lê, inclui, envia e cancela com o que há', async (estado) => {
    const { agir, ler, gerente } = await subir({ estado });
    const { revisao } = await ler();
    expect(await agir('enviar', { numeros: [1, 2], revisao })).toEqual({ status: 204 });
    expect(await agir('cancelar', { numero: 2 })).toEqual({ status: 204 });
    expect(await agir('incluir', { mudanca: 2, revisao: await daVez() })).toEqual({ status: 204 });
    expect(await situacoes()).toEqual([[1, 'na-fila'], [2, 'rascunho'], [3, 'rascunho']]);
    expect(gerente.retomadas).toEqual([]);
  });

  it('a falha na sala pausada também dá 503', async () => {
    const { agir } = await subir({ estado: 'pausada', buscar: async () => { throw new Error('parando'); } });
    expect(await agir('enviar', { numeros: [1], revisao: await daVez() })).toEqual({ status: 503, erro: SEM_LIGACAO });
  });
});

describe('a imagem', () => {
  beforeEach(() => guardarImagem(pastaDeDados, ID, { mudanca: 1, tela: 0, momento: 'antes' }, PNG));

  it('sai como PNG, só para quem vê a sala, sem que o navegador adivinhe outro tipo', async () => {
    const { pedir } = await subir();
    for (const quem of ['dona', 'equipe'] as const) {
      const { status, bytes, cabecalhos } = await pedir('GET', IMAGEM(), undefined, quem);
      expect([status, bytes.equals(PNG)]).toEqual([200, true]);
      expect(cabecalhos).toMatchObject({ 'content-type': 'image/png', 'x-content-type-options': 'nosniff', 'cache-control': 'private', 'content-length': String(PNG.length) });
    }
  });

  it('a que não foi guardada dá 404, e o pedido malformado, 400', async () => {
    const { pedir } = await subir();
    expect((await pedir('GET', IMAGEM('mudanca=1&tela=0&momento=depois'))).status).toBe(404);
    for (const campos of ['', 'mudanca=1&tela=3&momento=antes', 'mudanca=1&tela=&momento=antes', 'mudanca=../1&tela=0&momento=antes', 'mudanca=1&tela=0&momento=x', 'mudanca=1e0&tela=0&momento=antes']) {
      expect((await pedir('GET', IMAGEM(campos))).status, campos).toBe(400);
    }
  });

  it('a de sala encerrada, só para o administrador', async () => {
    const { pedir } = await subir();
    await banco.consultar('UPDATE salas SET encerrada_em = now()');
    expect((await pedir('GET', IMAGEM())).status).toBe(404);
    expect((await pedir('GET', IMAGEM(), undefined, 'equipe')).status).toBe(200);
    expect((await pedir('GET', IMAGEM().replace(ID, 'ffffffff'), undefined, 'equipe')).status).toBe(404);
  });
});

it('a lista de salas diz quantos pontos não foram enviados, na tela inicial e na administração', async () => {
  const { pedir, agir } = await subir();
  const quantos = async () => {
    const [daBia] = (await pedir('GET', 'salas')).dados.salas;
    const { pendentes, foraDaLista } = (await pedir('GET', 'admin/salas', undefined, 'equipe')).dados.abertas[0].pontos;
    return [[daBia.pontosPendentes, daBia.mudancasForaDaLista], [pendentes, foraDaLista]];
  };
  expect(await quantos()).toEqual([[2, 1], [2, 1]]);
  await agir('incluir', { mudanca: 2, revisao: await daVez() });
  await agir('enviar', { numeros: [1, 2, 3], revisao: await daVez() });
  expect(await quantos()).toEqual([[undefined, undefined], [0, 0]]);
});
