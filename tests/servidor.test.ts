import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import http, { type IncomingMessage, type RequestListener } from 'node:http';
import net, { type AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buffer } from 'node:stream/consumers';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { WebSocket, WebSocketServer } from 'ws';
import type { EventoGuardado } from '../agente/src/protocolo.ts';
import { Chat } from '../src/chat/chat.js';
import { ClienteDoAgente } from '../src/chat/cliente-do-agente.js';
import { abrirBanco, type Banco } from '../src/banco/banco.js';
import { LimiteDeTentativas } from '../src/limite-de-tentativas.js';
import { Conhecimento } from '../src/conhecimento/conhecimento.js';
import { lerDemonstracao } from '../src/demonstracao.js';
import { Pontos } from '../src/pontos/pontos.js';
import { Projetos } from '../src/projetos/projetos.js';
import type { Endereco, Panorama, Sala } from '../src/salas/gerente.js';
import { Salas, type Limites } from '../src/salas/salas.js';
import { criarCifra } from '../src/seguranca/cifra.js';
import { criarServidor, type DependenciasDoServidor } from '../src/servidor.js';
import { Sessoes } from '../src/usuarios/sessoes.js';
import { Usuarios, type Usuario } from '../src/usuarios/usuarios.js';
import { abrirSessao, criarEsquemaDeTeste, type EsquemaDeTeste } from './apoio/banco-de-teste.js';
import { preparosParados } from './apoio/preparos-parados.js';
import { GerenteFalso, novaSala } from './apoio/gerente-falso.js';
import { criarRaizDeTeste, DADOS } from './apoio/projeto-de-teste.js';
import { DEMONSTRACAO, TELA_E_API } from './apoio/receitas-de-exemplo.js';
import { ContasFalsas, ConversaFalsa, pedido as eventoDePedido, subirServico, TOKEN } from './apoio/servico-falso.js';

const ANA = { nome: 'Ana', email: 'ana@exemplo.com', senha: 'senha da ana ção' };

vi.setConfig({ testTimeout: 30_000, hookTimeout: 30_000 }); // conferir uma senha custa caro de propósito

let esquema: EsquemaDeTeste | undefined;
let banco: Banco;
let sessoes: Sessoes;
let usuarios: Usuarios;
let projetos: Projetos;
let raizDosProjetos: string;
let ana: Usuario;
let COOKIE: string; // de uma sessão da Ana
beforeAll(async () => {
  esquema = await criarEsquemaDeTeste();
  banco = await abrirBanco(esquema.url);
  sessoes = new Sessoes(banco);
  usuarios = new Usuarios(banco, sessoes);
  raizDosProjetos = criarRaizDeTeste();
  projetos = new Projetos(banco, criarCifra(randomBytes(32)), raizDosProjetos);
  await projetos.criar({ ...DADOS, id: 'demo', nome: 'Projeto Demonstração' });
  await projetos.criar({ ...DADOS, id: 'outro', nome: 'Outro', receita: 'receitas/sem-dados.json', dadosFicticios: null, demonstracao: null });
  ana = await usuarios.criar({ ...ANA, papel: 'administrador' });
  COOKIE = await novoCookie();
});
afterAll(async () => {
  await banco?.fechar();
  await esquema?.apagar();
  rmSync(raizDosProjetos, { recursive: true, force: true });
});
const INVENTADO = `plataforma_sessao=${'x'.repeat(43)}`; // com a forma de um token
const novoToken = async (id = ana.id, salaId = novaSala().id) => {
  const token = await abrirSessao(banco, sessoes, id);
  await banco.consultar(
    'UPDATE sessoes SET sala_ativa = (SELECT id FROM salas WHERE id = $2) WHERE usuario_id = $1 AND sala_ativa IS NULL', [id, salaId],
  );
  return token;
};
const novoCookie = async (id?: string, salaId?: string) => `plataforma_sessao=${await novoToken(id, salaId)}`;

/** Grava as salas no banco, abertas e da Ana, a não ser que se diga outro dono. */
async function registrar(salas: Sala[], donoId = ana.id): Promise<void> {
  for (const { id, projetoId, branch } of salas) {
    await banco.consultar(
      `INSERT INTO salas (id, projeto_id, usuario_id, branch, teto_usd) VALUES ($1, $2, $3, $4, 10)
       ON CONFLICT (id) DO UPDATE SET projeto_id = $2, usuario_id = $3, encerrada_em = NULL`, [id, projetoId, donoId, branch],
    );
  }
}

let raiz: string;
let pastaPublica: string;
beforeAll(() => {
  raiz = mkdtempSync(join(tmpdir(), 'api-servidor-'));
  pastaPublica = join(raiz, 'public');
  mkdirSync(join(pastaPublica, 'pasta'), { recursive: true });
  mkdirSync(join(raiz, 'src'));
  mkdirSync(join(raiz, 'public-vizinha'));
  writeFileSync(join(raiz, 'src/config.ts'), 'segredo');
  writeFileSync(join(raiz, 'public-vizinha/a.js'), 'segredo');
  writeFileSync(join(pastaPublica, 'inicio.html'), '<h1>Suas salas</h1>');
  writeFileSync(join(pastaPublica, 'sala.html'), '<h1>Sala</h1>');
  for (const nome of ['entrar.html', 'entrar-na-plataforma.js', 'volta.js', 'resposta.js', 'a.js', 'a.css', 'a.svg', 'a.bin', 'com espaço.js', 'pasta/b.js']) {
    writeFileSync(join(pastaPublica, nome), nome);
  }
  symlinkSync(join(raiz, 'src/config.ts'), join(pastaPublica, 'fora.js'));
  symlinkSync(join(raiz, 'public-vizinha'), join(pastaPublica, 'vizinha'));
});
afterAll(() => rmSync(raiz, { recursive: true, force: true }));

const encerramentos: (() => void)[] = [];
afterEach(() => {
  for (const encerrar of encerramentos.splice(0).reverse()) encerrar();
  vi.restoreAllMocks();
});

async function escutar(servidor: net.Server): Promise<Endereco> {
  servidor.listen(0, '127.0.0.1');
  await once(servidor, 'listening');
  const abertos = new Set<net.Socket>();
  servidor.on('connection', (socket: net.Socket) => {
    abertos.add(socket);
    socket.on('close', () => abertos.delete(socket));
  });
  encerramentos.push(() => {
    servidor.close();
    for (const socket of abertos) socket.destroy();
  });
  return { host: '127.0.0.1', porta: (servidor.address() as AddressInfo).port };
}

/** Aplicação da sala: devolve o método e o caminho que recebeu. */
const subirAplicacao = (tratar: RequestListener = (req, res) => res.end(`app ${req.method} ${req.url}`)) =>
  escutar(http.createServer(tratar));

let clientes = 0;
/** Sem calcular o resumo de uma senha, que custa caro: ninguém entra com ele pelo login. */
async function novoCliente(nome: string, projetoId = 'demo'): Promise<Usuario> {
  const [cliente] = await banco.consultar<Usuario>(
    `INSERT INTO usuarios (nome, email, resumo_da_senha, papel) VALUES ($1, $2, 'x', 'cliente') RETURNING id, nome, email, papel, ativo`,
    [nome, `${nome}-${++clientes}@exemplo.com`],
  );
  if (projetoId) await projetos.vincular(projetoId, cliente!.id);
  return cliente!;
}

type Verificar = (endereco: Endereco, caminho: string) => Promise<number | undefined>;

const semAgente = () => new Chat({ pastaDeDados: join(raiz, 'dados'), contas: new ContasFalsas(), conectar: () => { throw new Error('sem agente'); } });

const dosPontos = () => ({ pontos: new Pontos(banco, projetos), buscarPontos: async () => false, pastaDeDados: join(raiz, 'dados') });

type Outras = Partial<DependenciasDoServidor> & { limites?: Partial<Limites> };

/** As salas do gerente são da Ana, e a sessão dela está na primeira. */
async function subir(
  gerente = new GerenteFalso(), verificarProntidao: Verificar = async () => 200, prazoDaConsultaMs?: number, { limites, ...outras }: Outras = {},
): Promise<Endereco> {
  await banco.consultar('UPDATE salas SET encerrada_em = now()'); // as dos outros testes
  await registrar(gerente.salas);
  await banco.consultar('UPDATE sessoes SET sala_ativa = $2 WHERE usuario_id = $1', [ana.id, gerente.salas[0]?.id ?? null]);
  const salas = new Salas({ banco, projetos, gerente, prazoDaConsultaMs, limites: { ativas: 3, total: 8, ...limites }, pastaDeDados: join(raiz, 'dados') });
  return escutar(criarServidor({
    salas, projetos, ...dosPontos(), verificarProntidao, pastaPublica, chat: semAgente(), usuarios, sessoes, conhecimento: new Conhecimento(banco, projetos), preparos: preparosParados(banco, projetos), usou: () => {}, porQueNaoGuardou: () => undefined,
    conferirPermissao: async () => undefined, conferirCadastro: async () => ({ problemas: [] }),
    lerDemonstracao: (caminho) => lerDemonstracao(join(raizDosProjetos, caminho)), ...outras,
  }));
}

async function pedir({ host, porta }: Endereco, path: string, opcoes: http.RequestOptions = {}, corpo = '') {
  const pedido = http.request({
    host, port: porta, path, agent: false, headers: { cookie: COOKIE }, ...opcoes,
  });
  pedido.end(corpo);
  const [resposta] = (await once(pedido, 'response')) as [IncomingMessage];
  const texto = (await buffer(resposta)).toString();
  return { status: resposta.statusCode, cabecalhos: resposta.headers, texto };
}

/** Escreve bytes crus e devolve tudo o que voltar até a conexão fechar. */
async function trocarBytes({ host, porta }: Endereco, bytes: string): Promise<string> {
  const socket = net.connect(porta, host);
  socket.write(bytes);
  return (await buffer(socket)).toString('latin1');
}

const abrirSala = (servidor: Endereco, projetoId = 'demo', headers: http.OutgoingHttpHeaders = {}) =>
  pedir(servidor, SALAS, { method: 'POST', headers: { cookie: COOKIE, ...headers } }, JSON.stringify({ projetoId }));

const upgrade = (caminho: string, cabecalho = '') =>
  `GET ${caminho} HTTP/1.1\r\nHost: sala\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n${cabecalho}` +
  'Sec-WebSocket-Version: 13\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n\r\n';

const API = '/_plataforma/api/sala';
const SALAS = '/_plataforma/api/salas';
const DA_SALA = `${SALAS}/${novaSala().id}`;
const CONSULTA = `${API}?sala=${novaSala().id}`; // a sala que a tela mostra
const SAUDE = `${API}/saude`;

const SESSAO = '/_plataforma/api/sessao';
const pagina = { accept: 'text/html,application/xhtml+xml' };
const entrar = (servidor: Endereco, dados: unknown, headers: http.OutgoingHttpHeaders = {}) =>
  pedir(servidor, SESSAO, { method: 'POST', headers }, typeof dados === 'string' ? dados : JSON.stringify(dados));

describe('sem sessão', () => {
  const invalidos = () => [undefined, 'plataforma_sessao=', 'plataforma_sessao=inventado', INVENTADO, `outro=1; x${COOKIE}`];

  it('a página vai para a entrada, com o caminho de volta', async () => {
    const gerente = new GerenteFalso([novaSala()], await subirAplicacao());
    const servidor = await subir(gerente);
    for (const caminho of ['/_plataforma/', '/_plataforma', '/_plataforma/sala.html?a=1&b=2', '/', '/conta?volta=/x#y', '//fora.com']) {
      for (const cookie of invalidos()) {
        const { status, cabecalhos, texto } = await pedir(servidor, caminho, { headers: { ...pagina, ...(cookie && { cookie }) } });
        expect({ status, texto, destino: cabecalhos.location }, caminho).toEqual({
          status: 302, texto: '', destino: `/_plataforma/entrar.html?volta=${encodeURIComponent(caminho)}`,
        });
        expect(cabecalhos['cache-control']).toBe('no-store');
      }
    }
    const formulario = await pedir(servidor, '/salvar', { method: 'POST', headers: pagina }, 'a=1');
    expect(formulario).toMatchObject({ status: 302, cabecalhos: { location: '/_plataforma/entrar.html' } });
    expect(gerente.consultas).toBe(0);
  });

  it('a API, os outros arquivos e o que não é página recebem 401', async () => {
    const gerente = new GerenteFalso([novaSala()], await subirAplicacao());
    const servidor = await subir(gerente);
    for (const caminho of [
      '/_plataforma/', '/_plataforma/a.js', '/_plataforma/nao-existe', '/_plataforma/entrar%2Ehtml', '/x.css', '/api/x',
      API, SAUDE, SESSAO, SALAS, `${API}/chat/eventos?sala=0a1b2c3d`,
    ]) {
      for (const cookie of invalidos()) {
        const { status, cabecalhos, texto } = await pedir(servidor, caminho, { headers: cookie ? { cookie } : {} });
        expect(status, caminho).toBe(401);
        expect(JSON.parse(texto)).toEqual({ erro: expect.any(String) });
        expect(cabecalhos).not.toHaveProperty('www-authenticate');
      }
    }
    expect((await pedir(servidor, API, { headers: pagina })).status).toBe(401); // da API, nem para o navegador
    for (const caminho of [DA_SALA, SESSAO]) expect((await pedir(servidor, caminho, { method: 'DELETE', headers: {} })).status).toBe(401);
    expect(gerente.destruidas).toEqual([]);
    expect(gerente.consultas).toBe(0);
  });

  it('os caminhos e o WebSocket dos processos de apoio passam pelo mesmo acesso', async () => {
    const recebidos: IncomingMessage[] = [];
    const api = http.createServer((req, res) => { recebidos.push(req); res.end('api'); });
    api.on('upgrade', (req, socket) => { recebidos.push(req); socket.end('HTTP/1.1 101 Switching Protocols\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n\r\n'); });
    const { porta } = await escutar(api);
    const servidor = await subir(new GerenteFalso([novaSala()], { ...(await subirAplicacao()), apoio: [{ porta, caminhos: ['/api'] }] }));
    const ws = (cookie: string) => trocarBytes(servidor, upgrade('/api/ws', `Cookie: ${cookie}\r\n`));
    for (const cookie of [INVENTADO, 'a=1']) {
      expect((await pedir(servidor, '/api/x', { headers: { cookie } })).status).toBe(401);
      expect(await ws(cookie)).toMatch(/^HTTP\/1\.1 401 /);
    }
    expect(recebidos).toEqual([]);
    expect((await pedir(servidor, '/api/x')).texto).toBe('api');
    expect(await ws(`${COOKIE}; a=1`)).toMatch(/^HTTP\/1\.1 101 /);
    expect(recebidos.map(({ url, headers }) => [url, headers.cookie])).toEqual([['/api/x', undefined], ['/api/ws', 'a=1']]);
  });

  it('o login do navegador não vale mais', async () => {
    const authorization = `Basic ${Buffer.from(`${ANA.email}:${ANA.senha}`).toString('base64')}`;
    expect((await pedir(await subir(), API, { headers: { authorization } })).status).toBe(401);
  });

  it('a tela de entrada e o que ela carrega são servidos', async () => {
    const servidor = await subir();
    for (const nome of ['entrar.html', 'entrar-na-plataforma.js', 'volta.js', 'resposta.js']) {
      expect(await pedir(servidor, `/_plataforma/${nome}?volta=%2F`, { headers: pagina })).toMatchObject({ status: 200, texto: nome });
    }
  });

  it('upgrade de WebSocket: resposta 401 e socket fechado', async () => {
    const gerente = new GerenteFalso([novaSala()], await subirAplicacao());
    const servidor = await subir(gerente);
    for (const caminho of ['/ws', '/_plataforma/ws']) {
      for (const cookie of invalidos()) {
        expect(await trocarBytes(servidor, upgrade(caminho, cookie && `Cookie: ${cookie}\r\n`))).toMatch(/^HTTP\/1\.1 401 /);
      }
    }
    expect(gerente.consultas).toBe(0);
  });
});

