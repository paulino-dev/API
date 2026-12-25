import http, { type IncomingMessage } from 'node:http';
import net from 'node:net';
import { setTimeout as esperar } from 'node:timers/promises';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { criarPortaLocal } from '../../agente/src/portao.ts';
import { criarServidorDoAgente } from '../../agente/src/servidor.ts';
import { ConexoesDasSalas, manterConexoes } from '../../src/portao/conexoes.js';
import { ligarPortao } from '../../src/portao/ligacao.js';
import { criarPortao } from '../../src/portao/portao.js';
import type { Endereco } from '../../src/salas/gerente.js';
import { ConversaFalsa, escutar, TOKEN } from '../apoio/servico-falso.js';

const encerramentos: (() => unknown)[] = [];
let registro: ReturnType<typeof vi.spyOn>;
beforeEach(() => { registro = vi.spyOn(console, 'error').mockImplementation(() => {}); });
afterEach(async () => {
  for (const encerrar of encerramentos.splice(0).reverse()) await encerrar();
  vi.restoreAllMocks();
});

/** Uma sala que aceita as conexões do portão e as guarda. */
async function subirSala(porta = 0) {
  const instantes: number[] = [];
  const sockets: net.Socket[] = [];
  const pedidos: IncomingMessage[] = [];
  const servidor = http.createServer((_req, res) => res.writeHead(404).end());
  servidor.on('upgrade', (req, socket: net.Socket) => {
    instantes.push(performance.now());
    pedidos.push(req);
    sockets.push(socket.on('error', () => {}).on('end', () => socket.destroy()).resume());
    socket.write('HTTP/1.1 101 Switching Protocols\r\nConnection: Upgrade\r\nUpgrade: portao\r\n\r\n');
  });
  const escuta = await escutar(servidor, porta);
  encerramentos.push(() => escuta.parar().catch(() => {}));
  return { ...escuta, instantes, sockets, pedidos, abertos: () => sockets.filter((s) => !s.destroyed) };
}

function manter(endereco: Endereco, opcoes: Partial<Parameters<typeof manterConexoes>[0]> = {}) {
  const recebidos: net.Socket[] = [];
  const parar = manterConexoes({
    endereco, token: TOKEN, esperaInicialMs: 40, esperaMaximaMs: 160,
    receber: (socket) => void recebidos.push(socket.on('error', () => {}).resume()), ...opcoes,
  });
  encerramentos.push(parar);
  return { recebidos, parar };
}

it('mantém quatro conexões livres, com o token da sala, e repõe a que for usada', async () => {
  const sala = await subirSala();
  const { recebidos } = manter(sala.endereco);
  await vi.waitFor(() => expect(recebidos).toHaveLength(4));
  expect(sala.pedidos[0]).toMatchObject({ method: 'GET', url: '/portao', headers: { upgrade: 'portao', authorization: `Bearer ${TOKEN}` } });
  await esperar(100);
  expect(sala.sockets).toHaveLength(4);
  sala.sockets[1]!.end('GET / HTTP/1.1\r\n\r\n');
  await vi.waitFor(() => expect(recebidos).toHaveLength(5));
  expect(sala.abertos()).toHaveLength(4);
});

it('o que a sala mandar junto com a aceitação não se perde', async () => {
  const falsa = net.createServer((s) => s.once('data', () => s.write(
    'HTTP/1.1 101 Switching Protocols\r\nConnection: Upgrade\r\nUpgrade: portao\r\n\r\nPOST /nada HTTP/1.1\r\nHost: x\r\nContent-Length: 0\r\n\r\n')));
  const { endereco, parar } = await escutar(falsa);
  encerramentos.push(parar);
  const portao = criarPortao({ sala: async () => undefined, registrarGasto: async () => {} });
  const atendidos: string[] = [];
  manter(endereco, { quantas: 1, receber: (socket) => {
    const escrever = socket.write.bind(socket);
    socket.write = ((dados: string, ...resto: []) => { atendidos.push(String(dados)); return escrever(dados, ...resto); }) as typeof socket.write;
    portao.receber(socket, 'x');
  } });
  await vi.waitFor(() => expect(atendidos.join('')).toContain('404 Not Found'));
});

