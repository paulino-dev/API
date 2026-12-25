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
import type { Configuracao } from '../src/config.js';
import { LimiteDeTentativas } from '../src/limite-de-tentativas.js';
import { ErroDeSalaExistente, type Endereco, type GerenteDeSalas, type Sala, type SalaComEndereco } from '../src/salas/gerente.js';
import { criarServidor, type DependenciasDoServidor } from '../src/servidor.js';
import { ConversaFalsa, pedido as eventoDePedido, subirServico, TOKEN } from './apoio/servico-falso.js';

const configuracao: Configuracao = {
  porta: 0,
  usuario: 'joão',
  senha: 'se:nha ção',
  tokenDoGitHub: 'token',
  pastaDeDados: './dados',
  chaveDaAnthropic: 'chave',
  banco: 'postgres://banco',
  projeto: {
    id: 'demo', nome: 'Projeto Demonstração', repositorio: 'r', branch: 'main', receita: 'r.json',
    modelo: 'claude-opus-5-6', tetoPorSalaUsd: 10,
  },
};

const codificar = (texto: string) => `Basic ${Buffer.from(texto).toString('base64')}`;
const CREDENCIAIS = codificar('joão:se:nha ção');

function novaSala(campos: Partial<Sala> = {}): Sala {
  return {
    id: '0a1b2c3d', projetoId: 'demo', branch: 'main', commit: 'abc', estado: 'pronta',
    criadaEm: '2026-12-24T12:00:00.000Z', temposMs: {}, ...campos,
  };
}

class GerenteFalso implements GerenteDeSalas {
  consultasDeEndereco = 0;
  destruidas: string[] = [];
  constructor(public salas: Sala[] = [], public destino?: Endereco) {}

