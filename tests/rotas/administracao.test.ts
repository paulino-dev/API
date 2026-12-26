import { randomBytes, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import http, { type IncomingMessage } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buffer } from 'node:stream/consumers';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { abrirBanco, type Banco } from '../../src/banco/banco.js';
import { Chat } from '../../src/chat/chat.js';
import { ClienteDoAgente } from '../../src/chat/cliente-do-agente.js';
import { Conhecimento } from '../../src/conhecimento/conhecimento.js';
import { LimiteDeTentativas } from '../../src/limite-de-tentativas.js';
import { criarPortao } from '../../src/portao/portao.js';
import { Pontos } from '../../src/pontos/pontos.js';
import { Projetos } from '../../src/projetos/projetos.js';
import { ROTAS_DA_ADMINISTRACAO } from '../../src/rotas/administracao.js';
import type { Sala } from '../../src/salas/gerente.js';
import { Salas } from '../../src/salas/salas.js';
import { criarCifra } from '../../src/seguranca/cifra.js';
import { criarServidor, type DependenciasDoServidor } from '../../src/servidor.js';
import { Sessoes } from '../../src/usuarios/sessoes.js';
import { Usuarios, type Usuario } from '../../src/usuarios/usuarios.js';
import { abrirSessao, criarEsquemaDeTeste, type EsquemaDeTeste } from '../apoio/banco-de-teste.js';
import { GerenteFalso, novaSala } from '../apoio/gerente-falso.js';
import { preparosParados } from '../apoio/preparos-parados.js';
import { CHAVES, criarRaizDeTeste, DADOS } from '../apoio/projeto-de-teste.js';
import { AJUSTE, TELA_E_API } from '../apoio/receitas-de-exemplo.js';
import { commit, desfeita, mudanca, registrar, tela } from '../apoio/sala-com-pontos.js';
import { ContasFalsas, ConversaFalsa, pedido, subirServico, TOKEN } from '../apoio/servico-falso.js';

vi.setConfig({ testTimeout: 30_000, hookTimeout: 30_000 }); // conferir uma senha custa caro de propósito

const SENHA = 'senha inventada da ana';
const [A, B] = ['aaaaaaa1', 'bbbbbbb2'];
const ANOTACAO = '11111111-1111-4111-8111-111111111111';
const ADMIN = '/_plataforma/api/admin';
const NAO_ENCONTRADO = { status: 404, dados: { erro: 'Não encontrado.' } };

let raiz: string;
let esquema: EsquemaDeTeste | undefined;
let banco: Banco;
let sessoes: Sessoes;
let usuarios: Usuarios;
let projetos: Projetos;
let resumoDaAna: string;
let ana: Usuario; // administradora
let bia: Usuario; // cliente
let cookieDaAna: string;
let cookieDaBia: string;
beforeAll(async () => {
  raiz = criarRaizDeTeste();
  mkdirSync(join(raiz, 'public'));
  for (const nome of ['inicio.html', 'admin.html', 'admin.js', 'admin-estado.js', 'admin-conhecimento.js', 'admin-pontos.js', 'admin-preparo.js', 'admin-segredos.js', 'cabecalho.js']) writeFileSync(join(raiz, 'public', nome), nome);
  esquema = await criarEsquemaDeTeste();
  banco = await abrirBanco(esquema.url);
  sessoes = new Sessoes(banco);
  usuarios = new Usuarios(banco, sessoes);
  projetos = new Projetos(banco, criarCifra(randomBytes(32)), raiz);
  const { id } = await usuarios.criar({ nome: 'x', email: 'x@exemplo.com', senha: SENHA, papel: 'cliente' });
  [{ resumo: resumoDaAna }] = await banco.consultar<{ resumo: string }>(
    'SELECT resumo_da_senha AS resumo FROM usuarios WHERE id = $1', [id]) as [{ resumo: string }];
});
afterAll(async () => {
  await banco?.fechar();
  await esquema?.apagar();
  rmSync(raiz, { recursive: true, force: true });
});
const novoCookie = async (id: string) => `plataforma_sessao=${await abrirSessao(banco, sessoes, id)}`;
beforeEach(async () => {
  await banco.consultar('TRUNCATE usuarios, projetos CASCADE');
  await projetos.criar({ ...DADOS, ...CHAVES, id: 'demo', nome: 'Demonstração' });
  [ana, bia] = [await criarUsuario('Ana', 'administrador'), await criarUsuario('Bia', 'cliente')];
  await projetos.vincular('demo', bia.id);
  [cookieDaAna, cookieDaBia] = [await novoCookie(ana.id), await novoCookie(bia.id)];
});

/** Sem calcular o resumo da senha, que custa caro: o de todos é o de `SENHA`. */
async function criarUsuario(nome: string, papel: Usuario['papel']): Promise<Usuario> {
  const [usuario] = await banco.consultar<Usuario>(
    `INSERT INTO usuarios (nome, email, resumo_da_senha, papel) VALUES ($1, lower($1) || '@exemplo.com', $2, $3)
     RETURNING id, nome, email, papel, ativo`, [nome, resumoDaAna, papel],
  );
  return usuario!;
}

const encerramentos: (() => void)[] = [];
afterEach(() => {
  for (const encerrar of encerramentos.splice(0).reverse()) encerrar();
  vi.restoreAllMocks();
});

async function subir(gerente = new GerenteFalso(), outras: Partial<DependenciasDoServidor> = {}, donoId = bia.id) {
  for (const sala of gerente.salas) await gravar(sala, donoId);
  const pastaDeDados = mkdtempSync(join(raiz, 'dados-'));
  const salas = new Salas({ banco, projetos, gerente, limites: { ativas: 3, total: 8 }, pastaDeDados });
  const servidor = criarServidor({
    salas, projetos, pontos: new Pontos(banco, projetos), buscarPontos: async () => false, pastaDeDados, usuarios, conhecimento: new Conhecimento(banco, projetos), preparos: preparosParados(banco, projetos), sessoes, usou: () => {}, porQueNaoGuardou: () => undefined, verificarProntidao: async () => 200,
    conferirPermissao: async () => undefined, conferirCadastro: async () => ({ problemas: [] }),
    lerDemonstracao: () => { throw new Error('sem demonstração'); }, pastaPublica: join(raiz, 'public'),
    chat: new Chat({ pastaDeDados, contas: new ContasFalsas(), conectar: () => { throw new Error('sem agente'); } }), ...outras,
  });
  servidor.listen(0, '127.0.0.1');
  await once(servidor, 'listening');
  encerramentos.push(() => { servidor.close(); servidor.closeAllConnections(); });
  const { port } = servidor.address() as AddressInfo;
  /** O caminho é o que vem depois de `api/admin/`, a não ser que comece por uma barra. */
  async function pedir(method: string, caminho: string, dados?: unknown, headers: http.OutgoingHttpHeaders = {}) {
    const corpo = dados === undefined ? '' : typeof dados === 'string' ? dados : JSON.stringify(dados);
    const pedidoHttp = http.request({
      host: '127.0.0.1', port, method, path: caminho.startsWith('/') ? caminho : `${ADMIN}/${caminho}`, agent: false,
      headers: { cookie: cookieDaAna, 'content-length': Buffer.byteLength(corpo), ...headers },
    });
    pedidoHttp.end(corpo);
    const [resposta] = (await once(pedidoHttp, 'response')) as [IncomingMessage];
    const texto = (await buffer(resposta)).toString();
    const json = String(resposta.headers['content-type']).startsWith('application/json');
    return { status: resposta.statusCode, dados: json ? JSON.parse(texto) : texto, cabecalhos: resposta.headers };
  }
  return { pedir, salas, pastaDeDados, port };
}

async function gravar({ id, projetoId, branch }: Pick<Sala, 'id' | 'projetoId' | 'branch'>, donoId = bia.id, gastoUsd = '0') {
  await banco.consultar(
    'INSERT INTO salas (id, projeto_id, usuario_id, branch, teto_usd, gasto_usd) VALUES ($1, $2, $3, $4, 10, $5)',
    [id, projetoId, donoId, branch, gastoUsd],
  );
}
const semCabecalhos = ({ status, dados }: { status?: number; dados: unknown }) => ({ status, dados });
const comErro = (status: number, erro: unknown, campo?: string) => ({ status, dados: { erro, ...(campo && { campo }) } });