describe('sessão', () => {
  it('entrar devolve o nome, o papel e o cookie; sair o apaga e encerra a sessão', async () => {
    const servidor = await subir();
    const { status, cabecalhos, texto } = await entrar(servidor, { email: ' ANA@exemplo.com', senha: ANA.senha });
    expect({ status, dados: JSON.parse(texto) }).toEqual({ status: 200, dados: { nome: 'Ana', papel: 'administrador' } });
    const [cookie] = cabecalhos['set-cookie']!;
    expect(cookie).toMatch(/^plataforma_sessao=[\w-]{43}; Path=\/; Max-Age=\d+; HttpOnly; SameSite=Lax$/);

    const headers = { cookie: `a=1; ${cookie!.split(';')[0]}` };
    expect(JSON.parse((await pedir(servidor, SESSAO, { headers })).texto)).toEqual({ nome: 'Ana', papel: 'administrador' });
    const saida = await pedir(servidor, SESSAO, { method: 'DELETE', headers });
    expect(saida).toMatchObject({ status: 204, texto: '' });
    expect(saida.cabecalhos['set-cookie']).toEqual(['plataforma_sessao=; Path=/; Max-Age=0; HttpOnly; SameSite=Lax']);
    expect((await pedir(servidor, SESSAO, { headers })).status).toBe(401);
    expect((await pedir(servidor, SESSAO)).status).toBe(200); // a outra sessão da Ana continua
  });

  it('por HTTPS, o cookie é Secure, conforme o protocolo que o túnel acrescentou', async () => {
    const servidor = await subir();
    for (const [protocolo, seguro] of [['https', true], ['http,https', true], ['https, http', false], ['http', false]] as const) {
      const { cabecalhos } = await entrar(servidor, ANA, { 'x-forwarded-proto': protocolo });
      expect(cabecalhos['set-cookie']![0]!.endsWith('; Secure'), protocolo).toBe(seguro);
    }
  });

  it('entrar de novo encerra a sessão que o navegador tinha', async () => {
    const servidor = await subir();
    const cookie = await novoCookie();
    expect((await entrar(servidor, { ...ANA, senha: 'senha errada' }, { cookie })).status).toBe(401);
    expect((await pedir(servidor, SESSAO, { headers: { cookie } })).status).toBe(200);
    expect((await entrar(servidor, ANA, { cookie })).status).toBe(200);
    expect((await pedir(servidor, SESSAO, { headers: { cookie } })).status).toBe(401);
  });

  it('senha errada, e-mail inexistente e usuário desativado recebem a mesma resposta, sem cookie', async () => {
    const servidor = await subir();
    const bia = await usuarios.criar({ nome: 'Bia', email: 'bia@exemplo.com', senha: ANA.senha, papel: 'cliente' });
    await usuarios.alterar(bia.id, { ativo: false });
    for (const dados of [{ ...ANA, senha: 'senha errada' }, { ...ANA, email: 'ninguem@exemplo.com' }, { ...ANA, email: bia.email }]) {
      const { status, cabecalhos, texto } = await entrar(servidor, dados);
      expect({ status, texto }).toEqual({ status: 401, texto: '{"erro":"E-mail ou senha incorretos."}' });
      expect(cabecalhos).not.toHaveProperty('set-cookie');
    }
  });

  it('senha trocada, ou usuário desativado, logo depois da conferência: a mesma resposta, e conta como falha', async () => {
    const bruno = await usuarios.criar({ nome: 'Bruno', email: 'bruno@exemplo.com', senha: ANA.senha, papel: 'cliente' });
    const autenticar = usuarios.autenticar.bind(usuarios);
    for (const mudanca of [{ senha: 'uma senha nova' }, { senha: ANA.senha, ativo: false }]) {
      const servidor = await subir(undefined, undefined, undefined, { limite: new LimiteDeTentativas(1) });
      vi.spyOn(usuarios, 'autenticar').mockImplementationOnce(async (...credenciais) => {
        const conferido = await autenticar(...credenciais);
        await usuarios.alterar(bruno.id, mudanca);
        return conferido;
      });
      const { status, cabecalhos, texto } = await entrar(servidor, { email: bruno.email, senha: ANA.senha });
      expect({ status, texto }).toEqual({ status: 401, texto: '{"erro":"E-mail ou senha incorretos."}' });
      expect(cabecalhos).not.toHaveProperty('set-cookie');
      expect(await banco.consultar('SELECT 1 FROM sessoes WHERE usuario_id = $1', [bruno.id])).toEqual([]);
      expect((await entrar(servidor, ANA)).status).toBe(429);
      await usuarios.alterar(bruno.id, { senha: ANA.senha, ativo: true });
    }
  });

  it('cópias inválidas do cookie não prendem a pessoa fora, e sair encerra a que valia', async () => {
    const servidor = await subir(new GerenteFalso([novaSala()], await subirAplicacao()));
    const cookie = await novoCookie();
    const falso = (letra: string) => `plataforma_sessao=${letra.repeat(43)}`;
    const headers = { cookie: ['plataforma_sessao=x', 'plataforma_sessao=', falso('a'), falso('a'), falso('b'), cookie, falso('c')].join('; ') };
    expect((await pedir(servidor, SESSAO, { headers })).status).toBe(200);
    expect((await pedir(servidor, '/x', { headers })).texto).toBe('app GET /x');
    const recusa = await trocarBytes(servidor, upgrade('/_plataforma/ws', `Cookie: ${headers.cookie}\r\n`));
    expect(recusa).toMatch(/^HTTP\/1\.1 404 /); // passou pela sessão
    expect((await pedir(servidor, SESSAO, { method: 'DELETE', headers })).status).toBe(204);
    expect((await pedir(servidor, SESSAO, { headers: { cookie } })).status).toBe(401);
  });

  it('um cabeçalho cheio de cópias não vira muitas consultas', async () => {
    const obter = vi.spyOn(sessoes, 'obter');
    const muitas = Array.from({ length: 100 }, (_, i) => `plataforma_sessao=${String(i).padStart(43, 'a')}`).join('; ');
    expect((await pedir(await subir(), SESSAO, { headers: { cookie: muitas } })).status).toBe(401);
    expect(obter).toHaveBeenCalledTimes(5);
  });

  it('pedido malformado, grande demais ou de outro site não chega a conferir a senha', async () => {
    const autenticar = vi.spyOn(usuarios, 'autenticar');
    const servidor = await subir();
    for (const dados of ['', '{', 'null', '[]', {}, { email: ANA.email }, { ...ANA, email: ' ' }, { ...ANA, senha: 1 }, { ...ANA, email: `${'a'.repeat(300)}@x.com` }]) {
      expect((await entrar(servidor, dados)).status).toBe(400);
    }
    expect((await entrar(servidor, { ...ANA, senha: 'x'.repeat(70_000) })).status).toBe(413);
    for (const cabecalhos of [{ 'sec-fetch-site': 'cross-site' }, { origin: 'https://outro.exemplo' }, { origin: 'null' }]) {
      expect((await entrar(servidor, ANA, cabecalhos)).status).toBe(403);
      expect((await pedir(servidor, SESSAO, { method: 'DELETE', headers: { cookie: COOKIE, ...cabecalhos } })).status).toBe(403);
    }
    expect(autenticar).not.toHaveBeenCalled();
    expect(await pedir(servidor, SESSAO, { method: 'PUT' })).toMatchObject({ status: 405, cabecalhos: { allow: 'GET, HEAD, POST, DELETE' } });
  });

  it('a aplicação recebe os cookies e o Authorization dela, sem a sessão', async () => {
    const servidor = await subir(new GerenteFalso([novaSala()], await subirAplicacao((req, res) => {
      res.setHeader('Set-Cookie', ['plataforma_sessao=trocada; Path=/', 'dela=2']);
      res.end(JSON.stringify([req.headers.cookie, req.headers.authorization]));
    })));
    const { cabecalhos, texto } = await pedir(servidor, '/x', { headers: { cookie: `a=1; ${COOKIE}; b=2`, authorization: 'Bearer z' } });
    expect(JSON.parse(texto)).toEqual(['a=1; b=2', 'Bearer z']);
    expect(cabecalhos['set-cookie']).toEqual(['dela=2']);
  });
});

/** Aplicação com um WebSocket de eco, que diz o nome dela, e uma resposta que não termina. */
async function subirAplicacaoAberta(nome = 'eco'): Promise<Endereco> {
  const aplicacao = http.createServer((_req, res) => { res.write(nome); });
  new WebSocketServer({ server: aplicacao }).on('connection', (ws) => ws.on('message', (dados) => ws.send(`${nome} ${dados}`)));
  return escutar(aplicacao);
}

/** Um WebSocket e uma resposta sem fim, abertos com a sessão do cookie. */
async function abrirConexoes(servidor: Endereco, cookie: string) {
  const headers = { cookie };
  const ws = new WebSocket(`ws://127.0.0.1:${servidor.porta}/ws`, { headers });
  encerramentos.push(() => ws.terminate());
  await once(ws, 'open');
  const pedido = http.get({ host: servidor.host, port: servidor.porta, path: '/eventos', agent: false, headers });
  pedido.on('error', () => {});
  const [resposta] = (await once(pedido, 'response')) as [IncomingMessage];
  resposta.on('error', () => {}).resume();
  return {
    ws, resposta,
    fechadas: Promise.all([ws, resposta].map((conexao) => new Promise((resolver) => conexao.once('close', resolver)))),
    async conferirAberta(nome = 'eco') {
      ws.send('oi');
      expect(String((await once(ws, 'message'))[0])).toBe(`${nome} oi`);
      expect(resposta.destroyed).toBe(false);
    },
  };
}

describe('sessão que cai durante o uso', () => {
  async function subirComAplicacaoAberta() {
    return subir(new GerenteFalso([novaSala()], await subirAplicacaoAberta()));
  }

  it.each(['desativar', 'trocar a senha', 'sair'])('%s encerra o WebSocket e a resposta sem fim, e só os dela', async (como) => {
    const servidor = await subirComAplicacaoAberta();
    const caio = await usuarios.criar({ nome: 'Caio', email: `caio-${como.length}@exemplo.com`, senha: ANA.senha, papel: 'administrador' });
    const cookie = await novoCookie(caio.id);
    const [dele, daAna] = [await abrirConexoes(servidor, cookie), await abrirConexoes(servidor, COOKIE)];
    if (como === 'desativar') await usuarios.alterar(caio.id, { ativo: false });
    else if (como === 'sair') expect((await pedir(servidor, SESSAO, { method: 'DELETE', headers: { cookie } })).status).toBe(204);
    else await usuarios.alterar(caio.id, { senha: 'outra senha longa' });
    await dele.fechadas;
    expect((await pedir(servidor, '/x', { headers: { cookie } })).status).toBe(401);
    await daAna.conferirAberta();
  });

  it('a que cai logo depois de ser consultada não deixa o WebSocket abrir', async () => {
    const servidor = await subirComAplicacaoAberta();
    const token = await novoToken();
    const obter = sessoes.obter.bind(sessoes);
    vi.spyOn(sessoes, 'obter').mockImplementationOnce(async (dela) => {
      const sessao = await obter(dela);
      await sessoes.encerrar(dela);
      return sessao;
    });
    expect(await trocarBytes(servidor, upgrade('/ws', `Cookie: plataforma_sessao=${token}\r\n`))).toMatch(/^HTTP\/1\.1 401 /);
  });

  it('a que cai enquanto o endereço da sala é procurado também não', async () => {
    const gerente = new GerenteFalso([novaSala()], await subirAplicacao());
    const servidor = await subir(gerente);
    const pendente = Promise.withResolvers<Panorama>();
    const consulta = vi.spyOn(gerente, 'consultar').mockReturnValueOnce(pendente.promise);
    const token = await novoToken();
    const resposta = trocarBytes(servidor, upgrade('/ws', `Cookie: plataforma_sessao=${token}\r\n`));
    await vi.waitFor(() => expect(consulta).toHaveBeenCalledOnce());
    await sessoes.encerrar(token);
    expect(await resposta).toBe('');
    pendente.resolve(gerente.panorama([novaSala()]));
    expect((await pedir(servidor, '/x')).status).toBe(200);
  });

  it('não guarda avisos dos pedidos que já terminaram', async () => {
    const aoCair = sessoes.aoCair.bind(sessoes);
    let abertos = 0;
    vi.spyOn(sessoes, 'aoCair').mockImplementation((...argumentos) => {
      const desistir = aoCair(...argumentos);
      abertos++;
      return () => { abertos--; desistir(); };
    });
    const servidor = await subir(new GerenteFalso([novaSala()], await subirAplicacao()));
    for (const caminho of ['/x', API, '/_plataforma/nada']) await pedir(servidor, caminho);
    await trocarBytes(servidor, upgrade('/_plataforma/ws', `Cookie: ${COOKIE}\r\n`));
    await trocarBytes(servidor, upgrade('/ws', `Cookie: ${INVENTADO}\r\n`));
    await vi.waitFor(() => expect(abertos).toBe(0));
  });
});