  async criar(): Promise<Sala> {
    if (this.salas.some((sala) => sala.estado !== 'falhou')) throw new ErroDeSalaExistente();
    const sala = novaSala({ estado: 'criando', etapa: 'vm', commit: '' });
    this.salas = [sala];
    return sala;
  }
  async obter(id: string) { return this.salas.find((sala) => sala.id === id); }
  async listar() { return this.salas; }
  async pausar() {}
  async retomar() {}
  async destruir(id: string) {
    this.destruidas.push(id);
    this.salas = this.salas.filter((sala) => sala.id !== id);
  }
  async listarComEndereco(): Promise<SalaComEndereco[]> {
    this.consultasDeEndereco++;
    return (await this.listar()).map((sala) => ({
      sala, endereco: sala.estado === 'pronta' ? this.destino : undefined,
    }));
  }
  async endereco(id: string) {
    return (await this.listarComEndereco()).find(({ sala }) => sala.id === id)?.endereco;
  }
  async recuperar() {}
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
  writeFileSync(join(pastaPublica, 'sala.html'), '<h1>Sala</h1>');
  for (const nome of ['a.js', 'a.css', 'a.svg', 'a.bin', 'com espaço.js', 'pasta/b.js']) {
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

type Verificar = (endereco: Endereco, caminho: string) => Promise<number | undefined>;

const semAgente = () => new Chat({ pastaDeDados: join(raiz, 'dados'), conectar: () => { throw new Error('sem agente'); } });

const subir = (
  gerente: GerenteDeSalas = new GerenteFalso(),
  verificarProntidao: Verificar = async () => 200,
  prazoDaConsultaMs?: number,
  outras: Partial<DependenciasDoServidor> = {},
) =>
  escutar(criarServidor({
    configuracao, gerente, verificarProntidao, pastaPublica, prazoDaConsultaMs, chat: semAgente(),
    caminhoDeProntidao: '/conta/entrar', statusDeProntidao: 200, ...outras,
  }));

async function pedir({ host, porta }: Endereco, path: string, opcoes: http.RequestOptions = {}, corpo = '') {
  const pedido = http.request({
    host, port: porta, path, agent: false, headers: { authorization: CREDENCIAIS }, ...opcoes,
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

const upgrade = (caminho: string, autorizacao = '') =>
  `GET ${caminho} HTTP/1.1\r\nHost: sala\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n${autorizacao}` +
  'Sec-WebSocket-Version: 13\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n\r\n';

const API = '/_plataforma/api/sala';
const SAUDE = `${API}/saude`;

describe('login', () => {
  it('sem credenciais: 401 com WWW-Authenticate: Basic realm="API"', async () => {
    const gerente = new GerenteFalso([novaSala()], await subirAplicacao());
    const servidor = await subir(gerente);
    for (const caminho of ['/_plataforma/', '/_plataforma/nao-existe', API, '/conta/entrar']) {
      const { status, cabecalhos, texto } = await pedir(servidor, caminho, { headers: {} });
      expect(status, caminho).toBe(401);
      expect(cabecalhos['www-authenticate']).toBe('Basic realm="API"');
      expect(texto).not.toContain('app');
    }
    await pedir(servidor, API, { method: 'DELETE', headers: {} });
    expect(gerente.destruidas).toEqual([]);
    expect(gerente.consultasDeEndereco).toBe(0);
  });

  it('com usuário ou senha errados: 401', async () => {
    const servidor = await subir();
    for (const par of ['joao:se:nha ção', 'joão:se', 'joão:', ':', 'joão:se:nha ção ', `joão:${'x'.repeat(5000)}`]) {
      const { status } = await pedir(servidor, '/_plataforma/', { headers: { authorization: codificar(par) } });
      expect(status, par).toBe(401);
    }
  });

  it('cabeçalho malformado: 401', async () => {
    const servidor = await subir();
    const base64 = CREDENCIAIS.slice('Basic '.length);
    for (const authorization of ['', 'Basic', 'Basic ', 'Basic %%%', `Bearer ${base64}`, base64, `Basic ${base64}!`, codificar('sem-separador')]) {
      const { status } = await pedir(servidor, '/_plataforma/', { headers: { authorization } });
      expect(status, authorization).toBe(401);
    }
  });

  it('aceita senha com dois-pontos e acentos, e o esquema em qualquer caixa', async () => {
    const servidor = await subir();
    expect((await pedir(servidor, '/_plataforma/')).status).toBe(200);
    const authorization = CREDENCIAIS.replace('Basic', 'basic');
    expect((await pedir(servidor, '/_plataforma/', { headers: { authorization } })).status).toBe(200);
  });

  it('upgrade de WebSocket sem credenciais: resposta 401 e socket fechado', async () => {
    const gerente = new GerenteFalso([novaSala()], await subirAplicacao());
    const servidor = await subir(gerente);
    for (const caminho of ['/ws', '/_plataforma/ws']) {
      const resposta = await trocarBytes(servidor, upgrade(caminho));
      expect(resposta).toMatch(/^HTTP\/1\.1 401 /);
      expect(resposta).toContain('WWW-Authenticate: Basic realm="API"');
    }
    expect(gerente.consultasDeEndereco).toBe(0);
  });
});

describe('arquivos da plataforma', () => {
  it('/_plataforma sem a barra redireciona, depois do login, preservando a consulta', async () => {
    const servidor = await subir(new GerenteFalso([novaSala()], await subirAplicacao()));
    for (const [caminho, destino] of [
      ['/_plataforma', '/_plataforma/'],
      ['/_plataforma?a=1&b=%2F', '/_plataforma/?a=1&b=%2F'],
    ] as const) {
      const { status, cabecalhos } = await pedir(servidor, caminho);
      expect({ status, destino: cabecalhos.location }).toEqual({ status: 302, destino });
      expect((await pedir(servidor, caminho, { headers: {} })).status).toBe(401);
    }
    expect((await pedir(servidor, '/_plataforma%2F')).texto).toBe('app GET /_plataforma%2F');
  });

  it('GET /_plataforma/ devolve sala.html', async () => {
    const { status, cabecalhos, texto } = await pedir(await subir(), '/_plataforma/?a=1');
    expect({ status, texto }).toEqual({ status: 200, texto: '<h1>Sala</h1>' });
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
  it('GET /_plataforma/api/sala devolve null sem sala e a sala quando existe', async () => {
    const gerente = new GerenteFalso();
    const servidor = await subir(gerente);
    const vazia = await pedir(servidor, API);
    expect(vazia).toMatchObject({ status: 200, texto: 'null' });
    expect(vazia.cabecalhos['content-type']).toBe('application/json; charset=utf-8');
    gerente.salas = [novaSala()];
    const { status, texto } = await pedir(servidor, `${API}?t=1`);
    expect(status).toBe(200);
    expect(JSON.parse(texto)).toEqual({ ...novaSala(), projetoNome: 'Projeto Demonstração', comAgente: true });
  });

  it('GET /_plataforma/api/sala responde 503 em português se o Incus não responde no prazo', async () => {
    const registro = vi.spyOn(console, 'error').mockImplementation(() => {});
    const gerente = new GerenteFalso([novaSala()]);
    const listar = vi.spyOn(gerente, 'listar').mockReturnValue(new Promise(() => {}));
    const servidor = await subir(gerente, undefined, 50);
    const resposta = await pedir(servidor, API);
    expect(resposta.status).toBe(503);
    expect(JSON.parse(resposta.texto)).toEqual({ erro: 'A consulta da sala demorou demais. Tente de novo em instantes.' });
    expect(registro).toHaveBeenCalledOnce();
    listar.mockRestore();
    expect((await pedir(servidor, API)).status).toBe(200);
    registro.mockRestore();
  });

  it('havendo mais de uma sala, prefere a que não falhou', async () => {
    const falhou = novaSala({ id: '11111111', estado: 'falhou' });
    const gerente = new GerenteFalso([falhou, novaSala()], await subirAplicacao());
    const servidor = await subir(gerente);
    expect(JSON.parse((await pedir(servidor, API)).texto).id).toBe('0a1b2c3d');
    expect((await pedir(servidor, '/x')).texto).toBe('app GET /x');
    gerente.salas = [falhou];
    expect(JSON.parse((await pedir(servidor, API)).texto).id).toBe('11111111');
  });

  it('uma sala órfã em criação não esconde a que está pronta', async () => {
    const orfa = novaSala({ id: '11111111', estado: 'criando' });
    const gerente = new GerenteFalso([orfa, novaSala()], await subirAplicacao());
    const servidor = await subir(gerente);
    expect(JSON.parse((await pedir(servidor, API)).texto).id).toBe('0a1b2c3d');
    expect((await pedir(servidor, '/x')).texto).toBe('app GET /x');
    expect(gerente.destruidas).toEqual([]);
  });

  it('POST cria e devolve 202; com sala existente devolve 409', async () => {
    const servidor = await subir();
    const criada = await pedir(servidor, API, { method: 'POST' });
    expect(criada.status).toBe(202);
    expect(JSON.parse(criada.texto)).toMatchObject({
      id: '0a1b2c3d', estado: 'criando', etapa: 'vm', projetoNome: 'Projeto Demonstração', comAgente: true,
    });
    const repetida = await pedir(servidor, API, { method: 'POST' });
    expect(repetida.status).toBe(409);
    expect(JSON.parse(repetida.texto)).toEqual({ erro: 'Já existe uma sala aberta para este projeto.' });
  });

  it('DELETE destrói e devolve 204', async () => {
    const gerente = new GerenteFalso([novaSala()]);
    const servidor = await subir(gerente);
    expect(await pedir(servidor, API, { method: 'DELETE' })).toMatchObject({ status: 204, texto: '' });
    expect(gerente.destruidas).toEqual(['0a1b2c3d']);
    expect((await pedir(servidor, API, { method: 'DELETE' })).status).toBe(204);
    expect(gerente.destruidas).toHaveLength(1);
  });

  it('método não suportado: 405 com Allow', async () => {
    const servidor = await subir();
    expect(await pedir(servidor, API, { method: 'PUT' }))
      .toMatchObject({ status: 405, cabecalhos: { allow: 'GET, HEAD, POST, DELETE' } });
    expect(await pedir(servidor, SAUDE, { method: 'POST' }))
      .toMatchObject({ status: 405, cabecalhos: { allow: 'GET, HEAD' } });
  });

  describe('pedido que altera a sala vindo de outra origem', () => {
    const publico = { host: 'salas.ngrok.app', 'x-forwarded-host': 'salas.ngrok.app', 'x-forwarded-proto': 'https' };

    async function alterar(cabecalhos: http.OutgoingHttpHeaders) {
      const gerente = new GerenteFalso([novaSala()]);
      const criar = vi.spyOn(gerente, 'criar');
      const servidor = await subir(gerente);
      const headers = { authorization: CREDENCIAIS, ...cabecalhos };
      const respostas = [
        await pedir(servidor, API, { method: 'POST', headers }),
        await pedir(servidor, API, { method: 'DELETE', headers }),
      ];
      return { respostas, chamadas: criar.mock.calls.length + gerente.destruidas.length };
    }

    it.each<http.OutgoingHttpHeaders>([
      { 'sec-fetch-site': 'cross-site' },
      { 'sec-fetch-site': 'same-site' },
      { 'sec-fetch-site': 'cross-site', ...publico, origin: 'https://salas.ngrok.app' },
      { ...publico, origin: 'https://outro.exemplo' },
      { host: 'localhost:8080', origin: 'http://localhost:3000' },
      { origin: 'null' },
    ])('%j: 403, sem chamar o gerente', async (cabecalhos) => {
      const { respostas, chamadas } = await alterar(cabecalhos);
      for (const { status, texto } of respostas) {
        expect(status).toBe(403);
        expect(JSON.parse(texto)).toEqual({ erro: expect.any(String) });
      }
      expect(chamadas).toBe(0);
    });

    it.each<http.OutgoingHttpHeaders>([
      {},
      { 'sec-fetch-site': 'same-origin', ...publico, origin: 'https://salas.ngrok.app' },
      { ...publico, origin: 'https://salas.ngrok.app' },
      { ...publico, host: 'localhost:8080', origin: 'https://salas.ngrok.app' },
      { host: 'localhost:8080', origin: 'http://localhost:8080' },
    ])('%j: permitido', async (cabecalhos) => {
      const { respostas, chamadas } = await alterar(cabecalhos);
      expect(respostas.map(({ status }) => status)).toEqual([409, 204]);
      expect(chamadas).toBe(2);
    });

    it('a consulta continua permitida', async () => {
      const headers = { authorization: CREDENCIAIS, 'sec-fetch-site': 'cross-site' };
      expect((await pedir(await subir(), API, { headers })).status).toBe(200);
    });
  });

  it('o endereço pedido não é interpretado como formato no console', async () => {
    const registro = vi.spyOn(console, 'error').mockImplementation(() => {});
    const gerente = new GerenteFalso();
    const falha = new Error('x');
    gerente.listar = async () => { throw falha; };
    await pedir(await subir(gerente), `${API}?%s%o`);
    expect(registro).toHaveBeenCalledExactlyOnceWith('Falha ao atender %s %s:', 'GET', `${API}?%s%o`, falha);
  });

  it('erro inesperado do gerente: 500 em português, com o detalhe só no console, e o servidor segue atendendo', async () => {
    const registro = vi.spyOn(console, 'error').mockImplementation(() => {});
    const gerente = new GerenteFalso([novaSala()]);
    const falha = new Error('detalhe interno');
    const falhar = async () => { throw falha; };
    gerente.criar = gerente.destruir = falhar;
    const consulta = vi.spyOn(gerente, 'listarComEndereco').mockImplementation(falhar);
    const servidor = await subir(gerente);
    for (const [method, caminho] of [['POST', API], ['DELETE', API], ['GET', SAUDE]] as const) {
      const { status, texto } = await pedir(servidor, caminho, { method });
      expect(status, method).toBe(500);
      expect(JSON.parse(texto)).toEqual({ erro: expect.any(String) });
      expect(texto).not.toContain('detalhe interno');
      expect(registro.mock.lastCall).toContain(falha);
    }
    consulta.mockRestore();
    expect((await pedir(servidor, API)).status).toBe(200);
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

    for (const salas of [[], [novaSala({ estado: 'criando' })], [novaSala({ estado: 'falhou' })]]) {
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
    gerente.listarComEndereco = () => new Promise(() => {});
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
      headers: { authorization: CREDENCIAIS, accept: 'text/html' },
    });
    expect({ status, destino: cabecalhos.location }).toEqual({ status: 302, destino: '/_plataforma/' });
  });

  it('entende req.url na forma absoluta', async () => {
    const servidor = await subir(new GerenteFalso([novaSala()], await subirAplicacao()));
    expect((await pedir(servidor, 'http://sala/_plataforma/')).texto).toBe('<h1>Sala</h1>');
    expect((await pedir(servidor, 'HTTP://sala:80/_plataforma/../src/config.ts')).status).toBe(404);
    expect((await pedir(servidor, 'http://sala/conta?a=1')).texto).toBe('app GET /conta?a=1');
    expect((await pedir(servidor, 'http://sala?a=1')).texto).toBe('app GET /?a=1');
  });

  it('WebSocket com credenciais chega à aplicação', async () => {
    const aplicacao = http.createServer();
    new WebSocketServer({ server: aplicacao }).on('connection', (ws) => {
      ws.on('message', (dados) => ws.send(`eco ${dados}`));
    });
    const { porta } = await subir(new GerenteFalso([novaSala()], await escutar(aplicacao)));
    const cliente = new WebSocket(`ws://127.0.0.1:${porta}/ws`, { headers: { authorization: CREDENCIAIS } });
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
      expect(await trocarBytes(servidor, upgrade(caminho, `Authorization: ${CREDENCIAIS}\r\n`)))
        .toMatch(/^HTTP\/1\.1 404 /);
    }
    expect(gerente.consultasDeEndereco).toBe(0);
  });
});

describe('destino memorizado', () => {
  it('pedidos simultâneos e seguidos usam uma consulta só, que vale por 1 s', async () => {
    const gerente = new GerenteFalso([novaSala()], await subirAplicacao());
    const servidor = await subir(gerente);
    await Promise.all(Array.from({ length: 10 }, () => pedir(servidor, '/a.js')));
    await pedir(servidor, '/b.js');
    expect(gerente.consultasDeEndereco).toBe(1);
    await new Promise((resolver) => setTimeout(resolver, 1050));
    await pedir(servidor, '/c.js');
    expect(gerente.consultasDeEndereco).toBe(2);
  });

  it('é descartado no POST e no DELETE', async () => {
    const gerente = new GerenteFalso([novaSala()], await subirAplicacao());
    const servidor = await subir(gerente);
    expect((await pedir(servidor, '/x')).status).toBe(200);
    await pedir(servidor, API, { method: 'DELETE' });
    expect((await pedir(servidor, '/x')).status).toBe(404);
    await pedir(servidor, API, { method: 'POST' });
    gerente.salas = [novaSala()];
    expect((await pedir(servidor, '/x')).status).toBe(200);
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
    expect(registro).toHaveBeenCalledExactlyOnceWith('Falha ao consultar o destino da sala: %s', 'incus fora do ar');
  });

  it('consulta que falha não fica memorizada', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const gerente = new GerenteFalso([novaSala()], await subirAplicacao());
    const servidor = await subir(gerente);
    vi.spyOn(gerente, 'listar').mockRejectedValueOnce(new Error('incus fora do ar'));
    expect((await pedir(servidor, '/x')).status).toBe(502);
    expect((await pedir(servidor, '/x')).status).toBe(200);
  });

  it('consulta iniciada antes do descarte não regrava o destino antigo', async () => {
    const antiga = await subirAplicacao((_req, res) => res.end('antiga'));
    const gerente = new GerenteFalso([novaSala()], await subirAplicacao((_req, res) => res.end('nova')));
    const servidor = await subir(gerente);
    const pendente = Promise.withResolvers<SalaComEndereco[]>();
    const consulta = vi.spyOn(gerente, 'listarComEndereco').mockReturnValueOnce(pendente.promise);
    const pedidoAntigo = pedir(servidor, '/x');
    await vi.waitFor(() => expect(consulta).toHaveBeenCalledOnce());
    await pedir(servidor, API, { method: 'DELETE' });
    gerente.salas = [novaSala()];
    expect((await pedir(servidor, '/x')).texto).toBe('nova');
    pendente.resolve([{ sala: novaSala(), endereco: antiga }]);
    expect((await pedidoAntigo).texto).toBe('antiga');
    expect((await pedir(servidor, '/x')).texto).toBe('nova');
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
      ['não existe mais', []],
      ['não está pronta', [novaSala({ estado: 'pausada' })]],
    ])('revalidação que conclui que a sala %s descarta o endereço', async (_caso, salas) => {
      const { gerente, servidor } = await subirConhecendo();
      gerente.salas = salas;
      await vencer();
      await pedir(servidor, '/x'); // dispara a revalidação
      await vi.waitFor(async () => expect((await pedir(servidor, '/x')).status).toBe(404));
      expect(JSON.parse((await pedir(servidor, SAUDE)).texto)).toEqual({ pronta: false });
    });

    it('revalidação iniciada antes do DELETE não ressuscita o endereço', async () => {
      const { gerente, servidor } = await subirConhecendo();
      const pendente = Promise.withResolvers<SalaComEndereco[]>();
      const consulta = vi.spyOn(gerente, 'listarComEndereco').mockReturnValueOnce(pendente.promise);
      await vencer();
      await esperarNoAr(servidor);
      expect(consulta).toHaveBeenCalledOnce();
      await pedir(servidor, API, { method: 'DELETE' });
      expect((await pedir(servidor, '/x')).status).toBe(404);
      pendente.resolve([{ sala: novaSala(), endereco: gerente.destino }]);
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
  const ERRADA = codificar('joão:errada');
  const vindoDe = (origem: string, authorization?: string) => ({
    headers: { 'x-forwarded-for': origem, ...(authorization && { authorization }) },
  });

  it('10 falhas em 5 minutos bloqueiam só aquela origem, também no upgrade', async () => {
    const relogio = { agora: 0 };
    const servidor = await subir(undefined, undefined, undefined, {
      limite: new LimiteDeTentativas(undefined, undefined, () => relogio.agora),
    });
    for (let i = 0; i < 10; i++) {
      // O começo do cabeçalho é escolhido por quem pede; só o fim é do túnel.
      expect((await pedir(servidor, '/_plataforma/', vindoDe(`9.9.9.${i}, 1.1.1.1`, ERRADA))).status).toBe(401);
    }
    for (const autorizacao of [ERRADA, CREDENCIAIS, undefined]) {
      const { status, cabecalhos, texto } = await pedir(servidor, '/_plataforma/', vindoDe('1.1.1.1', autorizacao));
      expect({ status, espera: cabecalhos['retry-after'] }).toEqual({ status: 429, espera: '300' });
      expect(JSON.parse(texto)).toEqual({ erro: expect.any(String) });
    }
    const recusa = await trocarBytes(
      servidor, upgrade('/ws', `X-Forwarded-For: 1.1.1.1\r\nAuthorization: ${CREDENCIAIS}\r\n`),
    );
    expect(recusa).toMatch(/^HTTP\/1\.1 429 /);
    expect(recusa).toContain('Retry-After: 300\r\n');
    expect((await pedir(servidor, '/_plataforma/', vindoDe('1.1.1.2', CREDENCIAIS))).status).toBe(200);
    expect((await pedir(servidor, '/_plataforma/')).status).toBe(200); // sem o cabeçalho, vale o endereço da conexão
    relogio.agora = 300_000;
    expect((await pedir(servidor, '/_plataforma/', vindoDe('1.1.1.1', CREDENCIAIS))).status).toBe(200);
  });

  it('falhas no upgrade contam, e o login certo depois de 9 zera a conta', async () => {
    const servidor = await subir();
    const falhar = async () => {
      for (let i = 0; i < 9; i++) {
        expect(await trocarBytes(servidor, upgrade('/ws', `Authorization: ${ERRADA}\r\n`))).toMatch(/^HTTP\/1\.1 401 /);
      }
    };
    await falhar();
    expect((await pedir(servidor, '/_plataforma/')).status).toBe(200);
    await falhar();
    expect((await pedir(servidor, '/_plataforma/')).status).toBe(200);
  });

  it('só senha errada conta: outro esquema de Authorization é da aplicação da sala', async () => {
    const servidor = await subir();
    for (const authorization of ['Bearer abc', 'Negotiate xyz', 'Basica abc']) {
      for (let i = 0; i < 5; i++) {
        expect((await pedir(servidor, '/api/x', { headers: { authorization } })).status).toBe(401);
        await trocarBytes(servidor, upgrade('/ws', `Authorization: ${authorization}\r\n`));
      }
    }
    expect((await pedir(servidor, '/_plataforma/')).status).toBe(200);
    const errada = ERRADA.replace('Basic', 'bASIC');
    for (let i = 0; i < 10; i++) await pedir(servidor, '/', { headers: { authorization: errada } });
    expect((await pedir(servidor, '/_plataforma/')).status).toBe(429);
  });

  it('a visita sem Authorization não conta como falha', async () => {
    const servidor = await subir();
    for (let i = 0; i < 12; i++) expect((await pedir(servidor, '/_plataforma/', { headers: {} })).status).toBe(401);
    expect((await pedir(servidor, '/_plataforma/')).status).toBe(200);
  });
});

describe('chat', () => {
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
    const chat = new Chat({
      pastaDeDados: mkdtempSync(join(raiz, 'dados-')),
      conectar: () => new ClienteDoAgente(servico.endereco, TOKEN, { esperaInicialMs: 10, esperaMaximaMs: 40 }),
    });
    encerramentos.push(() => {
      chat.encerrar(novaSala().id);
      void servico.parar().catch(() => {});
    });
    const gerente = new GerenteFalso([novaSala()], { host: '10.77.0.5', porta: 5133 });
    return { conversa, servico, gerente, chat, servidor: await subir(gerente, undefined, undefined, { chat, ...outras }) };
  }

  /** Abre o SSE e junta o que chegar. */
  async function abrir({ host, porta }: Endereco, path = EVENTOS, headers: http.OutgoingHttpHeaders = {}) {
    const pedido = http.get({ host, port: porta, path, agent: false, headers: { authorization: CREDENCIAIS, ...headers } });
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
    pedir(servidor, CHAT, { method: 'POST', headers: { authorization: CREDENCIAIS, ...headers } }, corpo);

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
    expect((await pedir(servidor, API, { method: 'DELETE' })).status).toBe(204);
    await vi.waitFor(() => expect(segunda.terminou).toBe(true));
    await vi.waitFor(() => expect(conversa.assinantes.size).toBe(0));
    expect((await pedir(servidor, EVENTOS)).status).toBe(409);
  });

  it('se a sala não pôde ser encerrada, o chat continua', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const { gerente, servidor } = await montar();
    const tela = await abrir(servidor);
    vi.spyOn(gerente, 'destruir').mockRejectedValue(new Error('volume ocupado'));
    expect((await pedir(servidor, API, { method: 'DELETE' })).status).toBe(500);
    expect(tela.terminou).toBe(false);
  });

  it('tela que não lê é desligada em vez de acumular memória', async () => {
    const { conversa, servidor } = await montar();
    const { host, porta } = servidor;
    const socket = net.connect(porta, host);
    encerramentos.push(() => socket.destroy());
    socket.on('error', () => {});
    socket.write(`GET ${EVENTOS} HTTP/1.1\r\nHost: x\r\nAuthorization: ${CREDENCIAIS}\r\n\r\n`);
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
    const { conversa, servico, servidor } = await montar();
    for (const [resposta, status] of [['aceito', 202], ['ocupado', 409], ['teto', 402]] as const) {
      conversa.resposta = resposta;
      const { status: recebido, texto } = await postar(servidor, JSON.stringify({ texto: 'mude — já' }));
      expect(recebido).toBe(status);
      if (status !== 202) expect(JSON.parse(texto)).toEqual({ erro: expect.any(String) });
    }
    expect(conversa.pedidos).toEqual(Array(3).fill('mude — já'));
    expect(await pedir(servidor, INTERROMPER, { method: 'POST' })).toMatchObject({ status: 204, texto: '' });
    expect(conversa.interrupcoes).toBe(1);
    await servico.parar();
    expect((await postar(servidor, '{"texto":"oi"}')).status).toBe(503);
    expect((await pedir(servidor, INTERROMPER, { method: 'POST' })).status).toBe(503);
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
      method: 'POST', headers: { authorization: CREDENCIAIS, 'sec-fetch-site': 'cross-site' },
    });
    expect(interromper.status).toBe(403);
    expect(conversa).toMatchObject({ pedidos: [], interrupcoes: 0 });
  });

  it('sem sala pronta: 409 com o motivo, sem deixar a conexão aberta', async () => {
    for (const salas of [[], [novaSala({ estado: 'criando' })]]) {
      const servidor = await subir(new GerenteFalso(salas));
      for (const resposta of [
        await pedir(servidor, EVENTOS),
        await postar(servidor, '{"texto":"oi"}'),
        await pedir(servidor, INTERROMPER, { method: 'POST' }),
      ]) {
        expect(resposta.status).toBe(409);
        expect(JSON.parse(resposta.texto)).toEqual({ erro: expect.any(String) });
      }
    }
  });

  it('usa o endereço memorizado, e a consulta que falha sem ele dá 503', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const { gerente, servidor } = await montar();
    await Promise.all(Array.from({ length: 5 }, () => postar(servidor, '{"texto":"oi"}')));
    expect(gerente.consultasDeEndereco).toBe(1);
    const quebrado = new GerenteFalso([novaSala()]);
    quebrado.listar = async () => { throw new Error('incus fora do ar'); };
    const outro = await subir(quebrado);
    const { status, texto } = await pedir(outro, EVENTOS);
    expect(status).toBe(503);
    expect(texto).not.toContain('incus');
  });

  it('as três rotas exigem a sala, e a que não é a ativa recebe 409', async () => {
    const { conversa, servidor } = await montar();
    const [chat, interromper, eventos] = [CHAT, INTERROMPER, EVENTOS].map((rota) => rota.replace(SALA, ''));
    const responder = async (consulta: string) => {
      const respostas = [
        await pedir(servidor, `${eventos}${consulta}`, { headers: { authorization: CREDENCIAIS, 'last-event-id': '57' } }),
        await pedir(servidor, `${chat}${consulta}`, { method: 'POST' }, '{"texto":"oi"}'),
        await pedir(servidor, `${interromper}${consulta}`, { method: 'POST' }),
      ];
      for (const { texto } of respostas) expect(JSON.parse(texto)).toEqual({ erro: expect.any(String) });
      return respostas.map(({ status }) => status);
    };
    for (const consulta of ['', '?sala=', '?sala=../x', '?sala=0A1B2C3D']) {
      expect(await responder(consulta), consulta).toEqual([400, 400, 400]);
    }
    expect(await responder('?sala=11111111')).toEqual([409, 409, 409]);
    expect(conversa).toMatchObject({ pedidos: [], interrupcoes: 0, desdes: [] });
  });

  it('a sala que acabou de ficar pronta é atendida, mesmo com a falta dela ainda na memória', async () => {
    const { gerente, servidor } = await montar();
    gerente.salas = [novaSala({ estado: 'criando' })];
    expect(JSON.parse((await pedir(servidor, SAUDE)).texto)).toEqual({ pronta: false });
    gerente.salas = [novaSala()];
    expect(JSON.parse((await pedir(servidor, API)).texto).estado).toBe('pronta');
    expect((await abrir(servidor)).resposta.statusCode).toBe(200);
  });

  it('sala trocada por fora: a nova é atendida mesmo com a antiga na memória, que segue valendo se a consulta falha', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const { gerente, servidor } = await montar();
    gerente.destino = await subirAplicacao();
    expect((await pedir(servidor, '/x')).status).toBe(200);
    const listar = vi.spyOn(gerente, 'listar').mockRejectedValueOnce(new Error('incus fora do ar'));
    const outra = EVENTOS.replace(novaSala().id, '22222222');
    expect((await pedir(servidor, outra)).status).toBe(503);
    expect((await pedir(servidor, '/x')).status).toBe(200);
    listar.mockRestore();
    gerente.salas = [novaSala({ id: '22222222' })];
    expect((await abrir(servidor, outra)).resposta.statusCode).toBe(200);
  });