describe('acesso', () => {
  // Da própria lista: uma rota nova entra aqui sozinha.
  const rotas = Object.entries(ROTAS_DA_ADMINISTRACAO).flatMap(([padrao, metodos]) => (
    Object.keys(metodos).map((metodo) => [metodo, padrao] as const)
  ));
  const preencher = (padrao: string) => padrao.replace(':projeto', 'demo').replace(':usuario', bia.id).replace(':sala', A).replace(':anotacao', ANOTACAO).replace(':numero', '1');

  it('a lista tem as rotas do plano', () => {
    expect(rotas.map((rota) => rota.join(' ')).sort()).toEqual([
      'DELETE conhecimento/:anotacao', 'DELETE projetos/:projeto/clientes/:usuario', 'GET conhecimento', 'GET projetos', 'GET projetos/:projeto/ajuste', 'GET salas', 'GET salas/:sala/conversa', 'GET salas/:sala/pontos', 'GET usuarios',
      'PATCH conhecimento/:anotacao', 'PATCH projetos/:projeto', 'PATCH salas/:sala', 'PATCH usuarios/:usuario',
      'POST conhecimento/:anotacao/liberar', 'POST conhecimento/:anotacao/proposta', 'POST projetos',
      'POST projetos/:projeto/preparo', 'POST projetos/:projeto/preparo/cancelar', 'POST projetos/:projeto/preparo/resposta', 'POST salas/:sala/pontos/:numero/retirada', 'POST usuarios',
      'PUT projetos/:projeto/clientes/:usuario',
    ]);
  });

  it.each(rotas)('%s %s: 404 de endereço inexistente ao cliente, 401 ao visitante, 403 a outra origem, e nada muda', async (metodo, padrao) => {
    const { pedir } = await subir(new GerenteFalso([novaSala({ id: A })]));
    await banco.consultar(
      `INSERT INTO conhecimento_tecnico (id, projeto_id, tipo, assunto, tecnologias, funcionou, sala_id, branch, commit, proposta)
       VALUES ($1, 'demo', 'dica', 'a', '[{"nome":"Node"}]', 'x', $2, 'main', 'c', '{}')`, [ANOTACAO, A]);
    await new Pontos(banco, projetos).receber(A, [registrar(1, 1)]);
    await banco.consultar(`UPDATE pontos SET estado = 'na-fila'`);
    const tudo = async () => JSON.stringify([
      await banco.consultar('SELECT * FROM pontos'),
      await banco.consultar('SELECT * FROM conhecimento_tecnico'),
      await banco.consultar('SELECT * FROM usuarios ORDER BY id'), await banco.consultar('SELECT * FROM projetos'),
      await banco.consultar('SELECT * FROM clientes_do_projeto'), await banco.consultar('SELECT * FROM preparos'), await banco.consultar('SELECT id, teto_usd FROM salas'),
    ]);
    const antes = await tudo();
    const corpo = metodo === 'GET' ? undefined : { nome: 'Invadido', ativo: false, tetoUsd: 99, funcionou: 'invadido', aceitar: false, revisao: 1 };
    const caminho = preencher(padrao);
    const doCliente = await pedir(metodo, caminho, corpo, { cookie: cookieDaBia });
    const inexistente = await pedir(metodo, '/_plataforma/api/nao-existe', corpo, { cookie: cookieDaBia });
    expect(semCabecalhos(doCliente)).toEqual(NAO_ENCONTRADO);
    delete doCliente.cabecalhos.date;
    delete inexistente.cabecalhos.date;
    expect(doCliente).toEqual(inexistente);
    // Nem o método errado diz que o endereço existe, e nem de outro site.
    expect(semCabecalhos(await pedir('OPTIONS', caminho, undefined, { cookie: cookieDaBia }))).toEqual(NAO_ENCONTRADO);
    expect(semCabecalhos(await pedir(metodo, caminho, corpo, { cookie: cookieDaBia, 'sec-fetch-site': 'cross-site' }))).toEqual(NAO_ENCONTRADO);
    expect((await pedir(metodo, caminho, corpo, { cookie: '' })).status).toBe(401);
    if (metodo !== 'GET') expect((await pedir(metodo, caminho, corpo, { 'sec-fetch-site': 'same-site' })).status).toBe(403);
    expect(await tudo()).toBe(antes);
  });

  it('a página e o que ela carrega: o cliente recebe o mesmo 404, também com o endereço disfarçado, e o visitante vai à entrada', async () => {
    const { pedir } = await subir();
    for (const nome of ['admin.html', 'admin.js', 'admin-estado.js', 'admin-conhecimento.js', 'admin-pontos.js', 'admin-preparo.js', 'admin-segredos.js', '%61dmin.html', 'admin%2ehtml']) {
      expect(semCabecalhos(await pedir('GET', `/_plataforma/${nome}`, undefined, { cookie: cookieDaBia })), nome).toEqual(NAO_ENCONTRADO);
      expect((await pedir('GET', `/_plataforma/${nome}`)).status, nome).toBe(200);
    }
    const visitante = await pedir('GET', '/_plataforma/admin.html?aba=salas', undefined, { cookie: '', accept: 'text/html' });
    expect([visitante.status, visitante.cabecalhos.location]).toEqual([
      302, `/_plataforma/entrar.html?volta=${encodeURIComponent('/_plataforma/admin.html?aba=salas')}`,
    ]);
    expect((await pedir('GET', '/_plataforma/cabecalho.js', undefined, { cookie: cookieDaBia })).status).toBe(200);
  });

  it('ao administrador, o que não existe é 404, e o método errado, 405', async () => {
    const { pedir } = await subir();
    for (const caminho of ['nada', 'projetos/demo/clientes', 'usuarios/a/b', '__proto__', 'constructor']) {
      expect(semCabecalhos(await pedir('GET', caminho)), caminho).toEqual(NAO_ENCONTRADO);
    }
    const errado = await pedir('DELETE', 'projetos');
    expect([errado.status, errado.cabecalhos.allow]).toEqual([405, 'GET, HEAD, POST']);
  });

  it.each([['malformado', '{'], ['que não é objeto', '[]'], ['vazio', '']])('corpo %s: 400', async (_caso, corpo) => {
    const { pedir } = await subir();
    expect(semCabecalhos(await pedir('POST', 'usuarios', corpo))).toEqual(comErro(400, 'O pedido é inválido.'));
  });

  describe('preparo', () => {
    const doProjeto = async (pedir: Awaited<ReturnType<typeof subir>>['pedir'], id = 'demo') => (
      (await pedir('GET', 'projetos')).dados.projetos.find((projeto: { id: string }) => projeto.id === id));

    it('cadastrar põe na fila; o que já existia, o alterado e o inativo, não', async () => {
      const { receita: _, ...novo } = { ...DADOS, ...CHAVES, id: 'novo', nome: 'Novo' };
      const { pedir } = await subir();
      expect(await doProjeto(pedir)).not.toHaveProperty('preparo');
      expect(semCabecalhos(await pedir('POST', 'projetos', novo))).toEqual({ status: 201, dados: { id: 'novo' } });
      expect(await doProjeto(pedir, 'novo')).toMatchObject({ gastoUsd: 0, gastoDoPreparoUsd: 0, preparo: { tipo: 'completo', estado: 'na-fila', posicaoNaFila: 1, tetoUsd: 10 } });
      await pedir('PATCH', 'projetos/demo', { nome: 'Outro nome' });
      expect(await doProjeto(pedir)).not.toHaveProperty('preparo');
      await pedir('POST', 'projetos', { ...novo, id: 'parado', ativo: false });
      expect(await doProjeto(pedir, 'parado')).not.toHaveProperty('preparo');
    });

    it('sem as chaves, o projeto é salvo, e um aviso diz por que o preparo não começou', async () => {
      const { pedir } = await subir();
      const { status, dados } = await pedir('POST', 'projetos', { ...DADOS, id: 'novo' });
      expect(status).toBe(201);
      expect(dados.avisos).toEqual([expect.stringMatching(/preparo não começou.*chave do GitHub/)]);
    });

    it('pede, responde e cancela; o que não cabe é recusado com o motivo', async () => {
      const { pedir } = await subir();
      const pedido = await pedir('POST', 'projetos/demo/preparo', {});
      expect(pedido).toMatchObject({ status: 202, dados: { id: expect.stringMatching(/^[0-9a-f]{8}$/) } });
      const AQUAL = { preparo: pedido.dados.id, pergunta: 'Qual?' };
      expect((await pedir('POST', 'projetos/demo/preparo', { tipo: 'completo' })).dados).toEqual(pedido.dados);
      expect((await pedir('POST', 'projetos/demo/preparo', { tipo: 'x' })).status).toBe(400);
      expect((await pedir('POST', 'projetos/nada/preparo', {})).status).toBe(404);
      expect((await pedir('POST', 'projetos/demo/preparo/resposta', { ...AQUAL, texto: 'oi' })).status).toBe(409);
      await banco.consultar(`UPDATE preparos SET estado = 'aguardando', pergunta = 'Qual?', perguntado_em = now()`);
      expect((await doProjeto(pedir)).preparo).toMatchObject({ estado: 'aguardando', pergunta: 'Qual?', venceEm: expect.any(String) });
      const recusada = await pedir('POST', 'projetos/demo/preparo/resposta', { ...AQUAL, texto: CHAVES.anthropic });
      expect(recusada).toMatchObject({ status: 400, dados: { campo: 'texto', erro: expect.stringContaining('Segredos de teste') } });
      expect(await pedir('POST', 'projetos/demo/preparo/resposta', { ...AQUAL, pergunta: 'E o banco?', texto: 'A de vendas.' })).toMatchObject({ status: 409, dados: { campo: 'texto', erro: expect.stringContaining('mudou') } });
      expect(await pedir('POST', 'projetos/demo/preparo/resposta', { texto: 'A de vendas.' })).toMatchObject({ status: 409, dados: { erro: expect.stringContaining('recarregue') } });
      expect((await pedir('POST', 'projetos/demo/preparo/resposta', { ...AQUAL, texto: 'A de vendas.' })).status).toBe(204);
      expect((await doProjeto(pedir)).preparo).toMatchObject({ estado: 'na-fila' });
      expect(JSON.stringify((await doProjeto(pedir)).preparo)).not.toContain('A de vendas.');
      expect((await pedir('POST', 'projetos/demo/preparo/cancelar', {})).status).toBe(204);
      expect((await pedir('POST', 'projetos/demo/preparo/cancelar', {})).status).toBe(409);
      expect((await doProjeto(pedir)).preparo).toMatchObject({ estado: 'interrompido' });
    });

    it('o estudo precisa de uma imagem pronta', async () => {
      const gerente = new GerenteFalso();
      const { pedir } = await subir(gerente);
      expect((await pedir('POST', 'projetos/demo/preparo', { tipo: 'estudo' })).status).toBe(202);
      await pedir('POST', 'projetos/demo/preparo/cancelar', {});
      const panorama = gerente.panorama.bind(gerente);
      gerente.panorama = (salas) => ({ ...panorama(salas), imagens: [] });
      const { pedir: semImagem } = await subir(gerente);
      expect(await semImagem('POST', 'projetos/demo/preparo', { tipo: 'estudo' })).toMatchObject({ status: 409, dados: { erro: expect.stringMatching(/Prepare-o/) } });
    });

    it('diz que receita está em uso e se há conhecimento do produto, e entrega o ajuste só quando ele é pedido', async () => {
      const { pedir } = await subir(new GerenteFalso([novaSala({ id: A })]));
      const { receita: _, dadosFicticios: _d, ...semReceita } = { ...DADOS, ...CHAVES, id: 'novo', nome: 'Novo' };
      await pedir('POST', 'projetos', semReceita);
      expect(await doProjeto(pedir, 'novo')).toMatchObject({ receitaEmUso: null, comConhecimento: false });
      expect(semCabecalhos(await pedir('GET', 'projetos/demo/ajuste'))).toEqual({ status: 200, dados: { ajuste: '' } });
      await projetos.guardarReceita('novo', { ...TELA_E_API, ajuste: AJUSTE });
      await new Conhecimento(banco, projetos).receber({ projetoId: 'demo', salaId: A, branch: 'main', commit: 'c1' }, [{ n: 1, sobre: 'produto', assunto: 'Pedidos', texto: 'Lista.' }]);
      expect(await doProjeto(pedir, 'novo')).toMatchObject({ receitaEmUso: { origem: 'preparo', comAjuste: true }, comConhecimento: false });
      expect(await doProjeto(pedir)).toMatchObject({ comConhecimento: true });
      expect(JSON.stringify(await doProjeto(pedir, 'novo'))).not.toContain('diff --git');
      expect((await pedir('GET', 'projetos/novo/ajuste')).dados).toEqual({ ajuste: AJUSTE });
      expect((await pedir('GET', 'projetos/nada/ajuste')).status).toBe(404);
    });

    it('desativar o projeto cancela o preparo', async () => {
      const { pedir } = await subir();
      await pedir('POST', 'projetos/demo/preparo', {});
      expect((await pedir('PATCH', 'projetos/demo', { ativo: false })).status).toBe(204);
      expect((await doProjeto(pedir)).preparo).toMatchObject({ estado: 'interrompido' });
    });
  });

  it('corpo grande demais: 413', async () => {
    const { pedir } = await subir();
    expect((await pedir('POST', 'usuarios', { nome: 'x'.repeat(300_000) })).status).toBe(413);
  });

  it('quem perde o acesso com o pedido a caminho não é mais atendido', async () => {
    const { port } = await subir();
    const caio = await criarUsuario('Caio', 'administrador');
    const cookie = await novoCookie(caio.id);
    const obter = vi.spyOn(sessoes, 'obter');
    const pedidoHttp = http.request({ host: '127.0.0.1', port, method: 'POST', path: `${ADMIN}/usuarios`, agent: false, headers: { cookie } });
    pedidoHttp.write('{"nome":"Tardio",');
    await vi.waitFor(() => expect(obter.mock.settledResults[0]?.type).toBe('fulfilled'), 10_000);
    await usuarios.alterar(caio.id, { ativo: false });
    pedidoHttp.end(`"email":"tardio@exemplo.com","senha":"${SENHA}","papel":"administrador"}`);
    const [resposta] = (await once(pedidoHttp, 'response')) as [IncomingMessage];
    expect(resposta.statusCode).toBe(401);
    expect((await usuarios.listar()).map(({ nome }) => nome)).not.toContain('Tardio');
  });
});