describe('banco fora do ar', () => {
  /** Fica entre a plataforma e o banco, para tirá-lo do ar sem tocar no contêiner. */
  async function subirComBancoInstavel(gerente: GerenteFalso) {
    const url = new URL(esquema!.url);
    const [host, porta] = [url.hostname, Number(url.port)];
    let noAr = true;
    const abertos = new Set<net.Socket>();
    const meio = await escutar(net.createServer((cliente) => {
      if (!noAr) return void cliente.destroy();
      const real = net.connect(porta, host);
      for (const [um, outro] of [[cliente, real], [real, cliente]] as const) {
        abertos.add(um);
        um.on('error', () => {}).on('close', () => { abertos.delete(um); outro.destroy(); }).pipe(outro);
      }
    }));
    url.port = String(meio.porta);
    const instavel = await abrirBanco(url.href);
    encerramentos.push(() => void instavel.fechar());
    const dele = new Sessoes(instavel);
    const deles = new Projetos(instavel, criarCifra(randomBytes(32)), raizDosProjetos);
    return {
      dependencias: {
        sessoes: dele, usuarios: new Usuarios(instavel, dele), projetos: deles,
        salas: new Salas({ banco: instavel, projetos: deles, gerente, limites: { ativas: 3, total: 8 }, pastaDeDados: join(raiz, 'dados') }),
      },
      derrubar() { noAr = false; for (const socket of abertos) socket.destroy(); },
      voltar() { noAr = true; },
    };
  }

  it('503 com texto claro, sem derrubar a plataforma, que volta sozinha com ele', async () => {
    const registro = vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const gerente = new GerenteFalso([novaSala()], await subirAplicacao());
    const { dependencias, derrubar, voltar } = await subirComBancoInstavel(gerente);
    const limite = new LimiteDeTentativas(2);
    const servidor = await subir(gerente, undefined, undefined, { ...dependencias, limite });
    expect((await pedir(servidor, CONSULTA)).status).toBe(200);
    derrubar();
    const erro = 'A plataforma está sem acesso ao banco de dados. Tente de novo em instantes.';
    for (const caminho of [API, SALAS, '/x.js', SESSAO]) {
      const { status, texto } = await pedir(servidor, caminho);
      expect({ status, dados: JSON.parse(texto) }, caminho).toEqual({ status: 503, dados: { erro } });
    }
    for (const caminho of ['/', '/_plataforma/']) {
      const { status, cabecalhos, texto } = await pedir(servidor, caminho, { headers: { cookie: COOKIE, ...pagina } });
      expect({ status, tipo: cabecalhos['content-type'] }).toEqual({ status: 503, tipo: 'text/html; charset=utf-8' });
      expect(texto).toContain(erro);
    }
    for (let i = 0; i < 3; i++) expect((await entrar(servidor, ANA)).status).toBe(503); // não contam como senha errada
    expect(await trocarBytes(servidor, upgrade('/ws', `Cookie: ${COOKIE}\r\n`))).toMatch(/^HTTP\/1\.1 503 /);
    expect((await pedir(servidor, '/_plataforma/entrar.html', { headers: pagina })).status).toBe(200);
    expect(JSON.stringify(registro.mock.calls)).not.toContain(COOKIE.split('=')[1]);
    voltar();
    expect((await pedir(servidor, CONSULTA)).status).toBe(200);
    expect((await entrar(servidor, ANA)).status).toBe(200);
  });
});