  it('esquece a sala que sumiu da listagem, mas não por uma listagem que falhou ou que é mais antiga que ela', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const { conversa, chat, gerente, servidor } = await montar();
    const antiga = Promise.withResolvers<SalaComEndereco[]>();
    const consulta = vi.spyOn(gerente, 'listarComEndereco').mockReturnValueOnce(antiga.promise);
    const resposta = pedir(servidor, API);
    await vi.waitFor(() => expect(consulta).toHaveBeenCalledOnce());
    chat.acompanhar(novaSala(), gerente.destino!);
    await vi.waitFor(() => expect(conversa.assinantes.size).toBe(1));
    antiga.resolve([]);
    await resposta;
    consulta.mockRejectedValueOnce(new Error('incus fora do ar'));
    expect((await pedir(servidor, API)).status).toBe(500);
    await new Promise((resolver) => setTimeout(resolver, 100));
    expect(conversa.assinantes.size).toBe(1);

    gerente.salas = [];
    expect((await pedir(servidor, API)).texto).toBe('null');
    await vi.waitFor(() => expect(conversa.assinantes.size).toBe(0));
    await new Promise((resolver) => setTimeout(resolver, 100));
    expect(conversa.desdes).toHaveLength(1); // não tenta de novo
  });
});

describe('dados fictícios e usuários de demonstração', () => {
  const ROTA = `${API}/demonstracao?sala=${novaSala().id}`;
  const comDemonstracao: Configuracao = {
    ...configuracao,
    projeto: { ...configuracao.projeto, dadosFicticios: 'x.sql' },
    demonstracao: {
      entrar: { caminho: '/entrar', campoUsuario: '#u', campoSenha: '#s', botao: 'button' },
      usuarios: [{ perfil: 'Perfil', usuario: 'fulano', senha: 'senha-inventada', extra: 'não vai' } as never],
    },
  };
  const montar = async (salas: Sala[], config = comDemonstracao) =>
    subir(new GerenteFalso(salas, await subirAplicacao()), undefined, undefined, { configuracao: config });

  it('devolve como entrar e só perfil, usuário e senha, sem guardar em cache', async () => {
    const { status, cabecalhos, texto } = await pedir(await montar([novaSala()]), ROTA);
    expect(status).toBe(200);
    expect(cabecalhos['cache-control']).toBe('no-store');
    expect(JSON.parse(texto)).toEqual({
      entrar: comDemonstracao.demonstracao!.entrar,
      usuarios: [{ perfil: 'Perfil', usuario: 'fulano', senha: 'senha-inventada' }],
    });
  });

  it('exige o login e a sala pronta que a tela informa', async () => {
    const pronta = await montar([novaSala()]);
    expect((await pedir(pronta, ROTA, { headers: {} })).status).toBe(401);
    expect((await pedir(pronta, `${API}/demonstracao`)).status).toBe(400);
    expect((await pedir(pronta, `${API}/demonstracao?sala=ffffffff`)).status).toBe(409);
    const criando = await pedir(await montar([novaSala({ estado: 'criando' })]), ROTA);
    expect(criando.status).toBe(409);
    expect(criando.texto).not.toContain('senha-inventada');
  });

  it('GET api/sala diz o que há, sem as senhas', async () => {
    const { texto } = await pedir(await montar([novaSala()]), API);
    expect(JSON.parse(texto)).toMatchObject({ comDadosFicticios: true, comDemonstracao: true });
    expect(texto).not.toContain('senha-inventada');
  });

  it('sem nada configurado, não há rota nem marcas', async () => {
    const servidor = await montar([novaSala()], { ...configuracao, chaveDaAnthropic: '' });
    expect((await pedir(servidor, ROTA)).status).toBe(404);
    const sala = JSON.parse((await pedir(servidor, API)).texto);
    expect(sala).not.toHaveProperty('comDadosFicticios');
    expect(sala).not.toHaveProperty('comDemonstracao');
    expect(sala).not.toHaveProperty('comAgente');
  });
});