describe('projetos', () => {
  const NOVO = { ...DADOS, id: 'novo', nome: '<b>Novo</b>', ...CHAVES };

  it('cadastra e lista, com o final das chaves e nunca elas', async () => {
    const { pedir } = await subir();
    const criado = await pedir('POST', 'projetos', NOVO);
    expect(semCabecalhos(criado)).toEqual({ status: 201, dados: { id: 'novo' } });
    const lista = await pedir('GET', 'projetos');
    expect(lista.dados.projetos.find(({ id }: { id: string }) => id === 'novo')).toEqual({
      ...DADOS, id: 'novo', nome: '<b>Novo</b>', ativo: true, chaves: { github: '…ab12', anthropic: '…cd34' }, segredosDeTeste: [], gastoUsd: 0, imagemBase: 'ausente',
      gastoDoPreparoUsd: 0, preparo: expect.objectContaining({ estado: 'na-fila' }), receitaEmUso: { origem: 'arquivo', comAjuste: false }, comConhecimento: false,
    });
    expect(lista.dados.opcoes).toEqual({
      receitas: ['receitas/incompleta.json', 'receitas/loja.json', 'receitas/sem-dados.json'], modelos: ['claude-opus-5-6', 'claude-haiku-5-5'],
      preparo: { tetoUsd: 10, horas: 2, provas: 3 },
    });
    for (const chave of Object.values(CHAVES)) expect(JSON.stringify([criado, lista])).not.toContain(chave);
  });

  it('cadastrar e editar conferem o que a chave do GitHub pode fazer, e a lista já traz', async () => {
    const conferirPermissao = vi.fn(async (id: string) => (await projetos.conferirPermissao(id, async () => 'so-le')).agora);
    const { pedir } = await subir(undefined, { conferirPermissao });
    await pedir('POST', 'projetos', NOVO);
    await pedir('PATCH', 'projetos/demo', { github: 'ghp_outra' });
    expect(conferirPermissao.mock.calls).toEqual([['novo', undefined], ['demo', undefined]]);
    const { dados } = await pedir('GET', 'projetos');
    expect(dados.projetos.map((projeto: { permissaoDoGithub: string }) => projeto.permissaoDoGithub)).toEqual(['so-le', 'so-le']);
    expect((await pedir('PATCH', 'projetos/demo', { modelo: 'inventado' })).status).toBe(400);
    expect(conferirPermissao).toHaveBeenCalledTimes(2);
  });

  it('a lista traz se a chave cria issues e se o repositório é público', async () => {
    const { pedir } = await subir(undefined, {
      conferirPermissao: (id) => projetos.conferirIssues(id, async () => ({ permissao: 'nao-cria', publico: true })),
    });
    await pedir('PATCH', 'projetos/demo', { github: 'ghp_outra' });
    expect((await pedir('GET', 'projetos')).dados.projetos).toMatchObject([{ permissaoDeIssues: 'nao-cria', repositorioPublico: true }]);
  });

  it('antes de salvar, confere o que mudou; o que impede volta com cada campo, e nada é salvo', async () => {
    const problemas = [
      { campo: 'github', erro: 'O GitHub não aceitou esta chave.', impede: true }, { campo: 'anthropic', erro: 'Recusada.', impede: true },
      { campo: 'branch', erro: 'Não foi possível conferir a branch agora.', impede: false },
    ] as const;
    const conferirCadastro = vi.fn(async () => ({ problemas: [...problemas] }));
    const conferirPermissao = vi.fn(async () => undefined);
    const { pedir } = await subir(undefined, { conferirCadastro, conferirPermissao });
    const recusado = { status: 400, dados: {
      erro: 'O GitHub não aceitou esta chave.', campo: 'github',
      problemas: [{ campo: 'github', erro: 'O GitHub não aceitou esta chave.' }, { campo: 'anthropic', erro: 'Recusada.' }],
    } };
    expect(semCabecalhos(await pedir('POST', 'projetos', NOVO))).toEqual(recusado);
    expect(semCabecalhos(await pedir('PATCH', 'projetos/demo', { anthropic: 'sk-ant-outra', nome: 'Outro' }))).toEqual(recusado);
    expect(conferirCadastro.mock.calls).toEqual([
      [{ repositorio: DADOS.repositorio, branch: 'main', mudou: ['repositorio', 'branch', 'github', 'anthropic'] }, CHAVES],
      [{ repositorio: DADOS.repositorio, branch: 'main', mudou: ['anthropic'] }, { anthropic: 'sk-ant-outra' }],
    ]);
    expect((await projetos.listar()).map(({ nome }) => nome)).toEqual(['Demonstração']);
    expect(await projetos.chaves('demo')).toEqual(CHAVES);
    expect(conferirPermissao).not.toHaveBeenCalled();
  });

  it('o que não pôde ser conferido não impede, e volta como aviso', async () => {
    const erro = 'Não foi possível conferir a branch agora.';
    const { pedir } = await subir(undefined, { conferirCadastro: async () => ({ problemas: [{ campo: 'branch', erro, impede: false }] }) });
    expect(semCabecalhos(await pedir('POST', 'projetos', NOVO))).toEqual({ status: 201, dados: { id: 'novo', avisos: [erro] } });
    expect(semCabecalhos(await pedir('PATCH', 'projetos/demo', { branch: 'outra' }))).toEqual({ status: 200, dados: { avisos: [erro] } });
    expect((await projetos.obter('demo'))!.branch).toBe('outra');
  });

  it('a chave no campo da outra é recusada sem nenhuma conferência, ao criar e ao editar', async () => {
    const conferirCadastro = vi.fn(async () => ({ problemas: [] }));
    const { pedir } = await subir(undefined, { conferirCadastro });
    const trocada = comErro(400, 'Esta é uma chave da Anthropic. Cole aqui a do GitHub.', 'github');
    expect(semCabecalhos(await pedir('POST', 'projetos', { ...NOVO, github: CHAVES.anthropic }))).toEqual(trocada);
    expect(semCabecalhos(await pedir('PATCH', 'projetos/demo', { github: CHAVES.anthropic }))).toEqual(trocada);
    const asDuas = { github: CHAVES.anthropic, anthropic: CHAVES.github };
    for (const [metodo, caminho, dados] of [['POST', 'projetos', { ...NOVO, ...asDuas }], ['PATCH', 'projetos/demo', asDuas]] as const) {
      const { status, dados: { problemas } } = await pedir(metodo, caminho, dados);
      expect([status, problemas.map(({ campo }: { campo: string }) => campo)]).toEqual([400, ['github', 'anthropic']]);
    }
    expect((await pedir('PATCH', 'projetos/demo', { segredosDeTeste: { minusculo: 'x' } })).status).toBe(400);
    expect(conferirCadastro).not.toHaveBeenCalled();
  });

  it('o que o GitHub já respondeu ao conferir não é perguntado de novo depois de salvar', async () => {
    const acesso = { repositorio: DADOS.repositorio, chave: 'ghp_outra', permissao: 'grava' as const };
    const conferirPermissao = vi.fn(async () => undefined);
    const { pedir } = await subir(undefined, { conferirCadastro: async () => ({ problemas: [], acesso }), conferirPermissao });
    await pedir('PATCH', 'projetos/demo', { github: 'ghp_outra' });
    await pedir('POST', 'projetos', NOVO);
    expect(conferirPermissao.mock.calls).toEqual([['demo', acesso], ['novo', acesso]]);
  });

  it('dos segredos de teste, só os nomes voltam; 20 de 4 KB cabem no pedido', async () => {
    const { pedir } = await subir();
    const segredosDeTeste = Object.fromEntries(Array.from({ length: 20 }, (_, i) => [`A${i}`, '"inventado'.repeat(409)]));
    const criado = await pedir('POST', 'projetos', { ...NOVO, segredosDeTeste });
    expect(criado.status).toBe(201);
    expect((await pedir('PATCH', 'projetos/novo', { segredosDeTeste: { A0: null, A1: '' } })).status).toBe(204);
    const recusado = await pedir('PATCH', 'projetos/novo', { segredosDeTeste: { minusculo: 'inventado' } });
    expect(semCabecalhos(recusado)).toEqual(comErro(400, expect.any(String), 'segredosDeTeste'));
    const lista = await pedir('GET', 'projetos');
    expect(lista.dados.projetos.find(({ id }: { id: string }) => id === 'novo').segredosDeTeste).toHaveLength(19);
    expect(JSON.stringify([criado, recusado, lista])).not.toContain('inventado');
  });

  it('trocar o segredo que não podia ser lido volta com o aviso de que o antigo não é procurado', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const { pedir } = await subir();
    await banco.consultar(`UPDATE projetos SET segredos_de_teste = '{"A": "estragado"}' WHERE id = 'demo'`);
    const { status, dados } = await pedir('PATCH', 'projetos/demo', { segredosDeTeste: { A: 'valor-novo-123' } });
    expect([status, dados]).toEqual([200, { avisos: [expect.stringContaining('O valor antigo de A')] }]);
  });

  it('salvar sem mudar nada confere a chave de novo', async () => {
    const conferirPermissao = vi.fn(async () => undefined);
    const { pedir } = await subir(undefined, { conferirPermissao });
    expect((await pedir('PATCH', 'projetos/demo', {})).status).toBe(204);
    expect(conferirPermissao).toHaveBeenCalledTimes(1);
  });

  it('o GitHub que demora não segura quem salvou', async () => {
    const { pedir } = await subir(undefined, { conferirPermissao: () => new Promise(() => {}) });
    const inicio = performance.now();
    expect((await pedir('PATCH', 'projetos/demo', { nome: 'Outro' })).status).toBe(204);
    expect(performance.now() - inicio).toBeLessThan(8000);
  }, 20_000);

  it('a chave curta não é revelada pelo final', async () => {
    const { pedir } = await subir();
    await pedir('PATCH', 'projetos/demo', { anthropic: 'curta-1234' });
    const { dados } = await pedir('GET', 'projetos');
    expect(dados.projetos[0].chaves).toEqual({ github: '…ab12', anthropic: '…' });
  });

  it('o que está errado é dito com o campo, sem repetir a chave na resposta nem no console', async () => {
    const registros = (['log', 'warn', 'error'] as const).map((nome) => vi.spyOn(console, nome).mockImplementation(() => {}));
    const { pedir } = await subir();
    const recusas = [
      ['POST', 'projetos', { ...NOVO, id: 'demo' }, 'id'], ['POST', 'projetos', {}, 'id'],
      ['POST', 'projetos', { ...NOVO, modelo: 'inventado' }, 'modelo'],
      ['PATCH', 'projetos/demo', { github: 'segredo inventado' }, 'github'], ['PATCH', 'projetos/demo', { tetoPorSalaUsd: '20' }, 'tetoPorSalaUsd'],
      ['PATCH', 'projetos/demo', { receita: 'receitas/nada.json' }, 'receita'],
    ] as const;
    for (const [metodo, caminho, dados, campo] of recusas) {
      const resposta = await pedir(metodo, caminho, dados);
      expect(semCabecalhos(resposta), campo).toEqual(comErro(400, expect.any(String), campo));
      expect(JSON.stringify(resposta)).not.toContain('segredo inventado');
    }
    expect(JSON.stringify(registros.map(({ mock }) => mock.calls))).not.toMatch(/segredo inventado|chave-falsa/);
    expect(semCabecalhos(await pedir('PATCH', 'projetos/nada', { nome: 'X' }))).toEqual(comErro(404, 'Projeto não encontrado.'));
  });

  it('chave vazia mantém a atual; mudar o repositório exige a do GitHub de novo', async () => {
    const { pedir } = await subir();
    expect((await pedir('PATCH', 'projetos/demo', { nome: 'Outro nome', github: '', anthropic: '', repositorio: DADOS.repositorio })).status).toBe(204);
    expect(await projetos.chaves('demo')).toEqual(CHAVES);
    const repositorio = 'https://github.com/outro/loja.git';
    for (const github of [undefined, '', '  ']) {
      expect(semCabecalhos(await pedir('PATCH', 'projetos/demo', { repositorio, github })))
        .toEqual(comErro(400, 'Você mudou o repositório: informe de novo a chave do GitHub.', 'github'));
    }
    expect((await projetos.obter('demo'))!.repositorio).toBe(DADOS.repositorio);
    expect((await pedir('PATCH', 'projetos/demo', { repositorio, github: 'ghp_outra-chave-falsa-ef56' })).status).toBe(204);
    expect(await projetos.chaves('demo')).toEqual({ ...CHAVES, github: 'ghp_outra-chave-falsa-ef56' });
  });

  it('desativado, ninguém abre sala nova nele, e a aberta continua', async () => {
    const { pedir } = await subir(new GerenteFalso([novaSala({ id: A })]));
    expect((await pedir('PATCH', 'projetos/demo', { ativo: false })).status).toBe(204);
    for (const cookie of [cookieDaAna, cookieDaBia]) {
      expect((await pedir('POST', '/_plataforma/api/salas', { projetoId: 'demo' }, { cookie })).status).toBe(404);
    }
    expect((await pedir('POST', `/_plataforma/api/salas/${A}/entrar`, undefined, { cookie: cookieDaBia })).status).toBe(204);
    expect((await pedir('GET', 'projetos')).dados.projetos[0].ativo).toBe(false);
  });

  it('o teto padrão novo vale para as salas novas, e não para as abertas', async () => {
    const { pedir } = await subir(new GerenteFalso([novaSala({ id: A })]));
    await pedir('PATCH', 'projetos/demo', { tetoPorSalaUsd: 33.5 });
    const { dados: nova } = await pedir('POST', '/_plataforma/api/salas', { projetoId: 'demo' }, { cookie: cookieDaBia });
    const { dados } = await pedir('GET', 'salas');
    expect(Object.fromEntries(dados.abertas.map((sala: { id: string; tetoUsd: number }) => [sala.id, sala.tetoUsd]))).toEqual({ [A]: 10, [nova.id]: 33.5 });
  });

  it('o gasto soma todas as salas, abertas e encerradas, sem erro de ponto flutuante', async () => {
    await gravar(novaSala({ id: B }), bia.id, '0.1');
    await gravar(novaSala({ id: 'ccccccc3' }), bia.id, '0.2');
    await banco.consultar('UPDATE salas SET encerrada_em = now() WHERE id = $1', [B]);
    const { pedir } = await subir(new GerenteFalso([novaSala({ id: A })]));
    expect((await pedir('GET', 'projetos')).dados.projetos[0].gastoUsd).toBe(0.3); // em ponto flutuante, 0.30000000000000004
  });

  it('a imagem base: pronta, ausente ou, com o Incus fora do ar, desconhecida, sem derrubar a lista', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const gerente = new GerenteFalso();
    const imagem = async () => {
      const { pedir } = await subir(gerente);
      const { status, dados } = await pedir('GET', 'projetos');
      return [status, dados.projetos[0].imagemBase];
    };
    expect(await imagem()).toEqual([200, 'pronta']);
    gerente.imagens = [];
    expect(await imagem()).toEqual([200, 'ausente']);
    gerente.consultar = async () => { throw new Error('fora do ar'); };
    expect(await imagem()).toEqual([200, 'desconhecida']);
  });
});