describe('arquivos da plataforma', () => {
  it('/_plataforma sem a barra redireciona, preservando a consulta', async () => {
    const servidor = await subir(new GerenteFalso([novaSala()], await subirAplicacao()));
    for (const [caminho, destino] of [
      ['/_plataforma', '/_plataforma/'],
      ['/_plataforma?a=1&b=%2F', '/_plataforma/?a=1&b=%2F'],
    ] as const) {
      const { status, cabecalhos } = await pedir(servidor, caminho);
      expect({ status, destino: cabecalhos.location }).toEqual({ status: 302, destino });
    }
    expect((await pedir(servidor, '/_plataforma%2F')).texto).toBe('app GET /_plataforma%2F');
  });

  it('GET /_plataforma/ devolve o início, e a sala tem o endereço dela', async () => {
    const servidor = await subir();
    const { status, cabecalhos, texto } = await pedir(servidor, '/_plataforma/?a=1');
    expect({ status, texto }).toEqual({ status: 200, texto: '<h1>Suas salas</h1>' });
    expect((await pedir(servidor, '/_plataforma/sala.html?sala=0a1b2c3d')).texto).toBe('<h1>Sala</h1>');
    expect(cabecalhos).toMatchObject({ 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-cache' });
  });

  it.each([
    ['a.js', 'text/javascript; charset=utf-8'],
    ['a.css', 'text/css; charset=utf-8'],
    ['a.svg', 'image/svg+xml; charset=utf-8'],
    ['a.bin', 'application/octet-stream'],
    ['pasta/b.js', 'text/javascript; charset=utf-8'],
    ['com%20espa%C3%A7o.js', 'text/javascript; charset=utf-8'],
  ])('%s sai como %s', async (arquivo, tipo) => {
    const { status, cabecalhos, texto } = await pedir(await subir(), `/_plataforma/${arquivo}`);
    expect({ status, texto }).toEqual({ status: 200, texto: decodeURIComponent(arquivo) });
    expect(cabecalhos).toMatchObject({ 'content-type': tipo, 'cache-control': 'no-cache' });
  });

  it('GET /_plataforma/../src/config.ts devolve 404', async () => {
    const servidor = await subir(new GerenteFalso([novaSala()], await subirAplicacao()));
    const { status, texto } = await pedir(servidor, '/_plataforma/../src/config.ts');
    expect(status).toBe(404);
    expect(texto).not.toContain('segredo');
    expect(texto).not.toContain('app');
  });

  it.each([
    '%2e%2e/src/config.ts', '..%2fsrc%2fconfig.ts', '%2e%2e%2Fsrc/config.ts', '..\\src\\config.ts',
    '..%5csrc%5cconfig.ts', 'pasta/../../src/config.ts', '../public-vizinha/a.js', '/a.js', './a.js', 'a.js%00',
    'a.js%00.html', '%', '%zz', '%ff', 'pasta', 'pasta/', 'a.js/', 'a.js/x', 'nao-existe.js', 'fora.js',
    'vizinha/a.js', 'x'.repeat(5000), 'api', 'api/', 'api/outra', 'api/sala/', 'api/../sala.html',
  ])('/_plataforma/%s devolve 404 e não vai para o proxy', async (caminho) => {
    const servidor = await subir(new GerenteFalso([novaSala()], await subirAplicacao()));
    const { status, texto } = await pedir(servidor, `/_plataforma/${caminho}`);
    expect(status).toBe(404);
    expect(JSON.parse(texto)).toEqual({ erro: expect.any(String) });
  });

  it('HEAD devolve os cabeçalhos sem o corpo; outro método, 405 com Allow', async () => {
    const servidor = await subir();
    const cabeca = await pedir(servidor, '/_plataforma/a.js', { method: 'HEAD' });
    expect(cabeca).toMatchObject({ status: 200, texto: '', cabecalhos: { 'content-length': '4' } });
    const post = await pedir(servidor, '/_plataforma/a.js', { method: 'POST' });
    expect(post).toMatchObject({ status: 405, cabecalhos: { allow: 'GET, HEAD' } });
  });
});

describe('API da sala', () => {
  it('GET api/sala devolve a sala pedida, com tudo o que o administrador vê, e diz se é a ativa da sessão', async () => {
    const outra = novaSala({ id: 'bbbbbbb2', estado: 'pausada' });
    const servidor = await subir(new GerenteFalso([novaSala(), outra]));
    const { status, texto, cabecalhos } = await pedir(servidor, `${CONSULTA}&t=1`);
    expect(status).toBe(200);
    expect(cabecalhos['content-type']).toBe('application/json; charset=utf-8');
    expect(JSON.parse((await pedir(servidor, `${API}?sala=${outra.id}`)).texto)).toMatchObject({ id: outra.id, estado: 'pausada', ativa: false });
    expect(JSON.parse(texto)).toEqual({
      ...novaSala(), projetoNome: 'Projeto Demonstração', usadaEm: expect.any(String), minha: true, comAgente: true, ativa: true,
      comDadosFicticios: true, comDemonstracao: true, donoNome: 'Ana', tetoUsd: 10, gastoUsd: 0,
    });
  });

  it('GET api/sala diz por onde a aplicação pode começar só na pronta, e só se não for a página inicial', async () => {
    const parada = novaSala({ id: 'bbbbbbb2', estado: 'pausada' });
    const gerente = new GerenteFalso([novaSala(), parada], { host: '127.0.0.1', porta: 1 });
    const consultar = gerente.consultar.bind(gerente);
    gerente.consultar = async () => {
      const panorama = await consultar();
      return { ...panorama, salas: panorama.salas.map((item) => (item.prontidao ? { ...item, prontidao: { caminho: '/docs/', status: 200 } } : item)) };
    };
    const servidor = await subir(gerente);
    expect(JSON.parse((await pedir(servidor, CONSULTA)).texto)).toMatchObject({ caminho: '/docs/' });
    expect(JSON.parse((await pedir(servidor, `${API}?sala=${parada.id}`)).texto)).not.toHaveProperty('caminho');
  });

  it('GET api/sala responde o mesmo 404 para id ausente, inválido, inexistente, de sala encerrada e de outra pessoa', async () => {
    const gerente = new GerenteFalso([novaSala(), novaSala({ id: 'bbbbbbb2' }), novaSala({ id: 'ccccccc3' })]);
    const servidor = await subir(gerente);
    const bia = await novoCliente('bia-da-tela');
    await registrar([novaSala({ id: 'bbbbbbb2' })], bia.id);
    const cookie = await novoCookie(bia.id, 'bbbbbbb2');
    await pedir(servidor, `${SALAS}/bbbbbbb2`, { method: 'DELETE', headers: { cookie } });
    const respostas = [];
    for (const consulta of ['', '?sala=', '?sala=../x', '?sala=0A1B2C3D', '?sala=ffffffff', '?sala=bbbbbbb2', '?sala=0a1b2c3d', '?sala=ccccccc3']) {
      const { status, texto, cabecalhos: { date: _hora, ...cabecalhos } } = await pedir(servidor, `${API}${consulta}`, { headers: { cookie } });
      respostas.push({ status, texto, cabecalhos });
    }
    expect(respostas[0]).toMatchObject({ status: 404, texto: '{"erro":"Sala não encontrada."}' });
    for (const resposta of respostas) expect(resposta).toEqual(respostas[0]);
  });

  it('responde 503 em português se o Incus falha ou não responde no prazo, com o detalhe só no console', async () => {
    const registro = vi.spyOn(console, 'error').mockImplementation(() => {});
    const gerente = new GerenteFalso([novaSala()]);
    const servidor = await subir(gerente, undefined, 50);
    for (const resposta of [() => new Promise<never>(() => {}), async () => { throw new Error('detalhe interno'); }]) {
      vi.spyOn(gerente, 'listar').mockImplementationOnce(resposta);
      const { status, texto } = await pedir(servidor, CONSULTA);
      expect({ status, dados: JSON.parse(texto) }).toEqual({
        status: 503, dados: { erro: 'Não foi possível consultar as salas agora. Tente de novo em instantes.' },
      });
    }
    expect(registro).toHaveBeenCalledTimes(2);
    expect((await pedir(servidor, CONSULTA)).status).toBe(200);
  });

  it('POST api/salas abre, devolve 202 e já entra nela', async () => {
    const gerente = new GerenteFalso();
    const servidor = await subir(gerente);
    const { status, texto } = await abrirSala(servidor);
    expect(status).toBe(202);
    const sala = JSON.parse(texto);
    expect(sala).toMatchObject({ estado: 'criando', etapa: 'vm', projetoNome: 'Projeto Demonstração', minha: true, comAgente: true });
    expect(gerente.criadas).toEqual([{ id: sala.id, projetoId: 'demo' }]);
    expect(JSON.parse((await pedir(servidor, `${API}?sala=${sala.id}`)).texto)).toMatchObject({ id: sala.id, ativa: true });
  });

  it('POST api/salas recusa corpo inválido, projeto desconhecido, sem imagem base e sem capacidade, dizendo o motivo', async () => {
    const gerente = new GerenteFalso();
    const servidor = await subir(gerente, undefined, undefined, { limites: { ativas: 1 } });
    for (const corpo of ['', '{', 'null', '{}', '{"projetoId":1}']) {
      expect((await pedir(servidor, SALAS, { method: 'POST' }, corpo)).status, corpo).toBe(400);
    }
    expect((await pedir(servidor, SALAS, { method: 'POST' }, 'x'.repeat(70_000))).status).toBe(413);
    const recusa = async (projetoId: string) => {
      const { status, texto } = await abrirSala(servidor, projetoId);
      return [status, JSON.parse(texto).erro];
    };
    expect(await recusa('nao-existe')).toEqual([404, 'Projeto não encontrado.']);
    expect(await recusa('outro')).toEqual([409, 'Este projeto ainda não está pronto para abrir salas. Fale com a equipe.']);
    await abrirSala(servidor);
    expect(await recusa('demo')).toEqual([409, 'Não há capacidade para outra sala agora. Tente de novo mais tarde.']);
    expect(gerente.criadas).toHaveLength(1);
  });

  it('DELETE api/salas/<id> encerra, e a sessão fica sem sala', async () => {
    const gerente = new GerenteFalso([novaSala()]);
    const servidor = await subir(gerente);
    expect(await pedir(servidor, DA_SALA, { method: 'DELETE' })).toMatchObject({ status: 200, texto: '{"alteracoes":"guardadas"}' });
    expect(gerente.destruidas).toEqual(['0a1b2c3d']);
    expect((await pedir(servidor, CONSULTA)).status).toBe(404);
    expect((await pedir(servidor, SAUDE)).status).toBe(404);
    expect((await pedir(servidor, DA_SALA, { method: 'DELETE' })).status).toBe(404);
    expect(gerente.destruidas).toHaveLength(1);
  });

  it('GET api/salas traz as salas e os projetos que a pessoa pode abrir', async () => {
    const servidor = await subir(new GerenteFalso([novaSala()]));
    const { status, texto } = await pedir(servidor, SALAS);
    expect(status).toBe(200);
    expect(JSON.parse(texto)).toMatchObject({
      salas: [{ id: novaSala().id, estado: 'pronta' }],
      projetos: [{ id: 'outro', nome: 'Outro' }, { id: 'demo', nome: 'Projeto Demonstração' }],
      semVaga: false,
    });
  });

  it('GET api/salas marca o projeto que nunca ficou pronto; o que já tem versão aprovada, não, nem no meio de uma troca de imagem', async () => {
    const servidor = await subir(new GerenteFalso()); // só há imagem do "demo"
    const marcados = async () => JSON.parse((await pedir(servidor, SALAS)).texto).projetos;
    expect(await marcados()).toEqual([{ id: 'outro', nome: 'Outro', semPreparo: true }, { id: 'demo', nome: 'Projeto Demonstração' }]);
    await banco.consultar(`UPDATE projetos SET imagem = 'v1' WHERE id = 'outro'`);
    expect(await marcados()).toEqual([{ id: 'outro', nome: 'Outro' }, { id: 'demo', nome: 'Projeto Demonstração' }]);
    await banco.consultar(`UPDATE projetos SET imagem = NULL WHERE id = 'outro'`);
  });

  it('GET api/salas diz quando as vagas acabaram, e continua trazendo as salas da pessoa', async () => {
    const servidor = await subir(new GerenteFalso([novaSala()]), undefined, undefined, { limites: { ativas: 1 } });
    expect(JSON.parse((await pedir(servidor, SALAS)).texto)).toMatchObject({ salas: [{ id: novaSala().id }], semVaga: true });
  });

  it('muitos inícios abertos fazem uma consulta só ao Incus', async () => {
    const gerente = new GerenteFalso([novaSala()]);
    const servidor = await subir(gerente);
    await Promise.all(Array.from({ length: 10 }, () => pedir(servidor, SALAS)));
    await pedir(servidor, SALAS);
    expect(gerente.consultas).toBe(1);
  });

  it('método não suportado: 405 com Allow', async () => {
    const servidor = await subir();
    for (const [caminho, method, allow] of [
      [API, 'DELETE', 'GET, HEAD'], [API, 'POST', 'GET, HEAD'], [SAUDE, 'POST', 'GET, HEAD'], [SALAS, 'DELETE', 'GET, HEAD, POST'],
      [DA_SALA, 'GET', 'DELETE'], [`${DA_SALA}/entrar`, 'GET', 'POST'],
    ] as const) {
      expect(await pedir(servidor, caminho, { method }), caminho).toMatchObject({ status: 405, cabecalhos: { allow } });
    }
  });

  it('nenhuma recusa mostra ao cliente detalhe do Incus, valores ou versão', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const gerente = new GerenteFalso([novaSala({ estado: 'pausada' })]);
    const servidor = await subir(gerente);
    const bia = await novoCliente('bia-das-falhas');
    await registrar([novaSala()], bia.id);
    const headers = { cookie: await novoCookie(bia.id) };
    const tecnico = async () => { throw new Error('incus: branch main abc US$ 1'); };
    Object.assign(gerente, { criar: tecnico, retomar: tecnico, destruir: tecnico });
    const respostas = [
      await abrirSala(servidor, 'demo', headers),
      await pedir(servidor, `${DA_SALA}/retomar`, { method: 'POST', headers }),
      await pedir(servidor, DA_SALA, { method: 'DELETE', headers }),
    ];
    expect(JSON.parse((await pedir(servidor, SAUDE, { headers })).texto)).toEqual({ pronta: false, pausada: true });
    gerente.consultar = tecnico;
    for (const caminho of [CONSULTA, `${API}/demonstracao?sala=${novaSala().id}`, `${API}/chat/eventos?sala=${novaSala().id}`]) {
      respostas.push(await pedir(servidor, caminho, { headers }));
    }
    for (const { status, texto } of respostas) {
      expect(status).toBeGreaterThanOrEqual(500);
      expect(texto).not.toMatch(/incus|branch|abc|US\$/);
    }
  });

  describe('pedido que altera a sala vindo de outra origem', () => {
    const publico = { host: 'salas.ngrok.app', 'x-forwarded-host': 'salas.ngrok.app', 'x-forwarded-proto': 'https' };

    async function alterar(cabecalhos: http.OutgoingHttpHeaders) {
      const gerente = new GerenteFalso([novaSala({ estado: 'pausada' })], { host: '10.77.0.5', porta: 5133 });
      let usos = 0;
      const servidor = await subir(gerente, undefined, undefined, { usou: () => usos++ });
      const headers = { cookie: COOKIE, ...cabecalhos };
      const respostas = [
        await abrirSala(servidor, 'demo', headers),
        await pedir(servidor, `${DA_SALA}/entrar`, { method: 'POST', headers }),
        await pedir(servidor, `${DA_SALA}/retomar`, { method: 'POST', headers }),
        await pedir(servidor, `${API}/uso?sala=${novaSala().id}`, { method: 'POST', headers }),
        await pedir(servidor, DA_SALA, { method: 'DELETE', headers }),
      ];
      return { respostas, chamadas: gerente.criadas.length + gerente.destruidas.length + gerente.retomadas.length, usos };
    }

    it.each<http.OutgoingHttpHeaders>([
      { 'sec-fetch-site': 'cross-site' },
      { 'sec-fetch-site': 'same-site' },
      { 'sec-fetch-site': 'cross-site', ...publico, origin: 'https://salas.ngrok.app' },
      { ...publico, origin: 'https://outro.exemplo' },
      { host: 'localhost:8080', origin: 'http://localhost:3000' },
      { origin: 'null' },
    ])('%j: 403, sem chamar o gerente', async (cabecalhos) => {
      const { respostas, chamadas, usos } = await alterar(cabecalhos);
      for (const { status, texto } of respostas) {
        expect(status).toBe(403);
        expect(JSON.parse(texto)).toEqual({ erro: expect.any(String) });
      }
      expect([chamadas, usos]).toEqual([0, 0]);
    });

    it.each<http.OutgoingHttpHeaders>([
      {},
      { 'sec-fetch-site': 'same-origin', ...publico, origin: 'https://salas.ngrok.app' },
      { ...publico, origin: 'https://salas.ngrok.app' },
      { ...publico, host: 'localhost:8080', origin: 'https://salas.ngrok.app' },
      { host: 'localhost:8080', origin: 'http://localhost:8080' },
    ])('%j: permitido', async (cabecalhos) => {
      const { respostas, chamadas, usos } = await alterar(cabecalhos);
      expect(respostas.map(({ status }) => status)).toEqual([202, 204, 204, 204, 200]);
      expect(chamadas).toBe(3);
      expect(usos).toBeGreaterThan(0);
    });

    it('a consulta continua permitida', async () => {
      const headers = { cookie: COOKIE, 'sec-fetch-site': 'cross-site' };
      expect((await pedir(await subir(), SALAS, { headers })).status).toBe(200);
    });
  });

  it('erro inesperado: 500 em português, com o detalhe só no console, e o servidor segue atendendo', async () => {
    const registro = vi.spyOn(console, 'error').mockImplementation(() => {});
    const gerente = new GerenteFalso([novaSala()]);
    const falha = new Error('detalhe interno');
    gerente.criar = gerente.destruir = async () => { throw falha; };
    const servidor = await subir(gerente);
    // O endereço pedido não é interpretado como formato no console.
    const caminho = `${SALAS}?%s%o`;
    const abertura = await pedir(servidor, caminho, { method: 'POST' }, '{"projetoId":"demo"}');
    expect(abertura.status).toBe(500);
    expect(JSON.parse(abertura.texto)).toEqual({ erro: expect.any(String) });
    expect(registro).toHaveBeenLastCalledWith('Falha ao atender %s %s:', 'POST', caminho, falha);
    // Encerrar tem uma resposta própria, que diz que a sala continua lá.
    const encerramento = await pedir(servidor, DA_SALA, { method: 'DELETE' });
    expect([encerramento.status, JSON.parse(encerramento.texto)])
      .toEqual([503, { erro: 'Não foi possível encerrar a sala agora. Tente de novo em instantes.' }]);
    expect(abertura.texto + encerramento.texto).not.toContain('detalhe interno');
    expect(registro).toHaveBeenCalledTimes(2);
    expect((await pedir(servidor, CONSULTA)).status).toBe(200);
  });
});

describe('saude', () => {
  const pronta = async (servidor: Endereco) => {
    const { status, texto } = await pedir(servidor, SAUDE);
    expect(status).toBe(200);
    return JSON.parse(texto);
  };

  it('saude devolve pronta: true só com sala pronta e a prontidão respondendo o status esperado', async () => {
    const destino = { host: '10.77.0.5', porta: 5133 };
    const verificar = vi.fn<Verificar>(async () => 200);
    expect(await pronta(await subir(new GerenteFalso([novaSala()], destino), verificar))).toEqual({ pronta: true });
    expect(verificar).toHaveBeenCalledExactlyOnceWith(destino, '/conta/entrar');

    expect((await pedir(await subir(new GerenteFalso([], destino)), SAUDE)).status).toBe(404); // não há de que dizer
    for (const salas of [[novaSala({ estado: 'criando' })], [novaSala({ estado: 'falhou' })]]) {
      expect(await pronta(await subir(new GerenteFalso(salas, destino)))).toEqual({ pronta: false });
    }
    const gerente = new GerenteFalso([novaSala()], destino);
    expect(await pronta(await subir(gerente, async () => 503))).toEqual({ pronta: false });
    expect(await pronta(await subir(gerente, async () => undefined))).toEqual({ pronta: false });
    expect(await pronta(await subir(gerente, async () => { throw new Error('x'); }))).toEqual({ pronta: false });
  });

  it('saude devolve pronta: false quando a prontidão não responde em 1 s', async () => {
    const gerente = new GerenteFalso([novaSala()], { host: '10.77.0.5', porta: 5133 });
    const servidor = await subir(gerente, () => new Promise(() => {}));
    const inicio = performance.now();
    expect(await pronta(servidor)).toEqual({ pronta: false });
    const duracao = performance.now() - inicio;
    expect(duracao).toBeGreaterThan(900);
    expect(duracao).toBeLessThan(2000);
  });

  it('o limite de 1 s cobre também a consulta do destino', async () => {
    const gerente = new GerenteFalso([novaSala()]);
    gerente.consultar = () => new Promise(() => {});
    const servidor = await subir(gerente);
    const inicio = performance.now();
    expect(await pronta(servidor)).toEqual({ pronta: false });
    expect(performance.now() - inicio).toBeLessThan(2000);
  });
});

describe('entrega ao proxy', () => {
  it('qualquer caminho fora de /_plataforma/ vai para o proxy', async () => {
    const servidor = await subir(new GerenteFalso([novaSala()], await subirAplicacao()));
    for (const caminho of ['/conta/entrar', '/', '/a/_plataforma/', '//x', '/?u=/_plataforma/']) {
      expect((await pedir(servidor, caminho)).texto).toBe(`app GET ${caminho}`);
    }
    expect((await pedir(servidor, '/x', { method: 'DELETE' })).texto).toBe('app DELETE /x');
  });

  it('caminho /_plataformaX não é da plataforma e vai para o proxy', async () => {
    const servidor = await subir(new GerenteFalso([novaSala()], await subirAplicacao()));
    expect((await pedir(servidor, '/_plataformaX')).texto).toBe('app GET /_plataformaX');
  });

  it('sem sala, leva a página à plataforma', async () => {
    const { status, cabecalhos } = await pedir(await subir(), '/', {
      headers: { cookie: COOKIE, accept: 'text/html' },
    });
    expect({ status, destino: cabecalhos.location }).toEqual({ status: 302, destino: '/_plataforma/' });
  });

  it('entende req.url na forma absoluta', async () => {
    const servidor = await subir(new GerenteFalso([novaSala()], await subirAplicacao()));
    expect((await pedir(servidor, 'http://sala/_plataforma/')).texto).toBe('<h1>Suas salas</h1>');
    expect((await pedir(servidor, 'HTTP://sala:80/_plataforma/../src/config.ts')).status).toBe(404);
    expect((await pedir(servidor, 'http://sala/conta?a=1')).texto).toBe('app GET /conta?a=1');
    expect((await pedir(servidor, 'http://sala?a=1')).texto).toBe('app GET /?a=1');
  });

  it('WebSocket com sessão chega à aplicação', async () => {
    const aplicacao = http.createServer();
    new WebSocketServer({ server: aplicacao }).on('connection', (ws) => {
      ws.on('message', (dados) => ws.send(`eco ${dados}`));
    });
    const { porta } = await subir(new GerenteFalso([novaSala()], await escutar(aplicacao)));
    const cliente = new WebSocket(`ws://127.0.0.1:${porta}/ws`, { headers: { cookie: COOKIE } });
    await once(cliente, 'open');
    cliente.send('oi');
    expect(String((await once(cliente, 'message'))[0])).toBe('eco oi');
    cliente.close();
    await once(cliente, 'close');
  });

  it('upgrade sob /_plataforma/ devolve 404 e fecha o socket', async () => {
    const gerente = new GerenteFalso([novaSala()], await subirAplicacao());
    const servidor = await subir(gerente);
    for (const caminho of ['/_plataforma/', API, '/_plataforma/../ws', 'http://sala/_plataforma/ws']) {
      expect(await trocarBytes(servidor, upgrade(caminho, `Cookie: ${COOKIE}\r\n`)))
        .toMatch(/^HTTP\/1\.1 404 /);
    }
    expect(gerente.consultas).toBe(0);
  });
});

describe('destino memorizado', () => {
  it('pedidos simultâneos e seguidos usam uma consulta só, que vale por 1 s', async () => {
    const gerente = new GerenteFalso([novaSala()], await subirAplicacao());
    const servidor = await subir(gerente);
    await Promise.all(Array.from({ length: 10 }, () => pedir(servidor, '/a.js')));
    await pedir(servidor, '/b.js');
    expect(gerente.consultas).toBe(1);
    await new Promise((resolver) => setTimeout(resolver, 1050));
    await pedir(servidor, '/c.js');
    await vi.waitFor(() => expect(gerente.consultas).toBe(2)); // em segundo plano: a resposta sai antes
  });

  it('é descartado ao encerrar', async () => {
    const servidor = await subir(new GerenteFalso([novaSala()], await subirAplicacao()));
    expect((await pedir(servidor, '/x')).status).toBe(200);
    await pedir(servidor, DA_SALA, { method: 'DELETE' });
    expect((await pedir(servidor, '/x')).status).toBe(404);
  });

  it('consulta que não termina no prazo conta como falha e não fica memorizada', async () => {
    const registro = vi.spyOn(console, 'error').mockImplementation(() => {});
    const gerente = new GerenteFalso([novaSala()], await subirAplicacao());
    const servidor = await subir(gerente, undefined, 50);
    vi.spyOn(gerente, 'listar').mockReturnValueOnce(new Promise(() => {}));
    expect((await pedir(servidor, '/x')).status).toBe(502);
    expect(registro).toHaveBeenCalledOnce();
    expect((await pedir(servidor, '/x')).status).toBe(200);
  });

  it('registra no console uma linha por consulta falha, não por pedido', async () => {
    const registro = vi.spyOn(console, 'error').mockImplementation(() => {});
    const gerente = new GerenteFalso([novaSala()], await subirAplicacao());
    const servidor = await subir(gerente);
    const pendente = Promise.withResolvers<Sala[]>();
    const listar = vi.spyOn(gerente, 'listar').mockReturnValueOnce(pendente.promise);
    let recebidos = 0;
    const respostas = Array.from({ length: 5 }, () => pedir(servidor, '/x').finally(() => { recebidos++; }));
    await vi.waitFor(() => expect(listar).toHaveBeenCalledOnce());
    await new Promise((resolver) => setTimeout(resolver, 100)); // os cinco pedidos chegam ao servidor
    expect(recebidos).toBe(0);
    pendente.reject(new Error('incus\nfora do ar'));
    expect((await Promise.all(respostas)).map(({ status }) => status)).toEqual([502, 502, 502, 502, 502]);
    expect(registro).toHaveBeenCalledExactlyOnceWith('Falha ao consultar as salas no Incus: %s', 'incus fora do ar');
  });

  it('consulta que falha não fica memorizada', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const gerente = new GerenteFalso([novaSala()], await subirAplicacao());
    const servidor = await subir(gerente);
    vi.spyOn(gerente, 'listar').mockRejectedValueOnce(new Error('incus fora do ar'));
    expect((await pedir(servidor, '/x')).status).toBe(502);
    expect((await pedir(servidor, '/x')).status).toBe(200);
  });

  describe('com o endereço já conhecido', () => {
    const vencer = () => new Promise((resolver) => setTimeout(resolver, 1050));

    async function subirConhecendo(prazoDaConsultaMs?: number) {
      const registro = vi.spyOn(console, 'error').mockImplementation(() => {});
      const gerente = new GerenteFalso([novaSala()], await subirAplicacao());
      const servidor = await subir(gerente, undefined, prazoDaConsultaMs);
      expect((await pedir(servidor, '/x')).status).toBe(200);
      return { gerente, servidor, registro };
    }

    async function esperarNoAr(servidor: Endereco) {
      const inicio = performance.now();
      expect(JSON.parse((await pedir(servidor, SAUDE)).texto)).toEqual({ pronta: true });
      expect((await pedir(servidor, '/x')).texto).toBe('app GET /x');
      expect(performance.now() - inicio).toBeLessThan(900);
    }

    it('listagem que não responde mantém a saúde e o proxy no ar, com uma só revalidação', async () => {
      const { gerente, servidor } = await subirConhecendo();
      const listar = vi.spyOn(gerente, 'listar').mockReturnValue(new Promise(() => {}));
      await vencer();
      await esperarNoAr(servidor);
      await vencer();
      await esperarNoAr(servidor);
      expect(listar).toHaveBeenCalledOnce();
    });

    it('listagem que falha ou passa do prazo mantém a saúde e o proxy no ar', async () => {
      const { gerente, servidor, registro } = await subirConhecendo(50);
      const listar = vi.spyOn(gerente, 'listar').mockRejectedValueOnce(new Error('incus fora do ar'));
      listar.mockReturnValue(new Promise(() => {}));
      for (const falhas of [1, 2]) {
        await vencer();
        await esperarNoAr(servidor);
        await vi.waitFor(() => expect(registro).toHaveBeenCalledTimes(falhas));
        await esperarNoAr(servidor);
        expect(listar).toHaveBeenCalledTimes(falhas);
      }
    });

    it.each([
      ['não existe mais', [], 404],
      ['não está pronta', [novaSala({ estado: 'falhou' })], 200],
    ])('revalidação que conclui que a sala %s descarta o endereço', async (_caso, salas, saude) => {
      const { gerente, servidor } = await subirConhecendo();
      gerente.salas = salas;
      await vencer();
      // Dispara a revalidação; se ela descobrir que a sala acabou, a resposta em andamento cai junto.
      await pedir(servidor, '/x').catch(() => {});
      await vi.waitFor(async () => expect((await pedir(servidor, '/x')).status).toBe(404));
      const { status, texto } = await pedir(servidor, SAUDE);
      expect(status).toBe(saude);
      if (status === 200) expect(JSON.parse(texto)).toEqual({ pronta: false });
    });

    it('revalidação iniciada antes do DELETE não ressuscita o endereço', async () => {
      const { gerente, servidor } = await subirConhecendo();
      const pendente = Promise.withResolvers<Panorama>();
      const consulta = vi.spyOn(gerente, 'consultar').mockReturnValueOnce(pendente.promise);
      await vencer();
      await esperarNoAr(servidor);
      expect(consulta).toHaveBeenCalledOnce();
      await pedir(servidor, DA_SALA, { method: 'DELETE' });
      expect((await pedir(servidor, '/x')).status).toBe(404);
      pendente.resolve(gerente.panorama([novaSala()]));
      await new Promise((resolver) => setImmediate(resolver));
      expect((await pedir(servidor, '/x')).status).toBe(404);
    });
  });

  it('a verificação da aplicação tem 1 s só dela, mesmo com a consulta do destino demorada', async () => {
    const gerente = new GerenteFalso([novaSala()], await subirAplicacao());
    const espera = (ms: number) => new Promise((resolver) => setTimeout(resolver, ms));
    vi.spyOn(gerente, 'listar').mockImplementation(async () => (await espera(600), gerente.salas));
    const servidor = await subir(gerente, async () => (await espera(600), 200));
    expect(JSON.parse((await pedir(servidor, SAUDE)).texto)).toEqual({ pronta: true });
  });
});

