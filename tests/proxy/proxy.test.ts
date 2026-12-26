import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import http, { type IncomingHttpHeaders, type IncomingMessage, type RequestListener } from 'node:http';
import net, { type AddressInfo } from 'node:net';
import { Readable } from 'node:stream';
import { buffer } from 'node:stream/consumers';
import { afterEach, describe, expect, it } from 'vitest';
import { WebSocket, WebSocketServer } from 'ws';
import { TAG_DO_PREVIEW } from '../../src/proxy/injecao.js';
import { criarProxy, PAGINA_DE_ESPERA } from '../../src/proxy/proxy.js';
import type { Endereco } from '../../src/salas/gerente.js';

const encerramentos: (() => void)[] = [];
afterEach(() => {
  for (const encerrar of encerramentos.splice(0).reverse()) encerrar();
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

const subirAplicacao = (tratar: RequestListener) => escutar(http.createServer(tratar));

async function subirProxy(
  destino: Endereco | undefined | ((req: IncomingMessage) => Promise<Endereco | undefined>),
): Promise<Endereco> {
  const proxy = criarProxy(typeof destino === 'function' ? destino : async () => destino);
  const servidor = http.createServer((req, res) => void proxy.tratarRequisicao(req, res));
  servidor.on('upgrade', (req, socket, cabeca) => void proxy.tratarUpgrade(req, socket, cabeca));
  return escutar(servidor);
}

/** A porta é a de saída de uma conexão aberta: ninguém ouve nela, e nenhum outro teste em paralelo pode ocupá-la. */
async function enderecoForaDoAr(): Promise<Endereco> {
  const servidor = net.createServer().listen(0, '127.0.0.1');
  await once(servidor, 'listening');
  const conexao = net.connect((servidor.address() as AddressInfo).port, '127.0.0.1');
  const [[outraPonta]] = await Promise.all([once(servidor, 'connection') as Promise<[net.Socket]>, once(conexao, 'connect')]);
  encerramentos.push(() => { conexao.destroy(); outraPonta.destroy(); servidor.close(); });
  return { host: '127.0.0.1', porta: conexao.localPort! };
}

interface Opcoes extends http.RequestOptions { corpo?: string | Buffer }

function abrir({ host, porta }: Endereco, { corpo, ...opcoes }: Opcoes = {}): http.ClientRequest {
  const pedido = http.request({ host, port: porta, agent: false, ...opcoes });
  pedido.end(corpo);
  return pedido;
}

async function pedir(endereco: Endereco, opcoes?: Opcoes) {
  const [resposta] = (await once(abrir(endereco, opcoes), 'response')) as [IncomingMessage];
  const corpo = await buffer(resposta);
  return { status: resposta.statusCode, cabecalhos: resposta.headers, corpo, texto: corpo.toString() };
}

/** Escreve bytes crus e devolve tudo o que voltar até a conexão fechar. */
async function trocarBytes({ host, porta }: Endereco, bytes: string): Promise<string> {
  const socket = net.connect(porta, host);
  socket.write(bytes);
  return (await buffer(socket)).toString('latin1');
}

const PEDIDO_DE_UPGRADE =
  'GET /ws HTTP/1.1\r\nHost: sala\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n' +
  'Sec-WebSocket-Version: 13\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n\r\n';

const aceitaHtml = { accept: 'text/html,application/xhtml+xml' };

describe('requisição repassada', () => {
  async function cabecalhosRecebidos(headers: http.OutgoingHttpHeaders, metodo = 'GET') {
    let recebidos: IncomingHttpHeaders = {};
    const aplicacao = await subirAplicacao((req, res) => {
      recebidos = req.headers;
      res.end();
    });
    await pedir(await subirProxy(aplicacao), { method: metodo, headers });
    return recebidos;
  }

  it('repassa método, caminho, consulta e corpo', async () => {
    const aplicacao = await subirAplicacao(async (req, res) => {
      res.end(`${req.method} ${req.url} ${await buffer(req)}`);
    });
    const proxy = await subirProxy(aplicacao);
    const comTamanho = await pedir(proxy, { method: 'PUT', path: '/a%20b?c=1&d=%2F', corpo: 'olá' });
    expect(comTamanho.texto).toBe('PUT /a%20b?c=1&d=%2F olá');
    const emBlocos = await pedir(proxy, {
      method: 'DELETE', path: '/x', corpo: 'em blocos', headers: { 'transfer-encoding': 'chunked' },
    });
    expect(emBlocos.texto).toBe('DELETE /x em blocos');
  });

  it('envia x-forwarded-proto e x-forwarded-host recebidos; sem eles, usa http e o Host da requisição', async () => {
    expect(await cabecalhosRecebidos({
      host: 'interno', 'x-forwarded-proto': 'https', 'x-forwarded-host': 'publico.exemplo',
    })).toMatchObject({ host: 'interno', 'x-forwarded-proto': 'https', 'x-forwarded-host': 'publico.exemplo' });
    expect(await cabecalhosRecebidos({ host: 'interno:81' }))
      .toMatchObject({ host: 'interno:81', 'x-forwarded-proto': 'http', 'x-forwarded-host': 'interno:81' });
  });

  it('acrescenta o endereço do cliente ao x-forwarded-for', async () => {
    expect((await cabecalhosRecebidos({ 'x-forwarded-for': '203.0.113.7' }))['x-forwarded-for'])
      .toBe('203.0.113.7, 127.0.0.1');
    expect((await cabecalhosRecebidos({}))['x-forwarded-for']).toBe('127.0.0.1');
  });

  it('repassa o authorization, que é da aplicação', async () => {
    for (const authorization of ['Bearer abc', 'bearer Basic', 'Basico abc', 'Negotiate Basic abc']) {
      expect(await cabecalhosRecebidos({ authorization })).toMatchObject({ authorization });
    }
  });

  it('menos o Basic, em qualquer cópia: pode ser o login antigo da plataforma, que o navegador guardou', async () => {
    const copias = [
      'Authorization: Basic YTpi', 'authorization:  \t bASIC YTpi', 'AUTHORIZATION: Basic\tYTpi', 'Authorization: Basic',
      'Authorization: Bearer abc', 'Authorization: Basic YTpi',
    ].join('\r\n');
    const recebidos: string[][] = [];
    const servidor = http.createServer((req, res) => { recebidos.push(req.rawHeaders); res.end(); });
    servidor.on('upgrade', (req, socket) => { recebidos.push(req.rawHeaders); socket.end('HTTP/1.1 400 Bad Request\r\n\r\n'); });
    const proxy = await subirProxy(await escutar(servidor));
    await trocarBytes(proxy, `GET / HTTP/1.1\r\nHost: sala\r\nConnection: close\r\n${copias}\r\n\r\n`);
    await trocarBytes(proxy, PEDIDO_DE_UPGRADE.replace('\r\n\r\n', `\r\n${copias}\r\n\r\n`));
    const autorizacoes = recebidos.map((brutos) => brutos.filter((_, i) => brutos[i - 1]?.toLowerCase() === 'authorization' && i % 2));
    expect(autorizacoes).toEqual([['Bearer abc'], ['Bearer abc']]);
  });

  it.each([
    ['plataforma_sessao=t', undefined],
    ['a=1; plataforma_sessao=t; b="x y"; c', 'a=1; b="x y"; c'],
    ['plataforma_sessao=t; a=1', 'a=1'],
    ['a=1;plataforma_sessao=t', 'a=1'],
    ['a=1; plataforma_sessao=t; plataforma_sessao=u', 'a=1'],
    ['plataforma_sessao', undefined],
    ['a=1;b=2;  c=plataforma_sessao=3; plataforma_sessao2=4; Plataforma_Sessao=5', 'a=1;b=2;  c=plataforma_sessao=3; plataforma_sessao2=4; Plataforma_Sessao=5'],
  ])('do cookie "%s" chega "%s"', async (enviado, recebido) => {
    expect((await cabecalhosRecebidos({ cookie: enviado })).cookie).toBe(recebido);
  });

  it('pede accept-encoding: identity à aplicação', async () => {
    expect((await cabecalhosRecebidos({ 'accept-encoding': 'gzip, br' }))['accept-encoding']).toBe('identity');
  });

  it('não repassa a validação do cache do navegador', async () => {
    const recebidos: IncomingHttpHeaders[] = [];
    const proxy = await subirProxy(await subirAplicacao((req, res) => { recebidos.push(req.headers); res.end(); }));
    const headers = { 'if-none-match': '"antigo"', 'if-modified-since': 'Thu, 24 Dec 2026 23:06:35 GMT' };
    for (const method of ['GET', 'HEAD', 'PUT']) await pedir(proxy, { method, headers });
    expect(recebidos.map((h) => [h['if-none-match'], h['if-modified-since']])).toEqual([
      [undefined, undefined], [undefined, undefined], [headers['if-none-match'], headers['if-modified-since']],
    ]);
  });

  it('não repassa cabeçalhos de conexão nem os citados em connection', async () => {
    const recebidos = await cabecalhosRecebidos({
      connection: 'keep-alive, x-so-deste-trecho', 'x-so-deste-trecho': '1', 'keep-alive': 'timeout=5',
      te: 'trailers', 'proxy-authorization': 'Basic abc', 'x-comum': '2',
    });
    expect(recebidos['x-comum']).toBe('2');
    expect(recebidos.connection).toBe('close');
    for (const nome of ['x-so-deste-trecho', 'keep-alive', 'te', 'proxy-authorization']) {
      expect(recebidos).not.toHaveProperty(nome);
    }
  });

  it('citar content-length em connection não separa o corpo do pedido', async () => {
    const aplicacao = await subirAplicacao(async (req, res) => { res.end(await buffer(req)); });
    const { texto } = await pedir(await subirProxy(aplicacao), {
      method: 'POST', corpo: 'corpo', headers: { connection: 'close, content-length', 'content-length': 5 },
    });
    expect(texto).toBe('corpo');
  });

  it('POST sem corpo chega com content-length: 0', async () => {
    const aplicacao = await subirAplicacao((req, res) => res.end(JSON.stringify(req.headers)));
    const resposta = await trocarBytes(
      await subirProxy(aplicacao),
      'POST / HTTP/1.1\r\nHost: sala\r\nConnection: close\r\n\r\n',
    );
    expect(resposta).toContain('"content-length":"0"');
    expect(resposta).not.toContain('"transfer-encoding"');
  });

  it('entrega a requisição a quem resolve o destino', async () => {
    const aplicacao = await subirAplicacao((_req, res) => res.end('sala'));
    const proxy = await subirProxy(async (req) => (req.headers.cookie === 'sala=1' ? aplicacao : undefined));
    expect((await pedir(proxy, { headers: { cookie: 'sala=1' } })).texto).toBe('sala');
    expect((await pedir(proxy)).status).toBe(404);
  });
});

describe('processos de apoio', () => {
  it('cada caminho vai à porta do processo dele, e o resto à de entrada, com o mesmo tratamento', async () => {
    const vistos: IncomingHttpHeaders[] = [];
    const subir = (nome: string) => subirAplicacao((req, res) => {
      vistos.push(req.headers);
      res.setHeader('set-cookie', ['plataforma_sessao=x', 'a=1']);
      res.setHeader('content-type', 'text/html');
      res.end(`<head></head>${nome} ${req.url}`);
    });
    const [entrada, api, imagens, v2] = await Promise.all(['entrada', 'api', 'imagens', 'v2'].map(subir));
    const proxy = await subirProxy({
      ...entrada!,
      apoio: [
        { porta: api!.porta, caminhos: ['/api', '/outros'] }, { porta: imagens!.porta, caminhos: ['/imagens'] },
        { porta: v2!.porta, caminhos: ['/api/v2'] },
      ],
    });
    for (const [caminho, nome] of [
      ['/', 'entrada'], ['/api', 'api'], ['/api/', 'api'], ['/api/x?y=/imagens', 'api'], ['/api?x=1', 'api'], ['/outros/1', 'api'],
      ['/api/v2', 'v2'], ['/api/v2/z', 'v2'], ['/api/v20', 'api'], ['/imagens/a.png', 'imagens'],
      ['/apis', 'entrada'], ['/x/api', 'entrada'], ['/?volta=/api/x', 'entrada'], ['/API/x', 'entrada'],
    ]) {
      const { texto, cabecalhos } = await pedir(proxy, { path: caminho, headers: { cookie: 'plataforma_sessao=t; b=2', authorization: 'Basic eA==' } });
      expect(texto).toContain(`${nome} ${caminho}`);
      expect(texto).toContain(TAG_DO_PREVIEW);
      expect(cabecalhos['set-cookie']).toEqual(['a=1']);
    }
    for (const cabecalhos of vistos) {
      expect(cabecalhos).toMatchObject({ cookie: 'b=2', 'x-forwarded-for': '127.0.0.1' });
      expect(cabecalhos).not.toHaveProperty('authorization');
    }
  });

  it('com o processo de apoio fora do ar, só os caminhos dele falham', async () => {
    const entrada = await subirAplicacao((_req, res) => res.end('entrada'));
    const proxy = await subirProxy({ ...entrada, apoio: [{ porta: (await enderecoForaDoAr()).porta, caminhos: ['/api'] }] });
    expect((await pedir(proxy, { path: '/api/x' })).status).toBe(502);
    expect((await pedir(proxy, { path: '/x' })).texto).toBe('entrada');
  });
});

describe('resposta repassada', () => {
  it('injeta a tag em resposta text/html e ajusta o content-length', async () => {
    const html = '<head></head><body>ação</body>';
    const aplicacao = await subirAplicacao((_req, res) => {
      res.writeHead(200, {
        'content-type': 'text/html; charset=utf-8', 'content-length': Buffer.byteLength(html),
        etag: '"v1"', 'last-modified': 'Wed, 01 Jan 2025 00:00:00 GMT', 'x-app': '1',
      });
      res.end(html);
    });
    const { status, cabecalhos, corpo, texto } = await pedir(await subirProxy(aplicacao));
    expect(status).toBe(200);
    expect(texto).toBe(`<head>${TAG_DO_PREVIEW}</head><body>ação</body>`);
    expect(cabecalhos['content-length']).toBe(String(corpo.length));
    expect(cabecalhos['x-app']).toBe('1');
    expect(cabecalhos).not.toHaveProperty('etag');
    expect(cabecalhos).not.toHaveProperty('last-modified');
  });

  it('injeta em HTML enviado em blocos, trocando transfer-encoding por content-length', async () => {
    const aplicacao = await subirAplicacao((_req, res) => {
      res.setHeader('content-type', 'text/html');
      res.write('<head></he');
      res.end('ad>');
    });
    const { cabecalhos, corpo, texto } = await pedir(await subirProxy(aplicacao));
    expect(texto).toBe(`<head>${TAG_DO_PREVIEW}</head>`);
    expect(cabecalhos['content-length']).toBe(String(corpo.length));
    expect(cabecalhos).not.toHaveProperty('transfer-encoding');
  });

  it('a injeção preserva os bytes de qualquer charset', async () => {
    const resto = Buffer.from(Array.from({ length: 256 }, (_, i) => i));
    const aplicacao = await subirAplicacao((_req, res) => {
      res.setHeader('content-type', 'text/html; charset=windows-1252');
      res.end(Buffer.concat([Buffer.from('<head></head>'), resto]));
    });
    const { corpo } = await pedir(await subirProxy(aplicacao));
    expect(corpo.equals(Buffer.concat([Buffer.from(`<head>${TAG_DO_PREVIEW}</head>`), resto]))).toBe(true);
  });

  it.each([
    ['que não é HTML', 200, { 'content-type': 'application/json' }],
    ['HTML comprimida', 200, { 'content-type': 'text/html', 'content-encoding': 'gzip' }],
    ['HTML parcial', 206, { 'content-type': 'text/html', 'content-range': 'bytes 0-12/99' }],
  ])('não altera resposta %s', async (_nome, codigo, cabecalhosDaAplicacao) => {
    const aplicacao = await subirAplicacao((_req, res) => {
      res.writeHead(codigo, { ...cabecalhosDaAplicacao, etag: '"v1"', 'content-length': 13 });
      res.end('<head></head>');
    });
    const { status, cabecalhos, texto } = await pedir(await subirProxy(aplicacao));
    expect(status).toBe(codigo);
    expect(texto).toBe('<head></head>');
    expect(cabecalhos).toMatchObject({ ...cabecalhosDaAplicacao, etag: '"v1"', 'content-length': '13' });
  });

  it.each([['HEAD', 200], ['GET', 204], ['GET', 304]])(
    '%s com status %i não tem corpo: cabeçalhos seguem como vieram',
    async (metodo, codigo) => {
      const aplicacao = await subirAplicacao((_req, res) => {
        res.writeHead(codigo, { 'content-type': 'text/html', etag: '"v1"', ...(codigo === 204 ? {} : { 'content-length': 13 }) });
        res.end();
      });
      const { status, cabecalhos, corpo } = await pedir(await subirProxy(aplicacao), { method: metodo });
      expect(status).toBe(codigo);
      expect(corpo).toHaveLength(0);
      expect(cabecalhos.etag).toBe('"v1"');
      expect(cabecalhos['content-length']).toBe(codigo === 204 ? undefined : '13');
    },
  );

  it('repassa 5 MB de application/octet-stream sem acumular', async () => {
    const total = 5 * 1024 * 1024;
    let concluir = () => {};
    let terminou = false;
    const aplicacao = await subirAplicacao((_req, res) => {
      res.writeHead(200, { 'content-type': 'application/octet-stream', 'content-length': total });
      res.write(Buffer.alloc(1024, 1));
      concluir = () => {
        terminou = true;
        res.end(Buffer.alloc(total - 1024, 2));
      };
    });
    const [resposta] = (await once(abrir(await subirProxy(aplicacao)), 'response')) as [IncomingMessage];
    const [primeiro] = (await once(resposta, 'data')) as [Buffer];
    expect(terminou).toBe(false);
    let recebidos = primeiro.length;
    resposta.on('data', (bloco: Buffer) => { recebidos += bloco.length; });
    concluir();
    await once(resposta, 'end');
    expect(recebidos).toBe(total);
  });

  it('entrega os cabeçalhos antes de a aplicação enviar o corpo', async () => {
    const aplicacao = await subirAplicacao((_req, res) => {
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.flushHeaders();
    });
    const pedido = abrir(await subirProxy(aplicacao));
    pedido.on('error', () => {});
    const [resposta] = (await once(pedido, 'response')) as [IncomingMessage];
    expect(resposta.headers['content-type']).toBe('text/event-stream');
    pedido.destroy();
  });

  it('HTML para baixar segue sem alteração', async () => {
    const html = '<head></head>';
    for (const disposicao of ['attachment', 'Attachment; filename="a.html"']) {
      const aplicacao = await subirAplicacao((_req, res) => {
        res.writeHead(200, { 'content-type': 'text/html', 'content-disposition': disposicao, etag: '"v1"' });
        res.end(html);
      });
      const { cabecalhos, texto } = await pedir(await subirProxy(aplicacao));
      expect(texto, disposicao).toBe(html);
      expect(cabecalhos.etag).toBe('"v1"');
    }
    const aplicacao = await subirAplicacao((_req, res) => {
      res.writeHead(200, { 'content-type': 'text/html', 'content-disposition': 'inline; filename="attachment"' });
      res.end(html);
    });
    expect((await pedir(await subirProxy(aplicacao))).texto).toContain(TAG_DO_PREVIEW);
  });

  describe('HTML grande', () => {
    const MIB = 1024 * 1024;
    const inicio = Buffer.from('<head></head>');

    it.each([['content-length', true], ['blocos', false]])(
      'até 10 MB recebe a tag; um byte a mais segue sem alteração (%s)',
      async (_caso, comTamanho) => {
        for (const [tamanho, injetada] of [[10 * MIB, true], [10 * MIB + 1, false]] as const) {
          const pagina = Buffer.concat([inicio, Buffer.alloc(tamanho - inicio.length, 'abcdefg')]);
          const aplicacao = await subirAplicacao((_req, res) => {
            res.writeHead(200, { 'content-type': 'text/html', etag: '"v1"', ...(comTamanho && { 'content-length': tamanho }) });
            res.end(pagina);
          });
          const { cabecalhos, corpo } = await pedir(await subirProxy(aplicacao));
          expect(corpo.includes(TAG_DO_PREVIEW)).toBe(injetada);
          expect(cabecalhos.etag).toBe(injetada ? undefined : '"v1"');
          if (!injetada) expect(corpo.equals(pagina)).toBe(true);
        }
      },
    );

    it('é repassado no ritmo do cliente, sem perder nem trocar bytes', async () => {
      const total = 128;
      const enviado = createHash('sha256');
      let blocosLidos = 0;
      const aplicacao = await subirAplicacao((_req, res) => {
        res.writeHead(200, { 'content-type': 'text/html' });
        Readable.from((function* () {
          for (; blocosLidos < total; blocosLidos++) {
            const bloco = Buffer.alloc(MIB, `bloco ${blocosLidos};`);
            enviado.update(bloco);
            yield bloco;
          }
        })()).pipe(res);
      });
      const [resposta] = (await once(abrir(await subirProxy(aplicacao)), 'response')) as [IncomingMessage];
      // Sem ninguém lendo, a aplicação para de enviar quando os buffers da conexão enchem.
      let anterior = -1;
      while (blocosLidos !== anterior) {
        anterior = blocosLidos;
        await new Promise((resolver) => setTimeout(resolver, 300));
      }
      expect(blocosLidos).toBeLessThan(total / 2);
      const recebido = createHash('sha256');
      let tamanho = 0;
      for await (const bloco of resposta as AsyncIterable<Buffer>) {
        recebido.update(bloco);
        tamanho += bloco.length;
      }
      expect(tamanho).toBe(total * MIB);
      expect(recebido.digest('hex')).toBe(enviado.digest('hex'));
    }, 20_000);

    it('aplicação que cai depois dos 10 MB encerra a conexão com o cliente', async () => {
      const aplicacao = await subirAplicacao((_req, res) => {
        res.writeHead(200, { 'content-type': 'text/html' });
        res.write(Buffer.alloc(12 * MIB, 'a'), () => res.destroy());
      });
      await expect(pedir(await subirProxy(aplicacao))).rejects.toMatchObject({ code: 'ECONNRESET' });
    });
  });

  describe('cópia guardada pelo navegador', () => {
    // Como a aplicação em desenvolvimento: anuncia o ETag novo, mas ainda responde 304 para o da compilação.
    const subirComCssMudado = async () => subirProxy(await subirAplicacao((req, res) => {
      if (req.headers['if-none-match'] === '"antigo"') return void res.writeHead(304).end();
      res.writeHead(200, { 'Content-Type': 'text/css', ETag: '"novo"', 'Cache-Control': 'no-cache' }).end('a{}');
    }));

    it('a antiga é trocada pela nova, mesmo que a aplicação diga que nada mudou', async () => {
      const { status, texto } = await pedir(await subirComCssMudado(), { headers: { 'if-none-match': '"antigo"' } });
      expect([status, texto]).toEqual([200, 'a{}']);
    });

    it.each(['"novo"', 'W/"novo"', '"outro", "novo"'])('a atual (%s) recebe 304 sem corpo', async (etag) => {
      const { status, texto, cabecalhos } = await pedir(await subirComCssMudado(), { headers: { 'if-none-match': etag } });
      expect([status, texto]).toEqual([304, '']);
      expect(cabecalhos).toMatchObject({ etag: '"novo"', 'cache-control': 'no-cache' });
      expect(cabecalhos['content-length']).toBeUndefined();
    });
  });

  it('repassa set-cookie e o status de um redirecionamento sem seguir', async () => {
    const aplicacao = await subirAplicacao((_req, res) => {
      res.writeHead(302, { location: '/entrar', 'set-cookie': ['a=1; Path=/', 'b=2; HttpOnly'] });
      res.end();
    });
    const { status, cabecalhos } = await pedir(await subirProxy(aplicacao));
    expect(status).toBe(302);
    expect(cabecalhos.location).toBe('/entrar');
    expect(cabecalhos['set-cookie']).toEqual(['a=1; Path=/', 'b=2; HttpOnly']);
  });

  it('descarta o set-cookie com o nome do cookie da plataforma, e só ele', async () => {
    const outros = ['a=plataforma_sessao; Path=/', 'plataforma_sessao2=1', 'b=2; HttpOnly'];
    const proxy = await subirProxy(await subirAplicacao((_req, res) => {
      // Sem nome, o navegador guarda só o valor e o devolve como se fosse o cookie da plataforma.
      const daPlataforma = ['plataforma_sessao=x; Path=/', ' plataforma_sessao =x', '=plataforma_sessao=x', 'plataforma_sessao'];
      res.writeHead(200, { 'set-cookie': [...daPlataforma, ...outros] }).end();
    }));
    expect((await pedir(proxy)).cabecalhos['set-cookie']).toEqual(outros);
  });

  it('não repassa cabeçalhos de conexão da aplicação', async () => {
    const aplicacao = await subirAplicacao((_req, res) => {
      res.writeHead(200, { connection: 'close, x-interno', 'x-interno': '1', 'proxy-authenticate': 'Basic', 'x-app': '1' });
      res.end();
    });
    const { cabecalhos } = await pedir(await subirProxy(aplicacao));
    expect(cabecalhos['x-app']).toBe('1');
    expect(cabecalhos).not.toHaveProperty('x-interno');
    expect(cabecalhos).not.toHaveProperty('proxy-authenticate');
  });
});

describe('falhas no meio da requisição', () => {
  it.each(['application/octet-stream', 'text/html'])(
    'cliente que desconecta aborta o pedido à aplicação (%s)',
    async (tipo) => {
      const { promise: abortado, resolve: abortar } = Promise.withResolvers<void>();
      const { promise: chegou, resolve: chegar } = Promise.withResolvers<void>();
      const aplicacao = await subirAplicacao((_req, res) => {
        res.on('close', abortar);
        res.writeHead(200, { 'content-type': tipo });
        res.write('começo');
        chegar();
      });
      const pedido = abrir(await subirProxy(aplicacao));
      pedido.on('error', () => {});
      await chegou;
      pedido.destroy();
      await abortado;
    },
  );

  async function subirAplicacaoQueCaiNoMeio(tipo: string) {
    return subirAplicacao((_req, res) => {
      res.writeHead(200, { 'content-type': tipo, 'content-length': 1000 });
      res.write('começo', () => res.destroy());
    });
  }

  it('aplicação que cai no meio da resposta encerra a conexão com o cliente', async () => {
    const proxy = await subirProxy(await subirAplicacaoQueCaiNoMeio('application/octet-stream'));
    await expect(pedir(proxy)).rejects.toMatchObject({ code: 'ECONNRESET' });
  });

  it('aplicação que cai no meio de um HTML: 503 com PAGINA_DE_ESPERA, pois nada foi enviado ainda', async () => {
    const proxy = await subirProxy(await subirAplicacaoQueCaiNoMeio('text/html'));
    const { status, texto } = await pedir(proxy, { headers: aceitaHtml });
    expect(status).toBe(503);
    expect(texto).toBe(PAGINA_DE_ESPERA);
  });

  it.each([
    ['caractere inválido no motivo', 'HTTP/1.1 200 O\x01K', 'text/plain'],
    ['caractere inválido no motivo, sem corpo', 'HTTP/1.1 204 O\x01K', 'text/plain'],
    ['caractere inválido no motivo, em HTML', 'HTTP/1.1 200 O\x01K', 'text/html'],
    ['status fora da faixa', 'HTTP/1.1 099 X', 'text/plain'],
    ['101 que ninguém pediu', 'HTTP/1.1 101 X\r\nConnection: Upgrade\r\nUpgrade: x', 'text/plain'],
  ])('resposta malformada não derruba a plataforma: %s', async (_nome, linha, tipo) => {
    const aplicacao = await escutar(net.createServer((socket) => {
      socket.on('error', () => {});
      socket.once('data', () => socket.write(`${linha}\r\nContent-Type: ${tipo}\r\nContent-Length: 0\r\n\r\n`));
    }));
    const proxy = await subirProxy(aplicacao);
    const { status, texto } = await pedir(proxy, { headers: aceitaHtml });
    expect(status).toBe(503);
    expect(texto).toBe(PAGINA_DE_ESPERA);
    expect((await pedir(proxy)).status).toBe(502);
    // No upgrade, a plataforma continua de pé e encerra a conexão.
    if (!linha.includes(' 101 ')) await trocarBytes(proxy, PEDIDO_DE_UPGRADE);
    expect((await pedir(proxy)).status).toBe(502);
  });

  it('aplicação que cai durante o envio: 502, e a conexão do cliente segue utilizável', async () => {
    let derrubar = true;
    const aplicacao = await subirAplicacao((req, res) => {
      if (derrubar) req.socket.destroy();
      else res.end('de volta');
    });
    const proxy = await subirProxy(aplicacao);
    const agent = new http.Agent({ keepAlive: true, maxSockets: 1 });
    encerramentos.push(() => agent.destroy());
    const envio = await pedir(proxy, { agent, method: 'POST', corpo: Buffer.alloc(3 * 1024 * 1024) });
    expect(envio.status).toBe(502);
    derrubar = false;
    expect((await pedir(proxy, { agent })).texto).toBe('de volta');
  });
});

describe('sem aplicação para atender', () => {
  it('aplicação fora do ar, pedido que aceita text/html: 503 com PAGINA_DE_ESPERA', async () => {
    const { status, cabecalhos, texto } = await pedir(await subirProxy(await enderecoForaDoAr()), { headers: aceitaHtml });
    expect(status).toBe(503);
    expect(texto).toBe(PAGINA_DE_ESPERA);
    expect(cabecalhos['cache-control']).toBe('no-store');
    expect(cabecalhos['content-type']).toBe('text/html; charset=utf-8');
    expect(PAGINA_DE_ESPERA).toContain('Aplicando alteração…');
    expect(PAGINA_DE_ESPERA).toContain(TAG_DO_PREVIEW);
    expect(PAGINA_DE_ESPERA).toMatch(/<html lang="pt-BR" data-plataforma-espera>/);
  });

  it('aplicação fora do ar, outro tipo de pedido: 502 sem corpo', async () => {
    const { status, corpo } = await pedir(await subirProxy(await enderecoForaDoAr()));
    expect(status).toBe(502);
    expect(corpo).toHaveLength(0);
  });

  it('falha ao resolver o destino conta como aplicação fora do ar', async () => {
    const proxy = await subirProxy(async () => { throw new Error('incus indisponível'); });
    expect((await pedir(proxy, { headers: aceitaHtml })).status).toBe(503);
    expect((await pedir(proxy)).status).toBe(502);
    expect(await trocarBytes(proxy, PEDIDO_DE_UPGRADE)).toMatch(/^HTTP\/1\.1 502 /);
  });

  it('sem sala ativa, pedido que aceita text/html: 302 para /_plataforma/', async () => {
    const { status, cabecalhos } = await pedir(await subirProxy(undefined), { headers: aceitaHtml });
    expect(status).toBe(302);
    expect(cabecalhos.location).toBe('/_plataforma/');
  });

  it('sem sala ativa, outro tipo de pedido: 404', async () => {
    const proxy = await subirProxy(undefined);
    expect((await pedir(proxy)).status).toBe(404);
    expect(await trocarBytes(proxy, PEDIDO_DE_UPGRADE)).toMatch(/^HTTP\/1\.1 404 /);
  });

  it('VM que não responde à conexão: desiste em cerca de 5 s', async () => {
    // Processo que escuta sem nunca aceitar: com a fila cheia, o Linux descarta novas conexões em silêncio.
    const mudo = spawn(process.execPath, ['-e', `
      const s = require('node:net').createServer().listen({ port: 0, host: '127.0.0.1', backlog: 1 }, () => {
        require('node:fs').writeSync(1, String(s.address().port));
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0);
      });`]);
    encerramentos.push(() => mudo.kill('SIGKILL'));
    const [saida] = (await once(mudo.stdout, 'data')) as [Buffer];
    const destino = { host: '127.0.0.1', porta: Number(saida.toString()) };
    for (let i = 0; i < 4; i++) {
      const ocupante = net.connect(destino.porta, destino.host).on('error', () => {});
      encerramentos.push(() => ocupante.destroy());
    }
    await new Promise((resolve) => setTimeout(resolve, 200));
    const inicio = performance.now();
    expect((await pedir(await subirProxy(destino))).status).toBe(502);
    const decorrido = performance.now() - inicio;
    expect(decorrido).toBeGreaterThan(4_500);
    expect(decorrido).toBeLessThan(7_000);
  }, 15_000);
});

describe('WebSocket', () => {
  async function subirEco() {
    const servidor = http.createServer();
    const eco = new WebSocketServer({ server: servidor });
    const { promise: conexao, resolve } = Promise.withResolvers<[WebSocket, IncomingMessage]>();
    eco.on('connection', (ws, req) => {
      ws.on('message', (dados, binario) => ws.send(dados, { binary: binario }));
      resolve([ws, req]);
    });
    return { aplicacao: await escutar(servidor), conexao };
  }

  const urlDe = ({ host, porta }: Endereco) => `ws://${host}:${porta}/_blazor?id=1`;

  it.each(['cliente', 'aplicação'])(
    'WebSocket: mensagens vão e voltam, e fechar de um lado fecha o outro (%s)',
    async (quemFecha) => {
      const { aplicacao, conexao } = await subirEco();
      const cliente = new WebSocket(urlDe(await subirProxy(aplicacao)), {
        headers: { authorization: 'Bearer abc', cookie: 'plataforma_sessao=t; a=1', 'x-forwarded-proto': 'https' },
      });
      await once(cliente, 'open');
      const [ladoDaAplicacao, req] = await conexao;
      expect(req.url).toBe('/_blazor?id=1');
      expect(req.headers).toMatchObject({ authorization: 'Bearer abc', cookie: 'a=1' });
      expect(req.headers).toMatchObject({ 'x-forwarded-proto': 'https', 'x-forwarded-for': '127.0.0.1' });

      for (const mensagem of ['olá', 'x'.repeat(300_000)]) {
        cliente.send(mensagem);
        const [resposta] = (await once(cliente, 'message')) as [Buffer];
        expect(resposta.toString()).toBe(mensagem);
      }

      const [fecha, outro] = quemFecha === 'cliente' ? [cliente, ladoDaAplicacao] : [ladoDaAplicacao, cliente];
      const fechado = once(outro, 'close');
      fecha.close(4001, 'fim');
      const [codigo] = await fechado;
      expect(codigo).toBe(4001);
    },
  );

  it('o de um caminho de apoio vai à porta dele, sem o cookie da plataforma', async () => {
    const [entrada, api] = [await enderecoForaDoAr(), await subirEco()];
    const { host, porta } = await subirProxy({ ...entrada, apoio: [{ porta: api.aplicacao.porta, caminhos: ['/api'] }] });
    const cliente = new WebSocket(`ws://${host}:${porta}/api/tempo-real?x=1`, { headers: { cookie: 'plataforma_sessao=t; a=1' } });
    await once(cliente, 'open');
    const [, req] = await api.conexao;
    expect(req.url).toBe('/api/tempo-real?x=1');
    expect(req.headers.cookie).toBe('a=1');
    cliente.terminate();
  });

  it.each(['cliente', 'aplicação'])('queda abrupta de um lado encerra o outro (%s)', async (quemCai) => {
    const { aplicacao, conexao } = await subirEco();
    const cliente = new WebSocket(urlDe(await subirProxy(aplicacao)));
    await once(cliente, 'open');
    const [ladoDaAplicacao] = await conexao;
    const [cai, outro] = quemCai === 'cliente' ? [cliente, ladoDaAplicacao] : [ladoDaAplicacao, cliente];
    const fechado = once(outro, 'close');
    cai.terminate();
    await fechado;
  });

  it('encaminha o que o cliente enviou junto com o pedido de upgrade', async () => {
    const servidor = http.createServer();
    servidor.on('upgrade', (_req, socket, cabeca: Buffer) => {
      socket.write('HTTP/1.1 101 Switching Protocols\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n\r\ninicio;');
      let recebido = cabeca.toString();
      const conferir = () => { if (recebido === 'adiantado') socket.end(`recebi ${recebido}`); };
      socket.on('data', (dados: Buffer) => { recebido += dados; conferir(); });
      conferir();
    });
    const resposta = await trocarBytes(await subirProxy(await escutar(servidor)), `${PEDIDO_DE_UPGRADE}adiantado`);
    expect(resposta).toMatch(/^HTTP\/1\.1 101 /);
    expect(resposta).toMatch(/\r\n\r\ninicio;recebi adiantado$/);
  });

  it('aplicação que recusa o upgrade: a resposta dela chega ao cliente e a conexão se encerra', async () => {
    const aplicacao = await subirAplicacao((_req, res) => {
      res.writeHead(401, { 'x-motivo': 'sessao', 'set-cookie': ['a=1', 'plataforma_sessao=x', 'b=2'] });
      res.write('não ');
      res.end('autorizado');
    });
    const resposta = Buffer.from(await trocarBytes(await subirProxy(aplicacao), PEDIDO_DE_UPGRADE), 'latin1').toString();
    expect(resposta).toMatch(/^HTTP\/1\.1 401 Unauthorized\r\n/);
    expect(resposta).toContain('x-motivo: sessao\r\nset-cookie: a=1\r\nset-cookie: b=2\r\n');
    expect(resposta).toMatch(/\r\nConnection: close\r\n\r\nnão autorizado$/);
    expect(resposta).not.toMatch(/transfer-encoding/i);
  });

  it('cliente que desiste durante o handshake aborta o pedido à aplicação', async () => {
    const { promise: chegou, resolve: chegar } = Promise.withResolvers<net.Socket>();
    const servidor = http.createServer();
    servidor.on('upgrade', (_req, socket) => chegar(socket as net.Socket));
    const { host, porta } = await subirProxy(await escutar(servidor));
    const cliente = net.connect(porta, host);
    cliente.write(PEDIDO_DE_UPGRADE);
    const ladoDaAplicacao = await chegou;
    ladoDaAplicacao.on('error', () => {}).resume();
    const fechado = once(ladoDaAplicacao, 'end');
    cliente.destroy();
    await fechado;
  });

  it('WebSocket com a aplicação fora do ar: o socket é encerrado sem derrubar o processo', async () => {
    const proxy = await subirProxy(await enderecoForaDoAr());
    const cliente = new WebSocket(urlDe(proxy));
    const [erro] = (await once(cliente, 'error')) as [Error];
    expect(erro.message).toContain('502');
    expect((await pedir(proxy)).status).toBe(502);
  });
});