describe('pessoas', () => {
  const CAIO = { nome: 'Caio', email: 'Caio@Exemplo.com', senha: 'senha do caio', papel: 'cliente' };

  it('cadastra, lista com os projetos de cada um, e vincula e desvincula', async () => {
    const { pedir } = await subir();
    const { status, dados: { id } } = await pedir('POST', 'usuarios', CAIO);
    expect(status).toBe(201);
    const caio = async () => (await pedir('GET', 'usuarios')).dados.usuarios.find((usuario: Usuario) => usuario.id === id);
    expect(await caio()).toEqual({ id, nome: 'Caio', email: 'caio@exemplo.com', papel: 'cliente', ativo: true, projetos: [], voce: false });
    for (let i = 0; i < 2; i++) expect((await pedir('PUT', `projetos/demo/clientes/${id}`)).status).toBe(204);
    expect((await caio()).projetos).toEqual(['demo']);
    expect((await pedir('GET', 'usuarios')).dados).toMatchObject({
      projetos: [{ id: 'demo', nome: 'Demonstração', ativo: true }], usuarios: [{ id: ana.id, voce: true }, { id: bia.id, projetos: ['demo'] }, {}],
    });
    expect((await pedir('DELETE', `projetos/demo/clientes/${id}`)).status).toBe(204);
    expect((await caio()).projetos).toEqual([]);
    expect(semCabecalhos(await pedir('PUT', `projetos/nada/clientes/${id}`))).toEqual(comErro(404, 'Projeto não encontrado.'));
    expect(semCabecalhos(await pedir('PUT', `projetos/demo/clientes/${randomUUID()}`))).toEqual(comErro(404, 'Usuário não encontrado.'));
  });

  it('nenhuma resposta traz a senha ou o resumo dela, e o erro diz o campo', async () => {
    const registros = (['log', 'warn', 'error'] as const).map((nome) => vi.spyOn(console, nome).mockImplementation(() => {}));
    const { pedir } = await subir();
    const respostas = [
      await pedir('POST', 'usuarios', CAIO), await pedir('GET', 'usuarios'), await pedir('PATCH', `usuarios/${bia.id}`, { senha: 'outra senha longa' }),
    ];
    for (const [mudanca, campo] of [
      [{ nome: ' ' }, 'nome'], [{ nome: 'a\0b' }, 'nome'], [{ nome: 4 }, 'nome'], [{ email: 'x' }, 'email'], [{ email: null }, 'email'], [{ email: 'BIA@exemplo.com' }, 'email'],
      [{ senha: 'inventada' }, 'senha'], [{ senha: undefined }, 'senha'], [{ papel: 'dono' }, 'papel'], [{ papel: undefined }, 'papel'],
    ] as const) {
      const resposta = await pedir('POST', 'usuarios', { ...CAIO, email: 'novo@exemplo.com', ...mudanca });
      expect(semCabecalhos(resposta), JSON.stringify(mudanca)).toEqual(comErro(400, expect.any(String), campo));
      respostas.push(resposta);
    }
    respostas.push(await pedir('PATCH', `usuarios/${bia.id}`, { ativo: 'não' }));
    expect(respostas.at(-1)!.dados.campo).toBe('ativo');
    expect(JSON.stringify([respostas, registros.map(({ mock }) => mock.calls)])).not.toMatch(/scrypt|senha do caio|outra senha longa|inventada/);
  });

  it('nova senha e desativação derrubam na hora as sessões e as conexões abertas da pessoa', async () => {
    const { pedir } = await subir();
    for (const mudanca of [{ senha: 'outra senha longa' }, { ativo: false }]) {
      const token = await abrirSessao(banco, sessoes, bia.id);
      const caiu = vi.fn();
      sessoes.aoCair(token, caiu);
      expect((await pedir('PATCH', `usuarios/${bia.id}`, mudanca)).status).toBe(204);
      expect(caiu).toHaveBeenCalledOnce();
      expect((await pedir('GET', '/_plataforma/api/salas', undefined, { cookie: `plataforma_sessao=${token}` })).status).toBe(401);
    }
    expect((await pedir('PATCH', `usuarios/${bia.id}`, { ativo: true })).status).toBe(204);
    expect(await usuarios.autenticar(bia.email, 'outra senha longa')).toBeDefined();
  });

  it('mudar o papel de outra pessoa derruba as sessões dela; o nome, não', async () => {
    const { pedir } = await subir();
    const caio = await criarUsuario('Caio', 'administrador');
    const cookie = await novoCookie(caio.id);
    expect((await pedir('PATCH', `usuarios/${caio.id}`, { nome: 'Caio Silva', papel: 'administrador' })).status).toBe(204);
    expect((await pedir('GET', 'usuarios', undefined, { cookie })).status).toBe(200);
    expect((await pedir('PATCH', `usuarios/${caio.id}`, { papel: 'cliente' })).status).toBe(204);
    expect((await pedir('GET', 'usuarios', undefined, { cookie })).status).toBe(401);
    expect((await usuarios.listar()).find(({ id }) => id === caio.id)).toMatchObject({ nome: 'Caio Silva', papel: 'cliente' });
  });

  it('ninguém desativa a si mesmo nem muda o próprio papel, mesmo havendo outro administrador', async () => {
    const { pedir } = await subir();
    await criarUsuario('Caio', 'administrador');
    expect(semCabecalhos(await pedir('PATCH', `usuarios/${ana.id}`, { ativo: false }))).toEqual(comErro(409, 'Você não pode desativar a si mesmo.'));
    expect(semCabecalhos(await pedir('PATCH', `usuarios/${ana.id}`, { papel: 'cliente' }))).toEqual(comErro(409, 'Você não pode mudar o próprio papel.', 'papel'));
    expect((await pedir('PATCH', `usuarios/${ana.id.toUpperCase()}`, { ativo: false })).status).toBe(404); // o mesmo id, disfarçado
    expect((await pedir('PATCH', 'usuarios/nada', { ativo: false })).status).toBe(404);
    expect((await pedir('PATCH', `usuarios/${ana.id}`, { nome: 'Ana Maria', papel: 'administrador' })).status).toBe(204);
    expect((await usuarios.listar())[0]).toMatchObject({ nome: 'Ana Maria', papel: 'administrador', ativo: true });
  });

  it('dois administradores que se desativam, ou se rebaixam, ao mesmo tempo: um sempre fica', async () => {
    const { pedir } = await subir();
    for (let i = 0; i < 10; i++) {
      await banco.consultar('TRUNCATE usuarios CASCADE');
      const [um, dois] = [await criarUsuario('Um', 'administrador'), await criarUsuario('Dois', 'administrador')];
      const cookies = [await novoCookie(um.id), await novoCookie(dois.id)];
      const mudanca = i % 2 ? { ativo: false } : { papel: 'cliente' };
      const respostas = await Promise.all([
        pedir('PATCH', `usuarios/${dois.id}`, mudanca, { cookie: cookies[0] }), pedir('PATCH', `usuarios/${um.id}`, mudanca, { cookie: cookies[1] }),
      ]);
      const status = respostas.map((resposta) => resposta.status);
      expect(status.filter((codigo) => codigo === 204), `rodada ${i}: ${status}`).toHaveLength(1);
      expect((await usuarios.listar()).filter(({ papel, ativo }) => papel === 'administrador' && ativo)).toHaveLength(1);
    }
  });

  it('a própria senha exige a atual, e a troca derruba todas as sessões da pessoa', async () => {
    const { pedir } = await subir();
    const outra = await novoCookie(ana.id);
    for (const senhaAtual of [undefined, '', 'errada', 4]) {
      expect(semCabecalhos(await pedir('PATCH', `usuarios/${ana.id}`, { senha: 'senha nova da ana', senhaAtual })))
        .toEqual(comErro(400, 'A senha atual não confere.', 'senhaAtual'));
    }
    expect(semCabecalhos(await pedir('PATCH', `usuarios/${ana.id}`, { senha: 'curta', senhaAtual: SENHA }))).toEqual(comErro(400, expect.stringContaining('10 a 200'), 'senha'));
    expect((await pedir('PATCH', `usuarios/${ana.id}`, { senha: 'senha nova da ana', senhaAtual: SENHA })).status).toBe(204);
    for (const cookie of [cookieDaAna, outra]) expect((await pedir('GET', 'usuarios', undefined, { cookie })).status).toBe(401);
    expect(await usuarios.autenticar(ana.email, 'senha nova da ana')).toBeDefined();
  });

  it('as tentativas de senha atual são limitadas, junto com as do login', async () => {
    const limite = new LimiteDeTentativas(3, 300_000, () => 0);
    const { pedir } = await subir(undefined, { limite });
    const entrar = (senha: string) => pedir('POST', '/_plataforma/api/sessao', { email: ana.email, senha });
    const trocar = (senhaAtual: string) => pedir('PATCH', `usuarios/${ana.id}`, { senha: 'senha nova da ana', senhaAtual });
    expect((await entrar('errada')).status).toBe(401);
    for (let i = 0; i < 2; i++) expect((await trocar('errada')).status).toBe(400);
    const autenticar = vi.spyOn(usuarios, 'autenticar');
    const bloqueada = await trocar(SENHA);
    expect([bloqueada.status, bloqueada.cabecalhos['retry-after'], bloqueada.dados]).toEqual([
      429, '300', { erro: 'Muitas tentativas. Espere alguns minutos e tente de novo.', campo: 'senhaAtual' },
    ]);
    expect(autenticar).not.toHaveBeenCalled();
    expect((await pedir('PATCH', `usuarios/${bia.id}`, { senha: 'outra senha longa' })).status).toBe(204); // a de outra pessoa não é uma tentativa
  });
});