describe('limite de tentativas de login', () => {
  const de = (origem: string) => ({ 'x-forwarded-for': origem });
  const errada = (email = ANA.email) => ({ email, senha: 'senha errada' });

  function comRelogio() {
    const relogio = { agora: 0 };
    return { relogio, limite: new LimiteDeTentativas(undefined, undefined, () => relogio.agora) };
  }

  it('10 falhas em 5 minutos bloqueiam a origem, qualquer que seja o e-mail', async () => {
    const { relogio, limite } = comRelogio();
    const servidor = await subir(undefined, undefined, undefined, { limite });
    for (let i = 0; i < 10; i++) {
      // O começo do cabeçalho é escolhido por quem pede; só o fim é do túnel.
      expect((await entrar(servidor, errada(`e${i}@exemplo.com`), de(`9.9.9.${i}, 1.1.1.1`))).status).toBe(401);
    }
    const autenticar = vi.spyOn(usuarios, 'autenticar');
    const { status, cabecalhos, texto } = await entrar(servidor, ANA, de('1.1.1.1'));
    expect({ status, espera: cabecalhos['retry-after'] }).toEqual({ status: 429, espera: '300' });
    expect(JSON.parse(texto)).toEqual({ erro: 'Muitas tentativas de login. Espere alguns minutos e tente de novo.' });
    expect(autenticar).not.toHaveBeenCalled();
    expect((await pedir(servidor, SALAS, { headers: { cookie: COOKIE, ...de('1.1.1.1') } })).status).toBe(200); // quem já entrou continua
    expect((await entrar(servidor, ANA, de('1.1.1.2'))).status).toBe(200);
    expect((await entrar(servidor, ANA)).status).toBe(200); // sem o cabeçalho, vale o endereço da conexão
    relogio.agora = 300_000;
    expect((await entrar(servidor, ANA, de('1.1.1.1'))).status).toBe(200);
  });

  it('10 falhas no mesmo e-mail o bloqueiam, qualquer que seja a origem ou a caixa', async () => {
    const servidor = await subir();
    for (let i = 0; i < 10; i++) {
      expect((await entrar(servidor, errada(i % 2 ? ANA.email : ' ANA@Exemplo.com'), de(`1.1.1.${i}`))).status).toBe(401);
    }
    expect((await entrar(servidor, ANA, de('2.2.2.2'))).status).toBe(429);
    expect((await entrar(servidor, errada('outro@exemplo.com'), de('2.2.2.2'))).status).toBe(401);
  });

  it('IPv6 conta pelo /64', async () => {
    const servidor = await subir();
    for (let i = 0; i < 10; i++) await entrar(servidor, errada(`e${i}@exemplo.com`), de(`2001:db8:1:2:${i}::1`));
    expect((await entrar(servidor, ANA, de('2001:0db8:1:2:ffff::9'))).status).toBe(429);
    expect((await entrar(servidor, ANA, de('2001:db8:1:3::1'))).status).toBe(200);
  });

  it('tentativas simultâneas não passam juntas pelo limite', async () => {
    const autenticar = vi.spyOn(usuarios, 'autenticar');
    const servidor = await subir();
    const respostas = await Promise.all(Array.from({ length: 15 }, () => entrar(servidor, errada())));
    expect(respostas.map(({ status }) => status).sort()).toEqual([...Array(10).fill(401), ...Array(5).fill(429)]);
    expect(autenticar).toHaveBeenCalledTimes(10);
  });

  it('o login certo zera a conta do e-mail, mas não a da origem', async () => {
    const servidor = await subir();
    const falhar = async (vezes: number, origem: string, email?: string) => {
      for (let i = 0; i < vezes; i++) await entrar(servidor, errada(email), de(origem));
    };
    await falhar(9, '1.1.1.1');
    expect((await entrar(servidor, ANA, de('1.1.1.1'))).status).toBe(200);
    await falhar(9, '1.1.1.2');
    expect((await entrar(servidor, ANA, de('1.1.1.2'))).status).toBe(200);
    await falhar(1, '1.1.1.1', 'outro@exemplo.com'); // a décima daquela origem
    expect((await entrar(servidor, ANA, de('1.1.1.1'))).status).toBe(429);
  });
});