it('com a sala fora do ar, tenta de novo com espera crescente, e volta sozinha', async () => {
  const sala = await subirSala();
  const { porta } = sala.endereco;
  await sala.parar();
  const tentativas: number[] = [];
  const fechada = net.createServer((s) => { tentativas.push(performance.now()); s.destroy(); });
  const escuta = await escutar(fechada, porta);
  const { recebidos } = manter({ host: '127.0.0.1', porta }, { quantas: 1 });
  await vi.waitFor(() => expect(tentativas).toHaveLength(5), 5000);
  const intervalo = (i: number) => tentativas[i + 1]! - tentativas[i]!;
  expect(intervalo(0)).toBeGreaterThanOrEqual(39);
  expect(intervalo(1)).toBeGreaterThanOrEqual(79);
  expect(intervalo(2)).toBeGreaterThanOrEqual(159);
  expect(intervalo(3)).toBeGreaterThanOrEqual(159);
  expect(intervalo(3)).toBeLessThan(310);
  await escuta.parar();
  await subirSala(porta);
  await vi.waitFor(() => expect(recebidos).toHaveLength(1), 5000);
});

it('a sala que aceita e fecha sem usar não vira uma volta sem pausa', async () => {
  let conexoes = 0;
  const falsa = net.createServer((s) => s.once('data', () => {
    conexoes++;
    s.end('HTTP/1.1 101 Switching Protocols\r\nConnection: Upgrade\r\nUpgrade: portao\r\n\r\n');
  }));
  const { endereco, parar } = await escutar(falsa);
  encerramentos.push(parar);
  manter(endereco, { quantas: 1, esperaInicialMs: 100 });
  await esperar(350);
  expect(conexoes).toBeGreaterThan(1);
  expect(conexoes).toBeLessThan(6);
});

it('a recusa é registrada uma vez, sem o token', async () => {
  const servidor = http.createServer((_req, res) => res.writeHead(401).end());
  servidor.on('upgrade', (_req, socket) => socket.end('HTTP/1.1 401 Unauthorized\r\nContent-Length: 0\r\nConnection: close\r\n\r\n'));
  const { endereco, parar } = await escutar(servidor);
  encerramentos.push(parar);
  const { recebidos } = manter(endereco);
  await esperar(150);
  expect(recebidos).toEqual([]);
  expect(registro).toHaveBeenCalledOnce();
  expect(registro.mock.calls[0]!.join(' ')).toContain('401');
  expect(registro.mock.calls[0]!.join(' ')).not.toContain(TOKEN);
});

it('parar derruba as conexões, também a que está em uso, e não tenta mais', async () => {
  const sala = await subirSala();
  const { recebidos, parar } = manter(sala.endereco);
  await vi.waitFor(() => expect(recebidos).toHaveLength(4));
  sala.sockets[0]!.write('POST /');
  parar();
  await vi.waitFor(() => expect(sala.abertos()).toHaveLength(0));
  await esperar(150);
  expect(sala.sockets).toHaveLength(4);
});

it('por sala: manter de novo no mesmo endereço não muda nada, noutro troca, e depois de parar volta', () => {
  const acoes: string[] = [];
  const conexoes = new ConexoesDasSalas((id, { host }) => {
    acoes.push(`abre ${id} ${host}`);
    return () => acoes.push(`para ${id} ${host}`);
  });
  const em = (host: string) => ({ host, porta: 5190 });
  conexoes.manter('a', em('1'));
  conexoes.manter('a', em('1'));
  conexoes.manter('b', em('2'));
  conexoes.manter('a', em('3'));
  conexoes.parar('b');
  conexoes.parar('b');
  conexoes.manter('b', em('2'));
  expect(acoes).toEqual(['abre a 1', 'abre b 2', 'para a 1', 'abre a 3', 'para b 2', 'abre b 2']);
});