describe('salas', () => {
  it('as abertas trazem dono, situação, gasto e teto; a sem dono e a vencida que não pôde ser guardada são marcadas', async () => {
    const gerente = new GerenteFalso([novaSala({ id: A, estado: 'falhou', motivoDaFalha: 'docker quebrou' }), novaSala({ id: B, estado: 'pausada' })]);
    const { pedir } = await subir(gerente, { porQueNaoGuardou: (id) => (id === B ? 'O git falhou.' : undefined) });
    gerente.salas = [...gerente.salas, novaSala({ id: 'ccccccc3' })];
    const { status, dados } = await pedir('GET', 'salas');
    expect(status).toBe(200);
    const porId = Object.fromEntries(dados.abertas.map((sala: Sala) => [sala.id, sala]));
    expect(porId[A]).toEqual({
      id: A, projetoId: 'demo', projetoNome: 'Demonstração', donoNome: 'Bia', minha: false, estado: 'falhou', branch: 'main', commit: 'abc',
      motivoDaFalha: 'docker quebrou', criadaEm: expect.any(String), usadaEm: expect.any(String), tetoUsd: 10, gastoUsd: 0,
    });
    expect(porId[B]).toMatchObject({ estado: 'pausada', naoGuardou: 'O git falhou.' });
    expect(porId.ccccccc3).toMatchObject({ semDono: true });
    expect(dados).toMatchObject({ encerradas: [], haMais: false, semIncus: false });
  });

  it('a branch no GitHub e o motivo do atraso vão nas abertas e nas encerradas', async () => {
    const gerente = new GerenteFalso([novaSala({ id: A }), novaSala({ id: B })]);
    const { pedir } = await subir(gerente);
    await banco.consultar(`UPDATE salas SET repositorio = 'https://github.com/exemplo/loja.git', branch_commit = 'abc', branch_erro = 'O GitHub recusou.'`);
    await pedir('DELETE', `/_plataforma/api/salas/${B}`);
    const { dados } = await pedir('GET', 'salas');
    const daBranch = (id: string) => ({ id, branchNoGithub: `https://github.com/exemplo/loja/tree/sala/${id}`, atrasoDaBranch: 'O GitHub recusou.' });
    expect([dados.abertas, dados.encerradas]).toMatchObject([[daBranch(A)], [daBranch(B)]]);
  });

  it('com o Incus fora do ar, a lista vem do banco e diz que falta a situação', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const gerente = new GerenteFalso([novaSala({ id: A })]);
    const { pedir } = await subir(gerente);
    gerente.consultar = async () => { throw new Error('fora do ar'); };
    const { status, dados } = await pedir('GET', 'salas');
    expect([status, dados.semIncus, dados.abertas]).toEqual([200, true, [expect.objectContaining({ id: A, donoNome: 'Bia', tetoUsd: 10 })]]);
    expect(dados.abertas[0]).not.toHaveProperty('estado');
  });

  it('50 abertas e centenas de encerradas: as encerradas vêm em partes, sem repetir nem pular, e sem consulta por sala', async () => {
    const abertas = Array.from({ length: 50 }, (_, i) => novaSala({ id: `a00000${String(i).padStart(2, '0')}` }));
    // Encerradas de dez em dez no mesmo instante, como numa consulta que fecha várias.
    await banco.consultar(
      `INSERT INTO salas (id, projeto_id, usuario_id, branch, teto_usd, encerrada_em)
       SELECT 'e' || lpad(i::text, 7, '0'), 'demo', $1, 'main', 10, now() - (i / 10) * interval '1 day' FROM generate_series(1, 230) AS i`, [bia.id],
    );
    const gerente = new GerenteFalso(abertas);
    const { pedir } = await subir(gerente);
    const consultar = vi.spyOn(banco, 'consultar');
    const { dados: primeira } = await pedir('GET', 'salas');
    expect(consultar.mock.calls.length).toBeLessThan(10);
    expect([primeira.abertas.length, primeira.encerradas.length, primeira.haMais]).toEqual([50, 20, true]);
    const ids: string[] = primeira.encerradas.map(({ id }: Sala) => id);
    for (let haMais = true; haMais;) {
      const { dados } = await pedir('GET', `salas?antes=${ids.at(-1)}`);
      expect(dados).not.toHaveProperty('abertas');
      ids.push(...dados.encerradas.map(({ id }: Sala) => id));
      haMais = dados.haMais;
    }
    expect([ids.length, new Set(ids).size]).toEqual([230, 230]);
    expect(gerente.consultas).toBe(1);
    expect(primeira.encerradas[0]).toEqual({
      id: 'e0000009', projetoNome: 'Demonstração', donoNome: 'Bia', branch: 'main', commit: '', criadaEm: expect.any(String), encerradaEm: expect.any(String),
      tetoUsd: 10, gastoUsd: 0,
    });
    expect((await pedir('GET', 'salas?antes=nada%00')).status).toBe(400);
  });

  it('encerrar, também a sem dono, usa a rota de sempre', async () => {
    const gerente = new GerenteFalso([novaSala({ id: A })]);
    const { pedir } = await subir(gerente);
    gerente.salas = [...gerente.salas, novaSala({ id: B })];
    for (const id of [A, B]) expect((await pedir('DELETE', `/_plataforma/api/salas/${id}`)).status).toBe(200);
    const { dados } = await pedir('GET', 'salas');
    expect([dados.abertas, dados.encerradas.map(({ id }: Sala) => id)]).toEqual([[], [A]]);
  });
});