describe('chat', () => {
  const OUTRA = '22222222';
  const SALA = `?sala=${novaSala().id}`;
  const CHAT = `${API}/chat${SALA}`;
  const INTERROMPER = `${API}/chat/interromper${SALA}`;
  const EVENTOS = `${API}/chat/eventos${SALA}`;
  const fim: EventoGuardado = {
    n: 2, quando: 'q', tipo: 'fim', situacao: 'concluido', custoUsd: 0, custoDaSalaUsd: 0, duracaoMs: 1,
  };

  async function montar(outras: Partial<DependenciasDoServidor> = {}) {
    const conversa = new ConversaFalsa();
    const servico = await subirServico(conversa);
    const contas = new ContasFalsas();
    const chat = new Chat({
      contas,
      pastaDeDados: mkdtempSync(join(raiz, 'dados-')),
      conectar: () => new ClienteDoAgente(servico.endereco, TOKEN, { esperaInicialMs: 10, esperaMaximaMs: 40 }),
    });
    encerramentos.push(() => {
      for (const id of [novaSala().id, OUTRA]) chat.encerrar(id);
      void servico.parar().catch(() => {});
    });
    const gerente = new GerenteFalso([novaSala()], { host: '10.77.0.5', porta: 5133 });
    return { conversa, servico, gerente, chat, contas, servidor: await subir(gerente, undefined, undefined, { chat, ...outras }) };
  }

  /** Abre o SSE e junta o que chegar. */
  async function abrir({ host, porta }: Endereco, path = EVENTOS, headers: http.OutgoingHttpHeaders = {}) {
    const pedido = http.get({ host, port: porta, path, agent: false, headers: { cookie: COOKIE, ...headers } });
    encerramentos.push(() => pedido.destroy());
    const [resposta] = (await once(pedido, 'response')) as [IncomingMessage];
    const tela = { texto: '', resposta, terminou: false, sair: () => pedido.destroy() };
    pedido.on('error', () => {});
    resposta.on('error', () => {});
    resposta.setEncoding('utf8').on('data', (pedaco: string) => { tela.texto += pedaco; });
    resposta.on('end', () => { tela.terminou = true; });
    return tela;
  }

  const bloco = (evento: EventoGuardado) => `id: ${evento.n}\ndata: ${JSON.stringify(evento)}\n\n`;
  const postar = (servidor: Endereco, corpo: string, headers: http.OutgoingHttpHeaders = {}) =>
    pedir(servidor, CHAT, { method: 'POST', headers: { cookie: COOKIE, ...headers } }, corpo);

  it('SSE: cabeçalhos, algo logo ao abrir, conexão, guardados com id e passageiros sem', async () => {
    const { conversa, servidor } = await montar();
    const tela = await abrir(servidor);
    expect(tela.resposta.statusCode).toBe(200);
    expect(tela.resposta.headers).toMatchObject({
      'content-type': 'text/event-stream; charset=utf-8', 'cache-control': 'no-cache, no-transform', 'x-accel-buffering': 'no',
    });
    await vi.waitFor(() => expect(tela.texto).toContain('event: conexao\ndata: {"agente":true}\n\n'));
    expect(tela.texto).toMatch(/^: /);
    conversa.emitir(eventoDePedido(1, 'duas\nlinhas'), { tipo: 'parcial', texto: 'o\nlá' });
    await vi.waitFor(() => expect(tela.texto).toContain('data: {"tipo":"parcial","texto":"o\\nlá"}\n\n'));
    expect(tela.texto).toContain(`${bloco(eventoDePedido(1, 'duas\nlinhas'))}data: {"tipo":"parcial"`);
  });

  it('retoma por ?desde= e por Last-Event-ID, que vale mais', async () => {
    const { conversa, chat, gerente, servidor } = await montar();
    conversa.eventos = [eventoDePedido(1), fim];
    chat.acompanhar(novaSala(), gerente.destino!);
    const completa = await abrir(servidor);
    await vi.waitFor(() => expect(completa.texto).toContain(bloco(eventoDePedido(1)) + bloco(fim)));
    const porConsulta = await abrir(servidor, `${EVENTOS}&desde=1`);
    await vi.waitFor(() => expect(porConsulta.texto).toContain(bloco(fim)));
    expect(porConsulta.texto).not.toContain('id: 1\n');
    const porCabecalho = await abrir(servidor, `${EVENTOS}&desde=0`, { 'last-event-id': '1' });
    await vi.waitFor(() => expect(porCabecalho.texto).toContain(bloco(fim)));
    expect(porCabecalho.texto).not.toContain('id: 1\n');
    for (const desde of ['-1', 'x', '1.5', '9'.repeat(20)]) {
      expect((await pedir(servidor, `${EVENTOS}&desde=${desde}`)).status, desde).toBe(400);
    }
  });

  it('o SSE termina quando o navegador sai, e quando a sala é encerrada', async () => {
    const { conversa, chat, servidor } = await montar({ intervaloDoComentarioMs: 20 });
    const sair = vi.fn();
    const assinar = chat.assinar.bind(chat);
    vi.spyOn(chat, 'assinar').mockImplementation((...argumentos) => {
      const cancelar = assinar(...argumentos);
      return () => { sair(); cancelar(); };
    });
    const [primeira, segunda] = [await abrir(servidor), await abrir(servidor)];
    await vi.waitFor(() => expect(segunda.texto.split('event: vivo\ndata: {}\n\n').length).toBeGreaterThan(3)); // sinais periódicos
    primeira.sair();
    await vi.waitFor(() => expect(sair).toHaveBeenCalledOnce());
    expect(conversa.assinantes.size).toBe(1);
    expect((await pedir(servidor, DA_SALA, { method: 'DELETE' })).status).toBe(200);
    await vi.waitFor(() => expect(segunda.terminou).toBe(true));
    await vi.waitFor(() => expect(conversa.assinantes.size).toBe(0));
    expect((await pedir(servidor, EVENTOS)).status).toBe(404);
  });

  it('o SSE termina quando a sessão cai, e só o dela', async () => {
    const { conversa, servidor } = await montar();
    const token = await novoToken();
    const [dela, outra] = [await abrir(servidor, EVENTOS, { cookie: `plataforma_sessao=${token}` }), await abrir(servidor)];
    await sessoes.encerrar(token);
    await vi.waitFor(() => expect(dela.terminou).toBe(true));
    conversa.emitir(eventoDePedido(1));
    await vi.waitFor(() => expect(outra.texto).toContain('id: 1\n'));
    expect(dela.texto).not.toContain('id: 1\n');
  });

  it('a sessão que cai enquanto a sala é consultada recebe 401, sem chegar ao agente', async () => {
    const { conversa, gerente, servidor } = await montar();
    for (const [id, caminho, method, corpo] of [
      ['11111111', EVENTOS, 'GET', ''], ['22222222', CHAT, 'POST', '{"texto":"oi"}'], ['33333333', INTERROMPER, 'POST', ''],
    ] as const) {
      const pendente = Promise.withResolvers<Panorama>();
      await registrar([novaSala({ id })]);
      const consulta = vi.spyOn(gerente, 'consultar').mockReturnValue(pendente.promise);
      const token = await abrirSessao(banco, sessoes, ana.id);
      await sessoes.ativarSala(token, id);
      const outra = caminho.replace(novaSala().id, id);
      const resposta = pedir(servidor, outra, { method, headers: { cookie: `plataforma_sessao=${token}` } }, corpo);
      await vi.waitFor(() => expect(consulta).toHaveBeenCalled());
      await sessoes.encerrar(token);
      pendente.resolve(gerente.panorama([novaSala({ id })]));
      expect((await resposta).status, caminho).toBe(401);
      consulta.mockRestore();
    }
    expect(conversa).toMatchObject({ pedidos: [], interrupcoes: 0, desdes: [] });
  });

  it('enquanto a sala é consultada, a troca para outra recebe 409, e o encerramento, 404, sem chegar ao agente', async () => {
    const { conversa, gerente, servidor } = await montar();
    const ids = ['11111111', '22222222', '33333333', '44444444', '55555555', '66666666'];
    const todas = [novaSala(), ...ids.map((id) => novaSala({ id }))];
    await registrar(todas);
    const token = await novoToken();
    const cookie = `plataforma_sessao=${token}`;
    const casos = [[EVENTOS, 'GET', ''], [CHAT, 'POST', '{"texto":"oi"}'], [INTERROMPER, 'POST', '']] as const;
    for (const [i, [caminho, method, corpo]] of casos.entries()) {
      for (const [id, status, erro] of [
        [ids[2 * i]!, 409, 'Você abriu outra sala neste navegador.'], [ids[2 * i + 1]!, 404, 'Sala não encontrada.'],
      ] as const) {
        await sessoes.ativarSala(token, id);
        const pendente = Promise.withResolvers<Panorama>();
        const consulta = vi.spyOn(gerente, 'consultar').mockReturnValue(pendente.promise);
        const resposta = pedir(servidor, caminho.replace(novaSala().id, id), { method, headers: { cookie } }, corpo);
        await vi.waitFor(() => expect(consulta).toHaveBeenCalled());
        const saida = status === 409
          ? await pedir(servidor, `${SALAS}/${novaSala().id}/entrar`, { method: 'POST', headers: { cookie } })
          : await pedir(servidor, `${SALAS}/${id}`, { method: 'DELETE' });
        expect(saida.status).toBe(status === 409 ? 204 : 200);
        pendente.resolve(gerente.panorama(todas));
        const { status: recebido, texto } = await resposta;
        expect([recebido, JSON.parse(texto)], `${caminho} ${status}`).toEqual([status, { erro }]);
        consulta.mockRestore();
      }
    }
    expect(conversa).toMatchObject({ pedidos: [], interrupcoes: 0, desdes: [] });
  });

  it('se a sala não pôde ser encerrada, o chat continua', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const { gerente, servidor } = await montar();
    const tela = await abrir(servidor);
    vi.spyOn(gerente, 'destruir').mockRejectedValue(new Error('volume ocupado'));
    expect((await pedir(servidor, DA_SALA, { method: 'DELETE' })).status).toBe(503);
    expect(tela.terminou).toBe(false);
  });

  it('tela que não lê é desligada em vez de acumular memória', async () => {
    const { conversa, servidor } = await montar();
    const { host, porta } = servidor;
    const socket = net.connect(porta, host);
    encerramentos.push(() => socket.destroy());
    socket.on('error', () => {});
    socket.write(`GET ${EVENTOS} HTTP/1.1\r\nHost: x\r\nCookie: ${COOKIE}\r\n\r\n`);
    await once(socket, 'readable');
    await vi.waitFor(() => expect(conversa.assinantes.size).toBe(1));
    const normal = await abrir(servidor);
    const fechou = once(socket, 'close');
    // Em partes, para a tela que lê acompanhar.
    for (let i = 0; i < 60; i++) {
      conversa.emitir({ tipo: 'parcial', texto: 'x'.repeat(256 * 1024) });
      await new Promise((resolver) => setTimeout(resolver, 5));
    }
    socket.resume(); // só agora percebe que foi desligada
    await fechou;
    conversa.emitir(eventoDePedido(1));
    await vi.waitFor(() => expect(normal.texto).toContain('id: 1\n'));
  });

  it('HEAD nos eventos não fica aberto', async () => {
    const { servidor } = await montar();
    expect(await pedir(servidor, EVENTOS, { method: 'HEAD' })).toMatchObject({ status: 200, texto: '' });
  });

  it('POST: 202, 409, 402 e 503, conforme o serviço', async () => {
    const { conversa, servico, contas, servidor } = await montar();
    for (const [resposta, status] of [['aceito', 202], ['ocupado', 409], ['teto', 402]] as const) {
      conversa.resposta = resposta;
      const { status: recebido, texto } = await postar(servidor, JSON.stringify({ texto: 'mude — já' }));
      expect(recebido).toBe(status);
      if (status !== 202) expect(JSON.parse(texto)).toEqual({ erro: expect.any(String) });
    }
    expect(conversa.pedidos).toEqual(Array(3).fill('mude — já'));
    contas.gastoUsd = 10;
    expect(JSON.parse((await postar(servidor, '{"texto":"oi"}')).texto)).toEqual({ erro: 'O limite de uso desta sala foi atingido.' });
    expect(conversa.pedidos).toHaveLength(3);
    contas.gastoUsd = 0;
    expect(await pedir(servidor, INTERROMPER, { method: 'POST' })).toMatchObject({ status: 204, texto: '' });
    expect(conversa.interrupcoes).toBe(1);
    await servico.parar();
    expect((await postar(servidor, '{"texto":"oi"}')).status).toBe(503);
    expect((await pedir(servidor, INTERROMPER, { method: 'POST' })).status).toBe(503);
  });

  it('o pedido de quem não abriu a sala leva o nome de quem escreveu', async () => {
    const { conversa, servidor } = await montar();
    const bento = await novoCliente('bento');
    await registrar([novaSala()], bento.id);
    expect((await postar(servidor, '{"texto":"ajuda"}')).status).toBe(202);
    expect((await pedir(servidor, CHAT, { method: 'POST', headers: { cookie: await novoCookie(bento.id) } }, '{"texto":"oi"}')).status).toBe(202);
    expect(conversa.extras).toEqual([{ autor: ana.nome }, {}]);
  });

  it('POST inválido, grande demais ou de outra origem não chega ao serviço', async () => {
    const { conversa, servidor } = await montar();
    for (const corpo of ['', '{', 'null', '{}', '{"texto":1}', '{"texto":" \\n"}', JSON.stringify({ texto: 'x'.repeat(8001) })]) {
      const { status, texto } = await postar(servidor, corpo);
      expect(status, corpo.slice(0, 20)).toBe(400);
      expect(JSON.parse(texto)).toEqual({ erro: expect.any(String) });
    }
    expect((await postar(servidor, JSON.stringify({ texto: 'x'.repeat(70_000) }))).status).toBe(413);
    expect((await postar(servidor, '{"texto":"oi"}', { 'sec-fetch-site': 'cross-site' })).status).toBe(403);
    const interromper = await pedir(servidor, INTERROMPER, {
      method: 'POST', headers: { cookie: COOKIE, 'sec-fetch-site': 'cross-site' },
    });
    expect(interromper.status).toBe(403);
    expect(conversa).toMatchObject({ pedidos: [], interrupcoes: 0 });
  });

  it('sem sala, 404, e sem ela estar pronta, 409; os dois com o motivo, sem deixar a conexão aberta', async () => {
    for (const [salas, status] of [[[], 404], [[novaSala({ estado: 'criando' })], 409]] as const) {
      const servidor = await subir(new GerenteFalso([...salas]));
      for (const resposta of [
        await pedir(servidor, EVENTOS),
        await postar(servidor, '{"texto":"oi"}'),
        await pedir(servidor, INTERROMPER, { method: 'POST' }),
      ]) {
        expect(resposta.status).toBe(status);
        expect(JSON.parse(resposta.texto)).toEqual({ erro: expect.any(String) });
      }
    }
  });

  it('usa o endereço memorizado, e a consulta que falha sem ele dá 503', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const { gerente, servidor } = await montar();
    await Promise.all(Array.from({ length: 5 }, () => postar(servidor, '{"texto":"oi"}')));
    expect(gerente.consultas).toBe(1);
    const quebrado = new GerenteFalso([novaSala()]);
    quebrado.listar = async () => { throw new Error('incus fora do ar'); };
    const outro = await subir(quebrado);
    const { status, texto } = await pedir(outro, EVENTOS);
    expect(status).toBe(503);
    expect(texto).not.toContain('incus');
  });

  it('as três rotas exigem a sala: a que não existe recebe 404, e a que é da pessoa mas não é a ativa, 409', async () => {
    const { conversa, servidor } = await montar();
    await registrar([novaSala({ id: OUTRA })]);
    const [chat, interromper, eventos] = [CHAT, INTERROMPER, EVENTOS].map((rota) => rota.replace(SALA, ''));
    const responder = async (consulta: string) => {
      const respostas = [
        await pedir(servidor, `${eventos}${consulta}`, { headers: { cookie: COOKIE, 'last-event-id': '57' } }),
        await pedir(servidor, `${chat}${consulta}`, { method: 'POST' }, '{"texto":"oi"}'),
        await pedir(servidor, `${interromper}${consulta}`, { method: 'POST' }),
      ];
      for (const { texto } of respostas) expect(JSON.parse(texto)).toEqual({ erro: expect.any(String) });
      return respostas.map(({ status }) => status);
    };
    for (const consulta of ['', '?sala=', '?sala=../x', '?sala=0A1B2C3D']) {
      expect(await responder(consulta), consulta).toEqual([400, 400, 400]);
    }
    expect(await responder('?sala=ffffffff')).toEqual([404, 404, 404]);
    expect(await responder(`?sala=${OUTRA}`)).toEqual([409, 409, 409]);
    expect(conversa).toMatchObject({ pedidos: [], interrupcoes: 0, desdes: [] });
  });

  it('a sala que acabou de ficar pronta é atendida, mesmo com a falta dela ainda na memória', async () => {
    const { gerente, servidor } = await montar();
    gerente.salas = [novaSala({ estado: 'criando' })];
    expect(JSON.parse((await pedir(servidor, SAUDE)).texto)).toEqual({ pronta: false });
    gerente.salas = [novaSala()];
    expect(JSON.parse((await pedir(servidor, CONSULTA)).texto).estado).toBe('pronta');
    expect((await abrir(servidor)).resposta.statusCode).toBe(200);
  });

  it('a conversa da sala apagada por fora termina na listagem que dá certo, e não na que falha', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const { conversa, gerente, servidor } = await montar();
    const tela = await abrir(servidor);
    await vi.waitFor(() => expect(conversa.assinantes.size).toBe(1));
    vi.spyOn(gerente, 'consultar').mockRejectedValueOnce(new Error('incus fora do ar'));
    expect((await pedir(servidor, CONSULTA)).status).toBe(503);
    expect(tela.terminou).toBe(false);
    gerente.salas = [];
    expect((await pedir(servidor, CONSULTA)).status).toBe(404);
    await vi.waitFor(() => expect(tela.terminou).toBe(true));
    await vi.waitFor(() => expect(conversa.assinantes.size).toBe(0));
    await new Promise((resolver) => setTimeout(resolver, 100));
    expect(conversa.desdes).toHaveLength(1); // não tenta de novo
  });

  it('o gasto de cada pedido só vai para o administrador', async () => {
    const { conversa, contas, servidor } = await montar();
    const bento = await novoCliente('bento');
    await registrar([novaSala()], bento.id);
    const [dele, daAna] = [await abrir(servidor, EVENTOS, { cookie: await novoCookie(bento.id) }), await abrir(servidor)];
    contas.gastoUsd = 1.5;
    conversa.emitir(eventoDePedido(1), fim);
    await vi.waitFor(() => { for (const tela of [dele, daAna]) expect(tela.texto).toContain('id: 2\n'); });
    expect(daAna.texto).toContain('"custoUsd":1.5,"custoDaSalaUsd":1.5');
    expect(dele.texto).toContain('"situacao":"concluido"');
    expect(dele.texto).not.toMatch(/custo|Usd/);
  });

  it('trocar de sala na sessão termina a conversa da anterior, só naquela sessão', async () => {
    const { servidor, gerente } = await montar();
    gerente.salas = [novaSala(), novaSala({ id: OUTRA })];
    await registrar([novaSala({ id: OUTRA })]);
    const cookie = await novoCookie();
    const [dela, daOutraSessao] = [await abrir(servidor, EVENTOS, { cookie }), await abrir(servidor)];
    expect((await pedir(servidor, `${SALAS}/${OUTRA}/entrar`, { method: 'POST', headers: { cookie } })).status).toBe(204);
    await vi.waitFor(() => expect(dela.terminou).toBe(true));
    expect(daOutraSessao.terminou).toBe(false);
    expect((await pedir(servidor, EVENTOS, { headers: { cookie } })).status).toBe(409);
    expect((await abrir(servidor, EVENTOS.replace(novaSala().id, OUTRA), { cookie })).resposta.statusCode).toBe(200);
  });
});