describe('ligação com as salas', () => {
  /** Duas salas de verdade na rede, e o fim delas avisado como `Salas` avisa. */
  async function ligar() {
    const [um, dois] = [await subirSala(), await subirSala()];
    const avisos: ((id: string) => void)[] = [];
    const pausas: ((id: string) => void)[] = [];
    const recebidos: string[] = [];
    const ligacao = ligarPortao({
      salas: { aoEncerrar: (avisar) => void avisos.push(avisar), aoPausar: (avisar) => void pausas.push(avisar) },
      token: (id) => `token-${id}`,
      receber: (socket, id) => { recebidos.push(id); socket.on('error', () => {}).resume(); },
    });
    encerramentos.push(() => ligacao.pararTodas());
    return {
      um, dois, ligacao, recebidos,
      encerrar: (id: string) => { for (const avisar of avisos) avisar(id); },
      pausar: (id: string) => { for (const avisar of pausas) avisar(id); },
    };
  }

  it('a sala encerrada perde as conexões, e a outra não', async () => {
    const { um, dois, ligacao, recebidos, encerrar } = await ligar();
    ligacao.manter('a', um.endereco);
    ligacao.manter('b', dois.endereco);
    await vi.waitFor(() => expect([...recebidos].sort().join('')).toBe('aaaabbbb'));
    expect(um.pedidos[0]!.headers.authorization).toBe('Bearer token-a');
    encerrar('a');
    await vi.waitFor(() => expect(um.abertos()).toHaveLength(0));
    await esperar(1200); // passa da espera antes de uma nova tentativa
    expect(um.sockets).toHaveLength(4);
    expect(dois.abertos()).toHaveLength(4);
  });

  it('a sala pausada perde as conexões sem tentar de novo, e as recebe de volta ao ser retomada', async () => {
    const { um, ligacao, recebidos, pausar } = await ligar();
    ligacao.manter('a', um.endereco);
    await vi.waitFor(() => expect(recebidos).toHaveLength(4));
    pausar('a');
    await vi.waitFor(() => expect(um.abertos()).toHaveLength(0));
    await esperar(1200);
    expect(um.sockets).toHaveLength(4);
    ligacao.manter('a', um.endereco);
    await vi.waitFor(() => expect(recebidos).toHaveLength(8));
  });

  it('quando o endereço passa a outra sala, as conexões da antiga param', async () => {
    const { um, dois, ligacao, recebidos } = await ligar();
    ligacao.manter('a', um.endereco);
    ligacao.manter('b', dois.endereco);
    await vi.waitFor(() => expect(recebidos).toHaveLength(8));
    ligacao.ocupar('c', um.endereco); // ainda subindo
    await vi.waitFor(() => expect(um.abertos()).toHaveLength(0));
    ligacao.ocupar('b', dois.endereco); // já era dela
    ligacao.manter('c', dois.endereco);
    await vi.waitFor(() => expect(recebidos.filter((id) => id === 'c')).toHaveLength(4));
    expect(dois.abertos()).toHaveLength(4);
    expect(dois.pedidos.at(-1)!.headers.authorization).toBe('Bearer token-c');
  });

  it('parar todas', async () => {
    const { um, dois, ligacao, recebidos } = await ligar();
    ligacao.manter('a', um.endereco);
    ligacao.manter('b', dois.endereco);
    await vi.waitFor(() => expect(recebidos).toHaveLength(8));
    ligacao.pararTodas();
    await vi.waitFor(() => expect([...um.abertos(), ...dois.abertos()]).toHaveLength(0));
  });
});

it('de ponta a ponta: o agente chama a porta local, e a plataforma reiniciada no meio não deixa nada preso', async () => {
  const chamadas: http.ServerResponse[] = [];
  const falsa = await escutar(http.createServer((req, res) => {
    req.resume().on('end', () => {
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.write('event: message_start\ndata: {"type":"message_start","message":{"model":"claude-opus-5-6","usage":{"input_tokens":1000}}}\n\n');
      if (chamadas.push(res) > 1) res.end('event: message_stop\ndata: {"type":"message_stop"}\n\n');
    });
  }));
  encerramentos.push(falsa.parar);
  const local = await criarPortaLocal();
  encerramentos.push(() => local.fechar());
  const servico = await escutar(criarServidorDoAgente(new ConversaFalsa(), TOKEN, { aceitarPortao: local.aceitar }));
  encerramentos.push(servico.parar);
  let gasto = 0;
  const subirPlataforma = () => {
    const portao = criarPortao({
      destino: `http://127.0.0.1:${falsa.endereco.porta}`,
      sala: async () => ({ modelo: 'claude-opus-5-6', tetoUsd: 1, gastoUsd: gasto, chave: 'sk-x' }),
      registrarGasto: async (_id, usd) => void (gasto += usd),
    });
    const { parar } = manter(servico.endereco, { receber: (s) => portao.receber(s, 'x') });
    return () => { parar(); portao.fechar(); };
  };
  const chamar = () => fetch(`http://127.0.0.1:${local.porta}/v1/messages?beta=true`, {
    method: 'POST', body: JSON.stringify({ model: 'claude-opus-5-6', stream: true }), headers: { authorization: 'Bearer sala' },
  });

  const derrubar = subirPlataforma();
  const interrompida = await chamar();
  expect(interrompida.status).toBe(200);
  derrubar();
  await expect(interrompida.text()).rejects.toThrow();
  subirPlataforma();
  const seguinte = await chamar();
  expect(await seguinte.text()).toContain('message_stop');
  // As duas entradas, e um pouco de saída da interrompida, contada pelo tempo.
  await vi.waitFor(() => expect(gasto).toBeGreaterThan(0.008));
  expect(gasto).toBeLessThan(0.05);
  expect(chamadas).toHaveLength(2); // a interrompida não foi repetida
});
