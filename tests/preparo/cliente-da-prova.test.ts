import { once } from 'node:events';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { ClienteDaProva } from '../../src/preparo/cliente-da-prova.js';

let servidor: Server;
let cliente: ClienteDaProva;
let responder: (res: ServerResponse, corpo: string) => void;
let pedidos: { rota: string; corpo: string; token?: string }[];

beforeEach(async () => {
  pedidos = [];
  servidor = createServer(async (req: IncomingMessage, res) => {
    let corpo = '';
    for await (const parte of req) corpo += String(parte);
    pedidos.push({ rota: `${req.method} ${req.url}`, corpo, token: req.headers.authorization });
    responder(res, corpo);
  });
  servidor.listen(0, '127.0.0.1');
  await once(servidor, 'listening');
  cliente = new ClienteDaProva({ host: '127.0.0.1', porta: (servidor.address() as AddressInfo).port }, 'token-da-prova');
});
afterEach(() => {
  servidor.closeAllConnections();
  servidor.close();
});
const json = (dados: unknown, status = 200) => (res: ServerResponse) => void res.writeHead(status).end(JSON.stringify(dados));
const PAGINA = { status: 200, texto: 'Olá', vazia: false };

it('manda cada pedido com o token, e devolve só os campos conhecidos', async () => {
  responder = json({ ...PAGINA, estranho: 1 });
  expect(await cliente.ler('/x')).toEqual(PAGINA);
  expect(await cliente.ler('/x', true)).toEqual(PAGINA);
  expect(await cliente.entrar(1)).toEqual(PAGINA);
  responder = json({ situacao: 'nao-subiu', registro: 'linha', voltou: true });
  expect(await cliente.publicar({ arquivo: 'a', de: 'b', para: 'c' })).toEqual({ situacao: 'nao-subiu', detalhe: 'linha' });
  responder = json({ situacao: 'desfeita' });
  expect(await cliente.desfazer()).toEqual({ situacao: 'desfeita' });
  expect(pedidos.map(({ rota, corpo }) => [rota, corpo && JSON.parse(corpo)])).toEqual([
    ['POST /prova/ler', { caminho: '/x', semEntrar: false }], ['POST /prova/ler', { caminho: '/x', semEntrar: true }], ['POST /prova/entrar', { usuario: 1 }],
    ['POST /prova/publicar', { arquivo: 'a', de: 'b', para: 'c' }], ['POST /prova/desfazer', {}],
  ]);
  expect(new Set(pedidos.map(({ token }) => token))).toEqual(new Set(['Bearer token-da-prova']));
});

it('repassa que a página ainda estava carregando', async () => {
  responder = json({ ...PAGINA, carregando: true });
  expect(await cliente.ler('/')).toEqual({ ...PAGINA, carregando: true });
  responder = json({ ...PAGINA, carregando: 'sim' });
  expect(await cliente.ler('/')).toEqual(PAGINA);
});

it('o motivo da falha é o que o serviço diz, limitado', async () => {
  responder = json({ erro: 'x'.repeat(20_000) }, 422);
  const erro = await cliente.ler('/').then(() => expect.unreachable(), (motivo: Error) => motivo);
  expect(erro.message).toBe('x'.repeat(8000));
});

it('os segredos saem antes do corte, que deixaria só um pedaço', async () => {
  const segredo = 'segredo inventado de teste';
  const escondendo = new ClienteDaProva({ host: '127.0.0.1', porta: (servidor.address() as AddressInfo).port }, 't', {}, undefined, (texto) => texto.replaceAll(segredo, '***'));
  const texto = `${'x'.repeat(7990)}${segredo}${'y'.repeat(100)}`;
  const limpo = `${'x'.repeat(7990)}***${'y'.repeat(7)}`;
  responder = json({ erro: texto }, 422);
  await expect(escondendo.comDesistencia(new AbortController().signal).ler('/')).rejects.toThrow(new Error(limpo));
  responder = json({ situacao: 'nao-subiu', registro: texto });
  expect(await escondendo.desfazer()).toEqual({ situacao: 'nao-subiu', detalhe: limpo });
  responder = json({ ...PAGINA, telaDeErro: texto });
  expect((await escondendo.ler('/')).telaDeErro).toBe(limpo);
});

it('o que passa do que é conferido não mostra a palavra cortada', async () => {
  const escondendo = new ClienteDaProva({ host: '127.0.0.1', porta: (servidor.address() as AddressInfo).port }, 't', {}, undefined, (texto) => texto.replaceAll('segredo-inventado', '*'));
  responder = json({ erro: 'segredo-inventado '.repeat(5000) }, 422);
  const erro = await escondendo.ler('/').then(() => expect.unreachable(), (motivo: Error) => motivo);
  expect(erro.message).toMatch(/^[* ]+$/);
});

it.each([
  ['que não é JSON', (res: ServerResponse) => void res.end('<html>')], ['de outro formato', json([1])], ['sem o texto', json({ status: 200, vazia: false })],
  ['com o status errado', json({ ...PAGINA, status: '200' })], ['de outro status', json({}, 500)], ['com o motivo que não é texto', json({ erro: {} }, 422)],
])('recusa a resposta %s, sem citar o que veio', async (_qual, resposta) => {
  responder = resposta;
  await expect(cliente.ler('/')).rejects.toThrow(/^O serviço da VM de prova (respondeu|mandou)/);
});

it('recusa a resposta grande demais', async () => {
  responder = (res) => { res.writeHead(200); for (let i = 0; i < 40; i++) res.write('x'.repeat(100_000)); res.end(); };
  await expect(cliente.ler('/')).rejects.toThrow('grande demais');
});

it('para no prazo e quando se desiste', async () => {
  responder = () => {};
  const { porta } = { porta: (servidor.address() as AddressInfo).port };
  const apressado = new ClienteDaProva({ host: '127.0.0.1', porta }, 't', { leituraMs: 30, publicacaoMs: 30 });
  await expect(apressado.ler('/')).rejects.toThrow('A máquina de teste da prova não respondeu a tempo.');
  await expect(apressado.desfazer()).rejects.toThrow('A máquina de teste da prova não respondeu a tempo.');
  const desistencia = new AbortController();
  const pedido = cliente.comDesistencia(desistencia.signal).ler('/');
  setTimeout(() => desistencia.abort(new Error('parou')), 10);
  await expect(pedido).rejects.toThrow('parou');
});

it('diz se o serviço está no ar', async () => {
  responder = (res) => void res.writeHead(200).end();
  expect(await cliente.responde()).toBe(true);
  servidor.closeAllConnections();
  servidor.close();
  expect(await cliente.responde()).toBe(false);
});