describe('usuários de demonstração', () => {
  const ROTA = `${API}/demonstracao?sala=${novaSala().id}`;
  const montar = async (campos: Partial<Sala> = {}) => subir(new GerenteFalso([novaSala(campos)], await subirAplicacao()));

  it('devolve como entrar e só perfil, usuário e senha, sem guardar em cache', async () => {
    const { status, cabecalhos, texto } = await pedir(await montar(), ROTA);
    expect(status).toBe(200);
    expect(cabecalhos['cache-control']).toBe('no-store');
    expect(JSON.parse(texto)).toEqual({
      entrar: { caminho: '/entrar', campoUsuario: '#u', campoSenha: '#s', botao: 'button' },
      usuarios: [{ perfil: 'Perfil', usuario: 'fulano', senha: 'senha-inventada' }],
    });
  });

  it('exige sessão e a sala pronta que a tela informa', async () => {
    const pronta = await montar();
    expect((await pedir(pronta, ROTA, { headers: {} })).status).toBe(401);
    expect((await pedir(pronta, `${API}/demonstracao`)).status).toBe(400);
    expect((await pedir(pronta, `${API}/demonstracao?sala=ffffffff`)).status).toBe(404);
    const criando = await pedir(await montar({ estado: 'criando' }), ROTA);
    expect(criando.status).toBe(409);
    expect(criando.texto).not.toContain('senha-inventada');
  });

  it('GET api/sala diz o que há, sem as senhas', async () => {
    const { texto } = await pedir(await montar(), CONSULTA);
    expect(JSON.parse(texto)).toMatchObject({ comDadosFicticios: true, comDemonstracao: true });
    expect(texto).not.toContain('senha-inventada');
  });

  it('no projeto sem eles, não há marcas, e a rota responde 404', async () => {
    const id = '33333333';
    const servidor = await montar({ id, projetoId: 'outro' });
    expect((await pedir(servidor, `${API}/demonstracao?sala=${id}`)).status).toBe(404);
    const sala = JSON.parse((await pedir(servidor, `${API}?sala=${id}`)).texto);
    expect(sala).not.toHaveProperty('comDadosFicticios');
    expect(sala).not.toHaveProperty('comDemonstracao');
  });

  it('sem o arquivo, valem os que o preparo descobriu', async () => {
    const id = '33333333';
    await projetos.guardarReceita('outro', { ...TELA_E_API, demonstracao: DEMONSTRACAO });
    try {
      const servidor = await montar({ id, projetoId: 'outro' });
      expect(JSON.parse((await pedir(servidor, `${API}/demonstracao?sala=${id}`)).texto)).toEqual(DEMONSTRACAO);
      const { texto } = await pedir(servidor, `${API}?sala=${id}`);
      expect(JSON.parse(texto)).toMatchObject({ comDemonstracao: true });
      expect(texto).not.toContain('senha-de-mentira');
    } finally {
      await banco.consultar(`UPDATE projetos SET receita_aprendida = NULL, demonstracao_aprendida = NULL WHERE id = 'outro'`);
    }
  });

  it('se o arquivo sumiu, 404, com o motivo só no console', async () => {
    const registro = vi.spyOn(console, 'error').mockImplementation(() => {});
    const servidor = await subir(new GerenteFalso([novaSala()], await subirAplicacao()), undefined, undefined, {
      lerDemonstracao: () => { throw new Error('Não foi possível ler: config/x.json'); },
    });
    const { status, texto } = await pedir(servidor, ROTA);
    expect(status).toBe(404);
    expect(texto).not.toContain('config/x.json');
    expect(registro).toHaveBeenCalledOnce();
  });
});

describe('cada sala com seu dono', () => {
  const [A, B] = ['aaaaaaa1', 'bbbbbbb2'];
  const NAO_EXISTE = 'ffffffff';

  /** A sala A é da Duda e a B, do Edu, do mesmo projeto; a Fabi é de outro projeto. Cada aplicação diz de que sala é. */
  async function montar() {
    const [duda, edu, fabi] = [await novoCliente('duda'), await novoCliente('edu'), await novoCliente('fabi', 'outro')];
    const gerente = new GerenteFalso([novaSala({ id: A }), novaSala({ id: B })]);
    gerente.destinos = { [A]: await subirAplicacaoDe('A'), [B]: await subirAplicacaoDe('B') };
    const servidor = await subir(gerente);
    await registrar([novaSala({ id: A })], duda.id);
    await registrar([novaSala({ id: B })], edu.id);
    await banco.consultar('UPDATE sessoes SET sala_ativa = NULL');
    const cookies = {
      duda: await novoCookie(duda.id, A), edu: await novoCookie(edu.id, B), fabi: await novoCookie(fabi.id, ''), ana: await novoCookie(ana.id, ''),
    };
    return { gerente, servidor, cookies, duda, edu };
  }
  const subirAplicacaoDe = async (nome: string) => {
    const aplicacao = http.createServer((req, res) => {
      if (req.url === '/eventos') res.write(nome);
      else res.end(`${nome} ${req.url}`);
    });
    new WebSocketServer({ server: aplicacao }).on('connection', (ws) => ws.on('message', (dados) => ws.send(`${nome} ${dados}`)));
    return escutar(aplicacao);
  };
  const com = (cookie: string, outros: http.OutgoingHttpHeaders = {}) => ({ headers: { cookie, ...outros } });
  const entrarNa = (servidor: Endereco, id: string, cookie: string) =>
    pedir(servidor, `${SALAS}/${id}/entrar`, { method: 'POST', ...com(cookie) });

  const ROTAS = [
    ['GET', (id: string) => `${API}?sala=${id}`, ''],
    ['POST', (id: string) => `${SALAS}/${id}/entrar`, ''],
    ['POST', (id: string) => `${SALAS}/${id}/retomar`, ''],
    ['POST', (id: string) => `${API}/uso?sala=${id}`, ''],
    ['GET', (id: string) => `${API}/demonstracao?sala=${id}`, ''],
    ['GET', (id: string) => `${API}/chat/eventos?sala=${id}`, ''],
    ['POST', (id: string) => `${API}/chat?sala=${id}`, '{"texto":"oi"}'],
    ['POST', (id: string) => `${API}/chat/interromper?sala=${id}`, ''],
    ['DELETE', (id: string) => `${SALAS}/${id}`, ''], // por último, porque a encerra
  ] as const;

  it('em cada rota com id, a sala de outro responde o mesmo que um id que não existe', async () => {
    const { gerente, servidor, cookies } = await montar();
    for (const [method, rota, corpo] of ROTAS) {
      for (const quem of ['edu', 'fabi'] as const) {
        const [alheia, inexistente] = [
          await pedir(servidor, rota(A), { method, ...com(cookies[quem]) }, corpo),
          await pedir(servidor, rota(NAO_EXISTE), { method, ...com(cookies[quem]) }, corpo),
        ];
        expect(alheia.status, `${method} ${rota(A)} ${quem}`).toBe(404);
        const semHora = ({ cabecalhos: { date: _hora, ...cabecalhos }, ...resposta }: typeof alheia) => ({ ...resposta, cabecalhos });
        expect(semHora(alheia)).toEqual(semHora(inexistente));
      }
    }
    expect(gerente.destruidas).toEqual([]);
    for (const quem of ['edu', 'fabi'] as const) expect((await pedir(servidor, SALAS, com(cookies[quem]))).texto).not.toContain(A);
  });

  it.each(['duda', 'ana'] as const)('o dono e o administrador passam em todas (%s)', async (quem) => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const { gerente, servidor, cookies } = await montar();
    for (const [method, rota, corpo] of ROTAS) {
      // Com HEAD, a conversa responde sem ficar aberta. Sem agente neste teste, o pedido a ele falha depois do acesso.
      const metodo = rota(A).includes('/eventos') ? 'HEAD' : method;
      const { status } = await pedir(servidor, rota(A), { method: metodo, ...com(cookies[quem]) }, corpo);
      expect([200, 204, 500, 503], `${method} ${rota(A)}`).toContain(status);
    }
    expect(gerente.destruidas).toEqual([A]);
  });

  it('cada sessão recebe a aplicação da sala dela, também pelo WebSocket, e a de quem não entrou em nenhuma, nada', async () => {
    const { servidor, cookies } = await montar();
    const respostas = await Promise.all(Array.from({ length: 20 }, (_, i) => pedir(servidor, `/${i}`, com(i % 2 ? cookies.edu : cookies.duda))));
    expect(respostas.map(({ texto }) => texto)).toEqual(Array.from({ length: 20 }, (_, i) => `${i % 2 ? 'B' : 'A'} /${i}`));
    await (await abrirConexoes(servidor, cookies.duda)).conferirAberta('A');
    await (await abrirConexoes(servidor, cookies.edu)).conferirAberta('B');
    expect((await pedir(servidor, '/x', com(cookies.fabi))).status).toBe(404);
    expect(await trocarBytes(servidor, upgrade('/ws', `Cookie: ${cookies.fabi}\r\n`))).toMatch(/^HTTP\/1\.1 404 /);
  });

  it('nem com a sala alheia gravada na sessão: o acesso é conferido a cada pedido', async () => {
    const { servidor, cookies, edu } = await montar();
    expect((await pedir(servidor, '/x', com(cookies.edu))).texto).toBe('B /x'); // o destino está na memória
    await registrar([novaSala({ id: B })], ana.id); // passou a ser de outra pessoa
    await banco.consultar('UPDATE sessoes SET sala_ativa = $2 WHERE usuario_id = $1', [edu.id, B]);
    for (const caminho of ['/x', `${API}?sala=${B}`, SAUDE]) expect((await pedir(servidor, caminho, com(cookies.edu))).status, caminho).toBe(404);
    expect(await trocarBytes(servidor, upgrade('/ws', `Cookie: ${cookies.edu}\r\n`))).toMatch(/^HTTP\/1\.1 404 /);
    expect(await pedir(servidor, '/x', com(cookies.edu, pagina))).toMatchObject({ status: 302, cabecalhos: { location: '/_plataforma/' } });
  });

  it('a sala encerrada deixa de ser a ativa: a página leva ao início, e a API responde 404', async () => {
    const { servidor, cookies } = await montar();
    expect((await pedir(servidor, `${SALAS}/${A}`, { method: 'DELETE', ...com(cookies.ana) })).status).toBe(200);
    const { status, texto } = await pedir(servidor, `${API}?sala=${A}`, com(cookies.duda));
    expect({ status, dados: JSON.parse(texto) }).toEqual({
      status: 404, dados: { erro: 'Sala não encontrada.' },
    });
    expect((await pedir(servidor, SAUDE, com(cookies.duda))).status).toBe(404);
    expect((await pedir(servidor, '/x', com(cookies.duda))).status).toBe(404);
    expect(await pedir(servidor, '/x', com(cookies.duda, pagina))).toMatchObject({ status: 302, cabecalhos: { location: '/_plataforma/' } });
  });

  it('encerrar derruba o WebSocket e a resposta sem fim da sala, e só os dela', async () => {
    const { servidor, cookies } = await montar();
    const [daDuda, doEdu] = [await abrirConexoes(servidor, cookies.duda), await abrirConexoes(servidor, cookies.edu)];
    await pedir(servidor, `${SALAS}/${A}`, { method: 'DELETE', ...com(cookies.duda) });
    await daDuda.fechadas;
    await doEdu.conferirAberta('B');
  });

  it('trocar de sala na sessão derruba as conexões com a anterior, só daquela sessão, e os pedidos vão à nova', async () => {
    const { servidor, cookies } = await montar();
    const outraDaAna = await novoCookie(ana.id, '');
    for (const cookie of [cookies.ana, outraDaAna]) expect((await entrarNa(servidor, A, cookie)).status).toBe(204);
    const [aba, outraSessao, daDuda] = [
      await abrirConexoes(servidor, cookies.ana), await abrirConexoes(servidor, outraDaAna), await abrirConexoes(servidor, cookies.duda),
    ];
    await entrarNa(servidor, A, cookies.ana); // já estava nela: nada muda
    await aba.conferirAberta('A');
    await entrarNa(servidor, B, cookies.ana);
    await aba.fechadas;
    expect((await pedir(servidor, '/x', com(cookies.ana))).texto).toBe('B /x');
    for (const outra of [outraSessao, daDuda]) await outra.conferirAberta('A');
  });

  it('o WebSocket que lia a sessão enquanto ela trocava de sala não fica na anterior', async () => {
    const { servidor, cookies } = await montar();
    await entrarNa(servidor, A, cookies.ana);
    const obter = sessoes.obter.bind(sessoes);
    vi.spyOn(sessoes, 'obter').mockImplementationOnce(async (token) => {
      const sessao = await obter(token);
      await entrarNa(servidor, B, cookies.ana);
      return sessao;
    });
    expect(await trocarBytes(servidor, upgrade('/ws', `Cookie: ${cookies.ana}\r\n`))).not.toContain('101');
  });

  it('o cliente não recebe branch, nem a do GitHub, commit, gasto, teto, dono nem o motivo técnico; o administrador, sim', async () => {
    const { gerente, servidor, cookies } = await montar();
    gerente.salas = [novaSala({ id: A, estado: 'falhou', etapa: 'servicos', motivoDaFalha: 'docker: segredo técnico' }), novaSala({ id: B })];
    await banco.consultar(`UPDATE salas SET repositorio = 'https://github.com/exemplo/loja', branch_commit = 'abc', branch_erro = 'recusou' WHERE id = $1`, [A]);
    const lerDe = async (cookie: string) => JSON.parse((await pedir(servidor, SALAS, com(cookie))).texto).salas;
    const [dela] = await lerDe(cookies.duda);
    expect(dela).toEqual({
      id: A, projetoId: 'demo', projetoNome: 'Projeto Demonstração', estado: 'falhou', etapa: 'servicos', criadaEm: novaSala().criadaEm,
      usadaEm: expect.any(String), temposMs: {}, minha: true, comDadosFicticios: true, comDemonstracao: true, comAgente: true,
    });
    expect(JSON.parse((await pedir(servidor, `${API}?sala=${A}`, com(cookies.duda))).texto)).toEqual({ ...dela, ativa: true });
    const criada = await abrirSala(servidor, 'demo', { cookie: cookies.edu });
    expect(Object.keys(JSON.parse(criada.texto)).sort()).toEqual(Object.keys(dela).sort());
    expect((await lerDe(cookies.ana)).find(({ id }: Sala) => id === A)).toMatchObject({
      minha: false, donoNome: 'duda', motivoDaFalha: 'docker: segredo técnico', branch: 'main', commit: 'abc', tetoUsd: 10, gastoUsd: 0,
    });
  });

  it('a sem dono só aparece para o administrador, marcada, e ele a encerra', async () => {
    const { gerente, servidor, cookies } = await montar();
    gerente.salas = [...gerente.salas, novaSala({ id: 'ccccccc3' })];
    const { salas } = JSON.parse((await pedir(servidor, SALAS, com(cookies.ana))).texto);
    expect(salas.at(-1)).toMatchObject({ id: 'ccccccc3', donoNome: 'sem dono', semDono: true, minha: false });
    expect((await pedir(servidor, SALAS, com(cookies.duda))).texto).not.toContain('ccccccc3');
    expect((await pedir(servidor, `${SALAS}/ccccccc3`, { method: 'DELETE', ...com(cookies.duda) })).status).toBe(404);
    expect((await pedir(servidor, `${SALAS}/ccccccc3`, { method: 'DELETE', ...com(cookies.ana) })).status).toBe(200);
  });

  it('quem não tem projeto recebe a lista vazia', async () => {
    const gil = await novoCliente('gil', '');
    const servidor = await subir();
    expect(JSON.parse((await pedir(servidor, SALAS, com(await novoCookie(gil.id, '')))).texto)).toEqual({ salas: [], projetos: [], semVaga: false });
  });
});