describe('teto', () => {
  const FORMATO_DO_TETO = 'Informe um valor em dólares maior que zero e até 1000, escrito como 1000 ou 12,50.';

  it('o maior aceito é US$ 1.000, no projeto e na sala', async () => {
    const { pedir } = await subir(new GerenteFalso([novaSala({ id: A })]));
    for (const [caminho, campo] of [['projetos/demo', 'tetoPorSalaUsd'], [`salas/${A}`, 'tetoUsd']] as const) {
      expect((await pedir('PATCH', caminho, { [campo]: 1000 })).status).toBe(204);
      expect(semCabecalhos(await pedir('PATCH', caminho, { [campo]: 1000.01 }))).toEqual(comErro(400, FORMATO_DO_TETO, campo));
    }
  });

  it('precisa ser um valor maior que o gasto, e a sala precisa estar aberta', async () => {
    const { pedir } = await subir(new GerenteFalso([novaSala({ id: A })]));
    await banco.consultar('UPDATE salas SET gasto_usd = 10.004 WHERE id = $1', [A]);
    for (const tetoUsd of [undefined, '20', 0, -1, null, 1000.01, 1e308]) {
      expect(semCabecalhos(await pedir('PATCH', `salas/${A}`, { tetoUsd }))).toEqual(comErro(400, FORMATO_DO_TETO, 'tetoUsd'));
    }
    for (const tetoUsd of [10, 10.004]) {
      expect(semCabecalhos(await pedir('PATCH', `salas/${A}`, { tetoUsd })))
        .toEqual(comErro(400, 'O teto precisa ser maior que o gasto da sala, que já é de US$ 10,01.', 'tetoUsd'));
    }
    expect((await pedir('PATCH', `salas/${A}`, { tetoUsd: 10.5 })).status).toBe(204);
    await banco.consultar('UPDATE salas SET encerrada_em = now() WHERE id = $1', [A]);
    for (const id of [A, 'ffffffff', 'nada']) {
      expect(semCabecalhos(await pedir('PATCH', `salas/${id}`, { tetoUsd: 50 }))).toEqual(comErro(404, 'Sala não encontrada.'));
    }
  });

  it('o gasto que entra enquanto o teto é gravado conta', async () => {
    const { pedir } = await subir(new GerenteFalso([novaSala({ id: A })]));
    let resposta: ReturnType<typeof pedir>;
    await banco.transacao(async (outra) => {
      await outra.consultar('UPDATE salas SET gasto_usd = 30 WHERE id = $1', [A]); // ainda sem confirmar
      resposta = pedir('PATCH', `salas/${A}`, { tetoUsd: 20 });
      await vi.waitFor(async () => {
        const esperando = await banco.consultar(`SELECT 1 FROM pg_stat_activity WHERE wait_event_type = 'Lock' AND query LIKE 'UPDATE salas SET teto_usd%'`);
        expect(esperando).toHaveLength(1);
      }, 9000);
    });
    expect((await resposta!).status).toBe(400);
    expect(await banco.consultar('SELECT teto_usd::float AS teto FROM salas')).toEqual([{ teto: 10 }]);
  });

  it('o novo libera o próximo pedido na mesma sala, sem reiniciar nada', async () => {
    const conversa = new ConversaFalsa();
    const servico = await subirServico(conversa);
    const pastaDeDados = mkdtempSync(join(raiz, 'dados-'));
    let salas: Salas;
    const portao = criarPortao({
      sala: async (id) => { const conta = await salas.conta(id); return conta && { ...conta, chave: 'falsa' }; },
      registrarGasto: (id, usd) => salas.registrarGasto(id, usd),
    });
    const chat = new Chat({
      pastaDeDados, contas: portao, conectar: () => new ClienteDoAgente(servico.endereco, TOKEN, { esperaInicialMs: 10, esperaMaximaMs: 40 }),
    });
    encerramentos.push(() => { chat.encerrar(A); portao.fechar(); void servico.parar().catch(() => {}); });
    const montada = await subir(new GerenteFalso([novaSala({ id: A })], { host: '10.77.0.5', porta: 5133 }), { chat });
    salas = montada.salas;
    const { pedir } = montada;
    await banco.consultar('UPDATE salas SET gasto_usd = teto_usd WHERE id = $1', [A]);
    await pedir('POST', `/_plataforma/api/salas/${A}/entrar`, undefined, { cookie: cookieDaBia });
    const pedirAoAgente = () => pedir('POST', `/_plataforma/api/sala/chat?sala=${A}`, { texto: 'oi' }, { cookie: cookieDaBia });
    expect((await pedirAoAgente()).status).toBe(402);
    expect((await pedir('PATCH', `salas/${A}`, { tetoUsd: 12.5 })).status).toBe(204);
    expect((await pedirAoAgente()).status).toBe(202);
    expect([conversa.pedidos, conversa.saldos]).toEqual([['oi'], [2.5]]);
  });
});

describe('conversa', () => {
  const linha = (n: number, texto?: string) => `${JSON.stringify(pedido(n, texto))}\n`;
  function guardar(pastaDeDados: string, id: string, conteudo: string) {
    mkdirSync(join(pastaDeDados, 'salas', id), { recursive: true });
    writeFileSync(join(pastaDeDados, 'salas', id, 'eventos.jsonl'), conteudo);
  }

  it('a da sala encerrada continua lá, e a que não tem nenhuma vem vazia, sem criar nada', async () => {
    const { pedir, pastaDeDados } = await subir(new GerenteFalso([novaSala({ id: A }), novaSala({ id: B })]));
    guardar(pastaDeDados, A, linha(1, '<img src=x>') + linha(2) + '{"n":3,"pela met');
    await banco.consultar('UPDATE salas SET encerrada_em = now()');
    expect(semCabecalhos(await pedir('GET', `salas/${A}/conversa`))).toEqual({ status: 200, dados: { eventos: [pedido(1, '<img src=x>'), pedido(2)] } });
    expect((await pedir('GET', `salas/${B}/conversa`)).dados).toEqual({ eventos: [] });
    expect(() => readFileSync(join(pastaDeDados, 'salas', B, 'eventos.jsonl'))).toThrow('ENOENT');
  });

  it('a grande vem inteira, em partes, mesmo com uma mensagem maior que a parte', async () => {
    const { pedir, pastaDeDados } = await subir(new GerenteFalso([novaSala({ id: A })]));
    const textos = Array.from({ length: 300 }, (_, i) => (i === 7 ? 'ç'.repeat(400_000) : `ação ${i} ${'x'.repeat(5000)}`));
    guardar(pastaDeDados, A, textos.map((texto, i) => linha(i + 1, texto)).join(''));
    const lidos: string[] = [];
    let partes = 0;
    for (let desde: number | undefined = 0; desde !== undefined; partes++) {
      const { dados } = await pedir('GET', `salas/${A}/conversa?desde=${desde}`);
      lidos.push(...dados.eventos.map(({ texto }: { texto: string }) => texto));
      desde = dados.proxima;
    }
    expect(lidos.length).toBe(300);
    expect(lidos.every((texto, i) => texto === textos[i])).toBe(true);
    expect(partes).toBeGreaterThan(3);
  });

  it('id de sala que não existe, ou que levaria a outro arquivo: 404; `desde` inválido: 400', async () => {
    const { pedir } = await subir(new GerenteFalso([novaSala({ id: A })]));
    for (const id of ['ffffffff', '..', '%2e%2e', '..%2f..']) {
      expect((await pedir('GET', `salas/${id}/conversa`)).status, id).toBe(404);
    }
    for (const desde of ['-1', 'x', '1.5', '1e3', '99999999999999999999']) {
      expect((await pedir('GET', `salas/${A}/conversa?desde=${desde}`)).status, desde).toBe(400);
    }
  });
});

describe('pontos', () => {
  const GITHUB = 'https://github.com/exemplo/loja';
  const mudar = (numero: number, colunas: string) => banco.consultar(`UPDATE pontos SET ${colunas} WHERE numero = ${numero}`);
  async function comPontos() {
    const avisarPontos = vi.fn();
    const chat = { avisarPontos } as unknown as Chat;
    const servidor = await subir(new GerenteFalso([novaSala({ id: A }), novaSala({ id: B })]), { chat });
    const pontos = new Pontos(banco, projetos);
    await banco.consultar('UPDATE salas SET repositorio = $1', [`${GITHUB}.git`]);
    await pontos.receber(A, [
      mudanca(1, 1, { telas: [tela('/clientes')] }), mudanca(2, 2), mudanca(3, 3), mudanca(4, 4), desfeita(5, 2),
      registrar(6, 1, { mudancas: [1, 2, 3], tela: '/clientes', simulado: 'o envio' }), registrar(7, 2), registrar(8, 3), registrar(9, 4), registrar(10, 5),
    ]);
    await pontos.enviar(A, [1, 2, 3, 4], (await pontos.daSala(A)).revisao);
    const listar = async () => (await servidor.pedir('GET', `salas/${A}/pontos`)).dados;
    const retirar = (numero: number | string, sala = A) => servidor.pedir('POST', `salas/${sala}/pontos/${numero}/retirada`, {});
    return { ...servidor, pontos, listar, retirar, avisarPontos };
  }

  it('mostra tudo de cada um, também na sala encerrada, com os endereços do repositório da sala, e não do projeto', async () => {
    const { listar } = await comPontos();
    await mudar(1, `estado = 'enviado', issue = 12, motivo_das_imagens = 'O GitHub não aceitou.', imagens = 'sem', enviado_em = '2026-12-26T12:00:00Z'`);
    await mudar(2, `atraso = 'A chave não pode criar issues.'`);
    await mudar(3, `estado = 'criando', tentado_em = now()`);
    await mudar(4, `estado = 'impossivel', atraso = 'O repositório mudou.', tentado_em = now()`);
    await banco.consultar('UPDATE salas SET branch_commit = $1, branch_pendente = true', [commit(1)]);
    await banco.consultar(`UPDATE projetos SET repositorio = 'https://github.com/exemplo/outro.git'`);
    const lista = await listar();
    expect(lista).toMatchObject({ encerrada: false, foraDaLista: [{ mudanca: 4, resumo: 'Resumo 4' }] });
    expect(lista.pontos[0]).toEqual({
      numero: 1, titulo: 'Ponto 1', descricao: 'O que muda.', frase: 'preciso disso', tela: '/clientes', simulado: 'o envio',
      situacao: 'enviado', desfeito: 'parte', enviadoEm: '2026-12-26T12:00:00.000Z', enviadoPor: 'Bia',
      antes: { mudanca: 1, tela: 0 }, depois: { mudanca: 1, tela: 0 }, issue: { numero: 12, endereco: `${GITHUB}/issues/12` }, motivoDasImagens: 'O GitHub não aceitou.',
      commits: [{ commit: commit(1), endereco: `${GITHUB}/commit/${commit(1)}` }, { commit: commit(2), desfeito: true }, { commit: commit(3), foraDoGithub: true }],
    });
    const resumo = lista.pontos.slice(1).map(({ situacao, atraso, podeDevolver }: Record<string, unknown>) => [situacao, atraso, podeDevolver]);
    expect(resumo).toEqual([
      ['na-fila', 'A chave não pode criar issues.', true], ['criando', undefined, undefined], ['impossivel', 'O repositório mudou.', undefined], ['rascunho', undefined, undefined],
    ]);
    expect(lista.pontos[4]).not.toHaveProperty('enviadoPor');
    await banco.consultar('UPDATE salas SET encerrada_em = now()');
    expect(await listar()).toEqual({ ...lista, encerrada: true });
  });

  it('sem saber o repositório da sala, vai sem endereço nenhum', async () => {
    const { listar } = await comPontos();
    await mudar(1, `estado = 'enviado', issue = 12`);
    for (const repositorio of [null, 'https://exemplo.invalid/a/b.git']) {
      await banco.consultar('UPDATE salas SET repositorio = $1, branch_commit = $2', [repositorio, commit(3)]);
      const { pontos: [primeiro] } = await listar();
      expect([primeiro.issue, primeiro.commits[0]]).toEqual([{ numero: 12 }, { commit: commit(1) }]);
    }
  });

  it('só diz que o commit está fora do GitHub quando sabe até onde a branch vai', async () => {
    const { listar } = await comPontos();
    const terceiro = async (ponta: string | null, pendente: boolean) => {
      await banco.consultar('UPDATE salas SET branch_commit = $1, branch_pendente = $2', [ponta, pendente]);
      return (await listar()).pontos[0].commits[2];
    };
    expect(await terceiro(null, true)).toEqual({ commit: commit(3), foraDoGithub: true });
    expect(await terceiro('f'.repeat(40), true)).toEqual({ commit: commit(3) });
    expect(await terceiro('f'.repeat(40), false)).toEqual({ commit: commit(3), endereco: `${GITHUB}/commit/${commit(3)}` });
  });

  it('retirar devolve a rascunho e avisa quem está na sala, também o que é certo que não tem issue e na encerrada', async () => {
    const { retirar, listar, avisarPontos } = await comPontos();
    await mudar(3, `estado = 'impossivel', atraso = 'O repositório mudou.', tentado_em = NULL`);
    expect((await listar()).pontos[2].podeDevolver).toBe(true);
    expect((await retirar(2)).status).toBe(204);
    expect(avisarPontos.mock.calls).toEqual([[A]]);
    await banco.consultar('UPDATE salas SET encerrada_em = now()');
    expect((await retirar(3)).status).toBe(204);
    const { pontos } = await listar();
    expect([pontos[1], pontos[2]]).toEqual([expect.objectContaining({ situacao: 'rascunho' }), expect.objectContaining({ situacao: 'rascunho' })]);
    expect(pontos[2]).not.toHaveProperty('atraso');
  });

  it('se a issue já pode existir, 409, com o motivo, e nada muda; o que não existe, 404', async () => {
    const { retirar, listar, avisarPontos } = await comPontos();
    await mudar(1, `estado = 'criando', tentado_em = now()`);
    await mudar(2, `estado = 'enviado', issue = 3`);
    await mudar(3, `estado = 'impossivel', tentado_em = now()`);
    const antes = await listar();
    for (const numero of [1, 2, 3, 5]) {
      expect(semCabecalhos(await retirar(numero)), String(numero)).toEqual(comErro(409, 'Este ponto não está mais na fila, e o envio não pode ser cancelado.'));
    }
    for (const numero of ['99', '0', '-1', '1e0', 'x', '%00', '99999999999']) expect((await retirar(numero)).status, numero).toBe(404);
    for (const sala of ['ffffffff', '%2e%2e']) expect((await retirar(1, sala)).status, sala).toBe(404);
    expect([await listar(), avisarPontos.mock.calls]).toEqual([antes, []]);
  });

  it('a sala que não existe é 404, e a que não tem pontos vem vazia', async () => {
    const { pedir } = await comPontos();
    for (const id of ['ffffffff', '%2e%2e']) expect(semCabecalhos(await pedir('GET', `salas/${id}/pontos`)), id).toEqual(comErro(404, 'Sala não encontrada.'));
    expect((await pedir('GET', `salas/${B}/pontos`)).dados).toEqual({ encerrada: false, pontos: [], foraDaLista: [] });
  });

  it('a lista de salas diz quantos pontos há em cada uma, aberta ou encerrada, e nada na que não tem', async () => {
    const { pedir, pontos } = await comPontos();
    await pontos.remover(A, 5, (await pontos.daSala(A)).revisao);
    await mudar(1, `estado = 'rascunho'`);
    await mudar(2, `atraso = 'A chave não pode criar issues.'`);
    const contagem = { total: 4, pendentes: 1, atrasados: 1, foraDaLista: 1 };
    const { abertas } = (await pedir('GET', 'salas')).dados;
    const de = (salas: { id: string }[], id: string) => salas.find((sala) => sala.id === id);
    expect(de(abertas, A)).toMatchObject({ pontos: contagem });
    expect(de(abertas, B)).not.toHaveProperty('pontos');
    await banco.consultar('UPDATE salas SET encerrada_em = now()');
    const { encerradas } = (await pedir('GET', 'salas')).dados;
    expect(de(encerradas, A)).toMatchObject({ pontos: contagem });
    expect(de(encerradas, B)).not.toHaveProperty('pontos');
  });

  it('a sala só com mudanças fora da lista também é contada, aberta ou encerrada, nas duas partes da lista', async () => {
    const { pedir, pontos } = await comPontos();
    await pontos.receber(B, [mudanca(1, 1), mudanca(2, 2), desfeita(3, 2)]);
    const contagem = { total: 0, pendentes: 0, atrasados: 0, foraDaLista: 1 };
    const de = (salas: { id: string }[]) => salas.find(({ id }) => id === B);
    expect(de((await pedir('GET', 'salas')).dados.abertas)).toMatchObject({ pontos: contagem });
    await banco.consultar(`UPDATE salas SET encerrada_em = now() - CASE WHEN id = $1 THEN interval '1 hour' ELSE interval '0' END`, [B]);
    expect(de((await pedir('GET', 'salas')).dados.encerradas)).toMatchObject({ pontos: contagem });
    expect(de((await pedir('GET', `salas?antes=${A}`)).dados.encerradas)).toMatchObject({ pontos: contagem });
  });

  it('o cliente não recebe a contagem na lista dele, nem ela é feita', async () => {
    const { pedir } = await comPontos();
    const consultar = vi.spyOn(banco, 'consultar');
    onTestFinished(() => consultar.mockRestore());
    const contagens = () => consultar.mock.calls.filter(([sql]) => sql.includes('atrasados')).length;
    await pedir('GET', '/_plataforma/api/salas', undefined, { cookie: cookieDaBia });
    expect(contagens()).toBe(0);
    await pedir('GET', 'salas');
    expect(contagens()).toBeGreaterThan(0);
    const { salas } = (await pedir('GET', '/_plataforma/api/salas', undefined, { cookie: cookieDaBia })).dados;
    expect(salas).toHaveLength(2);
    for (const sala of salas) expect(sala).not.toHaveProperty('pontos');
  });
});