describe('pausa', () => {
  const ID = novaSala().id;
  const RETOMAR = `${DA_SALA}/retomar`;
  const USO = `${API}/uso?sala=${ID}`;
  const postar = (servidor: Endereco, caminho: string, corpo = '') => pedir(servidor, caminho, { method: 'POST' }, corpo);

  async function montar({ estado = 'pronta', limites }: { estado?: Sala['estado']; limites?: Partial<Limites> } = {}) {
    const gerente = new GerenteFalso([novaSala({ estado })], await subirAplicacaoAberta());
    await banco.consultar('UPDATE salas SET encerrada_em = now()');
    await registrar(gerente.salas);
    await banco.consultar('UPDATE sessoes SET sala_ativa = $2 WHERE usuario_id = $1', [ana.id, ID]);
    const conversa = new ConversaFalsa();
    const servico = await subirServico(conversa);
    const chat = new Chat({
      pastaDeDados: mkdtempSync(join(raiz, 'dados-')), contas: new ContasFalsas(),
      conectar: () => new ClienteDoAgente(servico.endereco, TOKEN, { esperaInicialMs: 10, esperaMaximaMs: 40 }),
    });
    encerramentos.push(() => {
      chat.encerrar(ID);
      void servico.parar().catch(() => {});
    });
    const salas = new Salas({ banco, projetos, gerente, limites: { ativas: 3, total: 8, ...limites }, pastaDeDados: raiz });
    const usos: string[] = [];
    const servidor = await escutar(criarServidor({
      salas, projetos, ...dosPontos(), verificarProntidao: async () => 200, pastaPublica, chat, usuarios, sessoes, conhecimento: new Conhecimento(banco, projetos), preparos: preparosParados(banco, projetos), lerDemonstracao,
      usou: (id) => usos.push(id), porQueNaoGuardou: () => undefined, conferirPermissao: async () => undefined,
      conferirCadastro: async () => ({ problemas: [] }),
    }));
    return { gerente, salas, servidor, conversa, usos };
  }

  it('fecha o WebSocket, a resposta sem fim e a conversa; e tudo volta com a retomada', async () => {
    const { salas, servidor, conversa, gerente } = await montar();
    const abertas = await abrirConexoes(servidor, COOKIE);
    const eventos = pedir(servidor, `${API}/chat/eventos?sala=${ID}`);
    await vi.waitFor(() => expect(conversa.assinantes.size).toBe(1));
    await salas.pausar(ID);
    await Promise.all([abertas.fechadas, eventos]);
    await vi.waitFor(() => expect(conversa.assinantes.size).toBe(0));

    expect((await postar(servidor, RETOMAR)).status).toBe(204);
    expect(gerente.retomadas).toEqual([ID]);
    await (await abrirConexoes(servidor, COOKIE)).conferirAberta();
    await vi.waitFor(() => expect(conversa.assinantes.size).toBe(1)); // sem esperar por nenhuma tela
  });

  it('pausada, a aplicação dá lugar à página com o botão, e o resto recebe 503', async () => {
    const { salas, servidor } = await montar();
    await salas.pausar(ID);
    const { status, texto, cabecalhos } = await pedir(servidor, '/clientes', { headers: { cookie: COOKIE, ...pagina } });
    expect(status).toBe(503);
    expect(cabecalhos).toMatchObject({ 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
    expect(texto).toContain('Sala pausada por falta de uso.');
    expect(texto).toMatch(/<button[^>]*>Continuar<\/button>/);
    expect(texto).toContain(`data-sala="${ID}"`);
    expect(texto).toContain('<script type="module" src="/_plataforma/pausada.js"></script>');
    expect(await pedir(servidor, '/x.js')).toMatchObject({ status: 503, texto: '' });
    expect(await trocarBytes(servidor, upgrade('/ws', `Cookie: ${COOKIE}\r\n`))).toMatch(/^HTTP\/1\.1 503 /);
    expect(JSON.parse((await pedir(servidor, SAUDE)).texto)).toEqual({ pronta: false, pausada: true });
    expect(JSON.parse((await pedir(servidor, CONSULTA)).texto)).toMatchObject({ estado: 'pausada' });
    const { status: recusa, texto: motivo } = await postar(servidor, `${API}/chat?sala=${ID}`, '{"texto":"oi"}');
    expect([recusa, motivo]).toEqual([409, expect.stringContaining('pausada')]);
  });

  it('desligada, a página e a tela dizem que é preciso encerrá-la, sem "Continuar" nem motivo técnico', async () => {
    const { servidor, usos } = await montar({ estado: 'desligada' });
    const MENSAGEM = 'Esta sala não pode mais ser retomada. Encerre-a para abrir outra.';
    const { status, texto } = await pedir(servidor, '/clientes', { headers: { cookie: COOKIE, ...pagina } });
    expect(status).toBe(503);
    expect(texto).toContain(MENSAGEM);
    expect(texto).toContain(`<a href="/_plataforma/sala.html?sala=${ID}" target="_top">`);
    expect(texto).toContain('data-estado="desligada"');
    expect(texto).not.toMatch(/Continuar|<button/);
    expect(await trocarBytes(servidor, upgrade('/ws', `Cookie: ${COOKIE}\r\n`))).toMatch(/^HTTP\/1\.1 503 /);
    expect(JSON.parse((await pedir(servidor, SAUDE)).texto)).toEqual({ pronta: false, desligada: true });
    expect(JSON.parse((await pedir(servidor, CONSULTA)).texto)).toMatchObject({ estado: 'desligada' });
    for (const [caminho, corpo] of [[RETOMAR], [`${API}/chat?sala=${ID}`, '{"texto":"oi"}']] as const) {
      const recusa = await postar(servidor, caminho, corpo);
      expect([recusa.status, JSON.parse(recusa.texto)]).toEqual([409, { erro: MENSAGEM }]);
    }
    expect(usos).toHaveLength(2);
    expect((await pedir(servidor, DA_SALA, { method: 'DELETE' })).status).toBe(200);
  });

  it('a navegação que parte da pessoa conta como uso; a recarga automática, a de quem não é dono e a sem sessão, não', async () => {
    const { gerente, servidor, usos } = await montar();
    gerente.destino = await subirAplicacao();
    const deu = { 'sec-fetch-user': '?1', 'sec-fetch-mode': 'navigate', ...pagina };
    const bia = await novoCliente('bia');
    const deBia = await novoToken(bia.id);
    await banco.consultar('UPDATE sessoes SET sala_ativa = $2 WHERE usuario_id = $1', [bia.id, ID]);
    await pedir(servidor, '/clientes', { headers: { cookie: COOKIE, ...pagina, 'sec-fetch-mode': 'navigate' } });
    await pedir(servidor, '/clientes', { headers: { cookie: `plataforma_sessao=${deBia}`, ...deu } });
    await pedir(servidor, '/clientes', { headers: deu });
    expect(usos).toEqual([]);
    await pedir(servidor, '/clientes', { headers: { cookie: COOKIE, ...deu } });
    expect(usos).toEqual([ID]);
  });

  it('a página da aplicação diz ao preview de que sala ela é', async () => {
    const aplicacao = await subirAplicacao((_req, res) => res.setHeader('content-type', 'text/html').end('<head></head>'));
    const servidor = await subir(new GerenteFalso([novaSala()], aplicacao));
    expect((await pedir(servidor, '/')).texto).toContain(`/_plataforma/preview.js?sala=${ID}"`);
  });

  it('sem vaga, 409 com a mensagem de capacidade; a que não volta, 503; a que não está pausada, 409', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const { gerente, servidor } = await montar({ estado: 'pausada', limites: { ativas: 1 } });
    gerente.salas = [...gerente.salas, novaSala({ id: 'cccccccc' })];
    const semVaga = await postar(servidor, RETOMAR);
    expect([semVaga.status, JSON.parse(semVaga.texto)]).toEqual([
      409, { erro: 'Não há capacidade para outra sala agora. Tente de novo mais tarde.' },
    ]);
    gerente.salas = gerente.salas.slice(0, 1);
    vi.spyOn(gerente, 'retomar').mockRejectedValueOnce(new Error('detalhe'));
    const falhou = await postar(servidor, RETOMAR);
    expect([falhou.status, falhou.texto.includes('detalhe')]).toEqual([503, false]);
    gerente.mudar(ID, 'falhou');
    expect((await postar(servidor, RETOMAR)).status).toBe(409);
  });

  it('conta como uso entrar, retomar, pedir ao agente e o aviso da tela; consultar e carregar a aplicação, não', async () => {
    const { servidor, usos } = await montar();
    for (const caminho of [CONSULTA, SAUDE, SALAS, `${API}/demonstracao?sala=${ID}`]) await pedir(servidor, caminho);
    await pedir(servidor, `${API}/chat/eventos?sala=${ID}`, { method: 'HEAD' });
    await (await abrirConexoes(servidor, COOKIE)).conferirAberta();
    expect(usos).toEqual([]);
    for (const [caminho, corpo] of [[`${DA_SALA}/entrar`], [RETOMAR], [`${API}/chat?sala=${ID}`, '{"texto":"oi"}'], [USO]] as const) {
      await postar(servidor, caminho, corpo);
      expect(usos.splice(0), caminho).toEqual([ID]);
    }
  });

  it('o aviso de uso vale só para a sala ativa da sessão', async () => {
    const { servidor, usos } = await montar();
    await registrar([novaSala({ id: 'bbbbbbb2' })]);
    expect((await postar(servidor, `${API}/uso?sala=bbbbbbb2`)).status).toBe(409);
    for (const sala of ['', '?sala=', '?sala=../x']) expect((await postar(servidor, `${API}/uso${sala}`)).status).toBe(400);
    expect((await postar(servidor, `${API}/uso?sala=ffffffff`)).status).toBe(404);
    expect(usos).toEqual([]);
    expect((await postar(servidor, USO)).status).toBe(204);
  });
});