describe('conhecimento', () => {
  const ORIGEM = { projetoId: 'demo', salaId: A, branch: 'main', commit: 'c1' };
  async function comAnotacoes() {
    const servidor = await subir(new GerenteFalso([novaSala({ id: A })]));
    const conhecimento = new Conhecimento(banco, projetos);
    const anotar = (n: number, funcionou: string) => conhecimento.receber(ORIGEM, [
      { n, sobre: 'tecnico', tipo: 'dica', tecnologias: [{ nome: 'Node', versao: '24' }], assunto: 'Recarga', funcionou },
    ]);
    await conhecimento.receber(ORIGEM, [{ n: 1, sobre: 'produto', assunto: 'Pedidos', texto: '<b>texto</b>' }]);
    await anotar(2, 'passos');
    const listar = async (consulta = '') => (await servidor.pedir('GET', `conhecimento${consulta}`)).dados;
    return { ...servidor, conhecimento, anotar, listar };
  }

  it('lista as duas, com o projeto e as opções de filtro', async () => {
    const { listar, pedir } = await comAnotacoes();
    await projetos.criar({ ...DADOS, ...CHAVES, id: 'outro', nome: 'Outro' });
    expect(await listar()).toEqual({
      produto: [expect.objectContaining({ projetoId: 'demo', projetoNome: 'Demonstração', assunto: 'Pedidos', texto: '<b>texto</b>', commit: 'c1', salaId: A, revisao: 1 })],
      tecnico: [expect.objectContaining({ assunto: 'Recarga', tipo: 'dica', nosOutros: 'nada' })],
      haMais: { produto: false, tecnico: false }, noLimite: { produto: [], tecnico: [] }, maximo: 200, tecnologias: ['Node'], projetos: [{ id: 'demo', nome: 'Demonstração' }, { id: 'outro', nome: 'Outro' }],
    });
    expect(await listar('?projeto=outro')).toMatchObject({ produto: [], tecnico: [], tecnologias: ['Node'] });
    expect(await listar('?tecnologia=vue&projeto=')).toMatchObject({ produto: [{}], tecnico: [] });
    expect(await listar('?tecnicas=0')).toMatchObject({ erro: expect.any(String) });
    for (const valor of ['0', '-1', 'x', '1e9', '99999999999']) expect((await pedir('GET', `conhecimento?produtos=${valor}`)).status, valor).toBe(400);
    expect(await listar('?projeto=%00&tecnologia=%00')).toMatchObject({ produto: [], tecnico: [] });
  });

  it('com um segredo de teste ilegível, corrigir uma anotação responde 409, e não que ela não existe', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const { pedir, listar } = await comAnotacoes();
    const { id } = (await listar()).tecnico[0];
    await banco.consultar(`UPDATE projetos SET segredos_de_teste = '{"A": "estragado"}'`);
    const { status, dados } = await pedir('PATCH', `conhecimento/${id}`, { funcionou: 'corrigido', revisao: 1 });
    expect([status, dados.erro]).toEqual([409, expect.stringContaining('não pôde ser lido')]);
  });

  it('corrige, libera, responde à proposta e apaga', async () => {
    const { pedir, listar, anotar, conhecimento } = await comAnotacoes();
    const ler = async () => (await listar()).tecnico[0];
    const { id } = await ler();
    expect((await pedir('PATCH', `conhecimento/${id}`, { funcionou: 'corrigido', revisao: 1 })).status).toBe(204);
    expect((await pedir('POST', `conhecimento/${id}/liberar`, { revisao: 2 })).status).toBe(204);
    expect((await conhecimento.tecnicoPara('x', []))[0]!.funcionou).toBe('corrigido');
    await anotar(3, 'outro');
    expect((await ler()).proposta).toMatchObject({ funcionou: 'outro' });
    expect((await pedir('POST', `conhecimento/${id}/proposta`, { aceitar: true, revisao: 4 })).status).toBe(204);
    expect(await ler()).toMatchObject({ funcionou: 'outro', corrigida: false, nosOutros: 'anterior' });
    expect((await pedir('DELETE', `conhecimento/${id}`)).status).toBe(204);
    expect(semCabecalhos(await pedir('DELETE', `conhecimento/${id}`))).toEqual(comErro(404, 'Anotação não encontrada.'));
  });

  it('recusa o que mudou depois de lido, o que o filtro não aceita e o pedido sem a revisão', async () => {
    const { pedir, listar } = await comAnotacoes();
    const { id } = (await listar()).tecnico[0];
    const caminho = `conhecimento/${id}`;
    expect((await pedir('POST', `${caminho}/liberar`, { revisao: 7 })).status).toBe(409);
    const recusada = await pedir('PATCH', caminho, { funcionou: CHAVES.github, revisao: 1 });
    expect([recusada.status, JSON.stringify(recusada.dados)]).toEqual([400, expect.not.stringContaining(CHAVES.github)]);
    for (const [metodo, final, corpo] of [['PATCH', '', { funcionou: 'x' }], ['POST', '/liberar', {}], ['POST', '/proposta', { aceitar: true, revisao: '1' }], ['POST', '/proposta', { revisao: 1 }]] as const) {
      expect((await pedir(metodo, caminho + final, corpo)).status, metodo + final).toBe(400);
    }
    expect((await pedir('PATCH', 'conhecimento/%00', { funcionou: 'x', revisao: 1 })).status).toBe(404);
  });
});
