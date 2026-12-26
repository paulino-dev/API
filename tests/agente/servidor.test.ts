import { once } from 'node:events';
import http, { type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import net, { type AddressInfo } from 'node:net';
import { setTimeout as esperar } from 'node:timers/promises';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Evento, EventoGuardado } from '../../agente/src/protocolo.ts';
import {
  criarServidorDoAgente, PORTA_DO_AGENTE, type ConversaDoServico, type OpcoesDoServidor,
} from '../../agente/src/servidor.ts';

const TOKEN = 'token-da-sala';
const AUTORIZACAO = { authorization: `Bearer ${TOKEN}` };

class ConversaFalsa implements ConversaDoServico {
  pedidos: string[] = [];
  saldos: number[] = [];
  interrupcoes = 0;
  resposta: 'aceito' | 'ocupado' | 'teto' = 'aceito';
  guardados: EventoGuardado[] = [];
  desdes: number[] = [];
  assinantes = new Set<(evento: Evento) => void>();

  extras: unknown[] = [];

  pedir(texto: string, saldoUsd: number, extras?: unknown) {
    this.extras.push(extras);
    this.pedidos.push(texto);
    this.saldos.push(saldoUsd);
    return this.resposta;
  }
  interromper() { this.interrupcoes++; }
  assinar(desde: number, receber: (evento: Evento) => void) {
    this.desdes.push(desde);
    for (const evento of this.guardados) if (evento.n > desde) receber(evento);
    this.assinantes.add(receber);
    return () => void this.assinantes.delete(receber);
  }
  emitir(evento: Evento) {
    for (const receber of this.assinantes) receber(evento);
  }
}

const resposta = (n: number, texto = `resposta ${n}`): EventoGuardado =>
  ({ n, quando: '2026-12-24T12:00:00.000Z', tipo: 'resposta', texto });

const abertos: Server[] = [];

afterEach(async () => {
  vi.restoreAllMocks();
  for (const servidor of abertos.splice(0)) {
    servidor.closeAllConnections();
    servidor.close();
    await once(servidor, 'close');
  }
});

async function subir(opcoes?: OpcoesDoServidor) {
  const conversa = new ConversaFalsa();
  const servidor = criarServidorDoAgente(conversa, TOKEN, opcoes);
  abertos.push(servidor);
  servidor.listen(0, '127.0.0.1');
  await once(servidor, 'listening');
  const { port } = servidor.address() as AddressInfo;
  const url = `http://127.0.0.1:${port}`;
  const pedir = (caminho: string, opcoes: RequestInit = {}) =>
    fetch(url + caminho, { ...opcoes, headers: { ...AUTORIZACAO, ...opcoes.headers } });
  const enviar = (corpo: string) => pedir('/pedidos', { method: 'POST', body: corpo });
  return { conversa, servidor, porta: port, url, pedir, enviar };
}

/** Abre /eventos e acumula o que chega. */
async function abrirEventos(porta: number, consulta = '') {
  const pedido = http.get({ host: '127.0.0.1', port: porta, path: `/eventos${consulta}`, headers: AUTORIZACAO });
  pedido.on('error', () => {});
  const [res] = (await once(pedido, 'response')) as [IncomingMessage];
  const recebido = { texto: '' };
  res.setEncoding('utf8').on('data', (parte: string) => (recebido.texto += parte)).on('error', () => {});
  const linhas = () => recebido.texto.split('\n').slice(0, -1);
  const eventos = () => linhas().filter(Boolean).map((linha) => JSON.parse(linha) as Evento);
  return { res, pedido, recebido, linhas, eventos };
}

describe('serviço do agente', () => {
  it('usa a porta 5190', () => {
    expect(PORTA_DO_AGENTE).toBe(5190);
  });

  it('não escuta sozinho', () => {
    expect(criarServidorDoAgente(new ConversaFalsa(), TOKEN).listening).toBe(false);
  });

  it.each([
    ['GET', '/saude'], ['GET', '/eventos'], ['POST', '/pedidos'], ['POST', '/interromper'], ['GET', '/anotacoes'], ['GET', '/pontos'],
    ['GET', '/imagens?mudanca=1&tela=0&momento=antes'], ['GET', '/nada'],
  ])('exige o token em %s %s', async (method, caminho) => {
    const { url, conversa } = await subir();
    const corpo = method === 'POST' ? JSON.stringify({ texto: 'oi' }) : undefined;
    for (const authorization of [undefined, 'Bearer errado', TOKEN, `Bearer ${TOKEN}x`, `Basic ${TOKEN}`]) {
      const res = await fetch(url + caminho, {
        method, body: corpo, headers: authorization === undefined ? {} : { authorization },
      });
      expect(res.status).toBe(401);
      expect(await res.json()).toEqual({ erro: expect.any(String) });
    }
    expect(conversa.pedidos).toEqual([]);
    expect(conversa.interrupcoes).toBe(0);
    expect(conversa.desdes).toEqual([]);
  });

  it('entrega as anotações posteriores a `desde`, só com o token', async () => {
    const desdes: number[] = [];
    const anotacoes = [{ n: 3, sobre: 'produto' as const, assunto: 'Pedidos', texto: 'Só o dono cancela.' }];
    const { pedir, url } = await subir({ anotacoes: (desde) => (desdes.push(desde), anotacoes) });
    expect((await fetch(`${url}/anotacoes?desde=0`)).status).toBe(401);
    expect(desdes).toEqual([]);
    const res = await pedir('/anotacoes?desde=2');
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual(anotacoes);
    await pedir('/anotacoes');
    expect(desdes).toEqual([2, 0]);
    for (const desde of ['-1', 'x', '1.5', '99999999999999999999']) expect((await pedir(`/anotacoes?desde=${desde}`)).status).toBe(400);
    expect((await pedir('/anotacoes', { method: 'POST' })).status).toBe(405);
  });

  it('entrega as operações dos pontos posteriores a `desde`; no preparo, que não as tem, a rota não existe', async () => {
    expect((await (await subir()).pedir('/pontos')).status).toBe(404);
    const desdes: number[] = [];
    const operacoes = [{ n: 3, tipo: 'remover' as const, numero: 1 }];
    const { pedir, url } = await subir({ pontos: (desde) => (desdes.push(desde), operacoes) });
    expect((await fetch(`${url}/pontos?desde=0`)).status).toBe(401);
    expect(desdes).toEqual([]);
    const res = await pedir('/pontos?desde=2');
    expect([res.status, await res.json()]).toEqual([200, operacoes]);
    await pedir('/pontos');
    expect(desdes).toEqual([2, 0]);
    for (const desde of ['-1', 'x', '1.5', '']) expect((await pedir(`/pontos?desde=${desde}`)).status).toBe(400);
    expect((await pedir('/pontos', { method: 'POST' })).status).toBe(405);
  });

  it('entrega a imagem pedida, ou 404', async () => {
    expect((await (await subir()).pedir('/imagens?mudanca=1&tela=0&momento=antes')).status).toBe(404);
    const pedidas: unknown[] = [];
    const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 255]);
    const { pedir, url } = await subir({ imagem: (...qual) => (pedidas.push(qual), qual[0] === 12 ? png : undefined) });
    const certa = '/imagens?mudanca=12&tela=2&momento=depois';
    expect((await fetch(url + certa)).status).toBe(401);
    expect(pedidas).toEqual([]);
    const res = await pedir(certa);
    expect([res.status, res.headers.get('content-type')]).toEqual([200, 'image/png']);
    expect(Buffer.from(await res.arrayBuffer())).toEqual(png);
    expect((await pedir('/imagens?mudanca=1&tela=0&momento=antes')).status).toBe(404);
    expect(pedidas).toEqual([[12, 2, 'depois'], [1, 0, 'antes']]);
    for (const consulta of ['', 'mudanca=0&tela=0&momento=antes', 'mudanca=../1&tela=0&momento=antes', 'mudanca=1&momento=antes',
      'mudanca=1&tela=3&momento=antes', 'mudanca=1&tela=-1&momento=antes', 'mudanca=1&tela=0', 'mudanca=1&tela=0&momento=durante']) {
      expect((await pedir(`/imagens?${consulta}`)).status).toBe(400);
    }
    expect(pedidas).toHaveLength(2);
    expect((await pedir(certa, { method: 'POST' })).status).toBe(405);
  });

  it('entrega o desfecho só no preparo, e só com o token; antes de haver um, é nulo', async () => {
    expect((await (await subir()).pedir('/desfecho')).status).toBe(404);
    let desfecho: { tipo: 'pergunta'; pergunta: string } | null = null;
    const { pedir, url } = await subir({ desfecho: () => desfecho });
    expect((await fetch(`${url}/desfecho`)).status).toBe(401);
    expect(await (await pedir('/desfecho')).json()).toBeNull();
    desfecho = { tipo: 'pergunta', pergunta: 'Qual?' };
    expect(await (await pedir('/desfecho')).json()).toEqual(desfecho);
    expect((await pedir('/desfecho', { method: 'POST' })).status).toBe(405);
  });

  it('o limite do texto de um pedido pode ser outro', async () => {
    const { enviar } = await subir({ limiteDoTexto: 16_000 });
    expect((await enviar(JSON.stringify({ texto: 'é'.repeat(16_000), saldoUsd: 1 }))).status).toBe(202);
    const res = await enviar(JSON.stringify({ texto: 'a'.repeat(16_001), saldoUsd: 1 }));
    expect([res.status, await res.json()]).toEqual([400, { erro: 'Envie um texto de 1 a 16.000 caracteres.' }]);
  });

  it('responde à saúde', async () => {
    const { pedir } = await subir();
    expect((await pedir('/saude')).status).toBe(200);
  });

  it('responde 404 a rota desconhecida', async () => {
    const { pedir } = await subir();
    const res = await pedir('/nada');
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ erro: 'Rota desconhecida.' });
  });

  it.each([
    ['POST', '/saude', 'GET'], ['POST', '/eventos', 'GET'], ['GET', '/pedidos', 'POST'], ['DELETE', '/interromper', 'POST'],
  ])('responde 405 a %s %s', async (method, caminho, permitido) => {
    const { pedir } = await subir();
    const res = await pedir(caminho, { method });
    expect(res.status).toBe(405);
    expect(res.headers.get('allow')).toBe(permitido);
    expect(await res.json()).toEqual({ erro: 'Método não permitido.' });
  });

  describe('POST /pedidos', () => {
    it.each([
      ['aceito', 202], ['ocupado', 409], ['teto', 402],
    ] as const)('quando a conversa diz %s, responde %i', async (dito, status) => {
      const { enviar, conversa } = await subir();
      conversa.resposta = dito;
      const res = await enviar(JSON.stringify({ texto: 'mude o título', saldoUsd: 1.5 }));
      expect(res.status).toBe(status);
      if (status !== 202) expect(await res.json()).toEqual({ erro: expect.any(String) });
      expect(conversa).toMatchObject({ pedidos: ['mude o título'], saldos: [1.5] });
    });

    it.each([
      ['corpo que não é JSON', 'oi'],
      ['corpo nulo', 'null'],
      ['sem texto', '{"saldoUsd": 1}'],
      ['texto que não é cadeia', '{"texto": 1, "saldoUsd": 1}'],
      ['texto vazio', '{"texto": "", "saldoUsd": 1}'],
      ['texto só com espaços', '{"texto": "  \\n ", "saldoUsd": 1}'],
      ['texto com mais de 8.000 caracteres', JSON.stringify({ texto: 'a'.repeat(8001), saldoUsd: 1 })],
      ['sem saldo', '{"texto": "oi"}'],
      ['saldo que não é número', '{"texto": "oi", "saldoUsd": "1"}'],
      ['saldo infinito', '{"texto": "oi", "saldoUsd": 1e999}'],
    ])('recusa com 400: %s', async (_caso, corpo) => {
      const { enviar, conversa } = await subir();
      const res = await enviar(corpo);
      expect(res.status).toBe(400);
      expect(await res.json()).toEqual({ erro: expect.any(String) });
      expect(conversa.pedidos).toEqual([]);
    });

    it('leva a lista de pontos e quem escreveu, se vierem', async () => {
      const { enviar, conversa } = await subir();
      const pontos = {
        lista: [{ numero: 1, situacao: 'enviado', titulo: 't', descricao: 'd', frase: 'f', mudancas: [1] }], proximo: 2,
      };
      expect((await enviar(JSON.stringify({ texto: 'oi', saldoUsd: 1, pontos, autor: 'Bia' }))).status).toBe(202);
      expect((await enviar(JSON.stringify({ texto: 'oi', saldoUsd: 1 }))).status).toBe(202);
      expect(conversa.extras).toEqual([{ pontos, autor: 'Bia' }, {}]);
    });

    it.each([['pontos', { lista: 'x', proximo: 1 }], ['pontos', null], ['autor', ''], ['autor', 7], ['autor', 'a'.repeat(201)]])(
      'recusa com 400 %s sem forma: %j', async (campo, valor) => {
        const { enviar, conversa } = await subir();
        expect((await enviar(JSON.stringify({ texto: 'oi', saldoUsd: 1, [campo]: valor }))).status).toBe(400);
        expect(conversa.pedidos).toEqual([]);
      });

    it('aceita texto de 8.000 caracteres', async () => {
      const { enviar, conversa } = await subir();
      expect((await enviar(JSON.stringify({ texto: 'ç'.repeat(8000), saldoUsd: 1 }))).status).toBe(202);
      expect(conversa.pedidos).toEqual(['ç'.repeat(8000)]);
    });

    it('recusa com 413 corpo acima de 512 KB, e aceita um até isso', async () => {
      const { enviar, conversa } = await subir();
      const comSobra = (bytes: number) => {
        const vazio = JSON.stringify({ texto: 'oi', saldoUsd: 1, sobra: '' });
        return vazio.replace('""', `"${'a'.repeat(bytes - vazio.length)}"`);
      };
      expect((await enviar(comSobra(512 * 1024))).status).toBe(202);
      conversa.pedidos = [];
      const res = await enviar(comSobra(512 * 1024 + 1));
      expect(res.status).toBe(413);
      expect(await res.json()).toEqual({ erro: expect.any(String) });
      expect(conversa.pedidos).toEqual([]);
    });

    it('continua de pé se o cliente desiste no meio do corpo, sem registrar falha', async () => {
      const registro = vi.spyOn(console, 'error').mockImplementation(() => {});
      const { porta, pedir, conversa, servidor } = await subir();
      const socket = net.connect(porta, '127.0.0.1');
      await once(socket, 'connect');
      const chegou = once(servidor, 'request');
      socket.write(`POST /pedidos HTTP/1.1\r\nHost: a\r\nAuthorization: Bearer ${TOKEN}\r\nContent-Length: 100\r\n\r\n{"te`);
      await chegou;
      socket.destroy();
      await esperar(20);
      expect((await pedir('/saude')).status).toBe(200);
      expect(conversa.pedidos).toEqual([]);
      expect(registro).not.toHaveBeenCalled();
    });

    it('responde 500 sem detalhes quando a conversa falha', async () => {
      const registro = vi.spyOn(console, 'error').mockImplementation(() => {});
      const { enviar, conversa } = await subir();
      conversa.pedir = () => { throw new Error('detalhe interno'); };
      const res = await enviar('{"texto": "oi", "saldoUsd": 1}');
      expect(res.status).toBe(500);
      expect(await res.json()).toEqual({ erro: 'Falha no serviço do agente.' });
      expect(registro).toHaveBeenCalled();
    });
  });

  it('POST /interromper interrompe e responde 204', async () => {
    const { pedir, conversa } = await subir();
    expect((await pedir('/interromper', { method: 'POST' })).status).toBe(204);
    expect(conversa.interrupcoes).toBe(1);
  });

  describe('GET /eventos', () => {
    it('manda os guardados depois de `desde` e os novos, um por linha', async () => {
      const { porta, conversa } = await subir();
      conversa.guardados = [resposta(1), resposta(2), resposta(3, 'duas\nlinhas')];
      const tela = await abrirEventos(porta, '?desde=1');
      expect(tela.res.statusCode).toBe(200);
      expect(tela.res.headers['content-type']).toBe('application/x-ndjson');
      conversa.emitir({ tipo: 'parcial', texto: 'escrevendo' });
      await vi.waitFor(() => expect(tela.eventos()).toEqual([
        resposta(2), resposta(3, 'duas\nlinhas'), { tipo: 'parcial', texto: 'escrevendo' },
      ]));
      expect(conversa.desdes).toEqual([1]);
    });

    it('sem `desde`, vale 0, e responde mesmo sem nenhum evento', async () => {
      const { porta, conversa } = await subir();
      await abrirEventos(porta);
      expect(conversa.desdes).toEqual([0]);
    });

    it.each(['-1', '1.5', 'abc', '', '1e3', '99999999999999999999'])('recusa com 400 desde=%s', async (desde) => {
      const { pedir, conversa } = await subir();
      const res = await pedir(`/eventos?desde=${desde}`);
      expect(res.status).toBe(400);
      expect(await res.json()).toEqual({ erro: expect.any(String) });
      expect(conversa.desdes).toEqual([]);
    });

    it('manda uma linha vazia de tempos em tempos', async () => {
      const { porta } = await subir({ intervaloDaLinhaVaziaMs: 10 });
      const tela = await abrirEventos(porta);
      await vi.waitFor(() => expect(tela.linhas().slice(0, 3)).toEqual(['', '', '']));
    });

    it('o intervalo padrão é de 15 s, num temporizador que não segura o processo e para com a conexão', async () => {
      const criar = vi.spyOn(globalThis, 'setInterval');
      const limpar = vi.spyOn(globalThis, 'clearInterval');
      const { porta } = await subir();
      const tela = await abrirEventos(porta);
      const indice = criar.mock.calls.findIndex(([, ms]) => ms === 15_000);
      expect(indice).toBeGreaterThanOrEqual(0);
      const temporizador = criar.mock.results[indice]!.value as NodeJS.Timeout;
      expect(temporizador.hasRef()).toBe(false);
      tela.pedido.destroy();
      await vi.waitFor(() => expect(limpar).toHaveBeenCalledWith(temporizador));
    });

    it('cancela a assinatura quando o cliente sai', async () => {
      const { porta, conversa } = await subir();
      const tela = await abrirEventos(porta);
      expect(conversa.assinantes.size).toBe(1);
      tela.pedido.destroy();
      await vi.waitFor(() => expect(conversa.assinantes.size).toBe(0));
    });

    it('encerra a conexão de quem não lê, sem acumular sem limite', async () => {
      const { porta, conversa } = await subir();
      const socket = net.connect(porta, '127.0.0.1').on('error', () => {});
      socket.pause();
      socket.write(`GET /eventos HTTP/1.1\r\nHost: a\r\nAuthorization: Bearer ${TOKEN}\r\n\r\n`);
      await vi.waitFor(() => expect(conversa.assinantes.size).toBe(1));
      const texto = 'a'.repeat(100 * 1024);
      let enviados = 0;
      // O sistema absorve alguns MB antes de sobrar algo no processo; 40 MB é folga de sobra.
      while (conversa.assinantes.size > 0 && enviados < 400) {
        conversa.emitir({ tipo: 'parcial', texto });
        enviados++;
        await esperar(1);
      }
      socket.destroy();
      expect(conversa.assinantes.size).toBe(0);
      expect(enviados).toBeLessThan(400);
    });

    it('entrega inteiro um histórico maior que 1 MB, e os eventos que vêm depois', async () => {
      const { porta, conversa } = await subir();
      conversa.guardados = Array.from({ length: 40 }, (_, i) => resposta(i + 1, 'a'.repeat(100 * 1024)));
      const assinar = conversa.assinar.bind(conversa);
      conversa.assinar = (desde, receber) => {
        const cancelar = assinar(desde, receber);
        queueMicrotask(() => receber(resposta(41))); // chega com a reposição ainda por enviar
        return cancelar;
      };
      const tela = await abrirEventos(porta);
      await vi.waitFor(() => expect(tela.eventos().map((e) => 'n' in e && e.n).at(-1)).toBe(41), { timeout: 5000 });
      expect(tela.eventos()).toHaveLength(41);
      expect(conversa.assinantes.size).toBe(1);
    });

    it('depois de um histórico grande lido inteiro, parar de ler derruba a conexão perto de 1 MB', async () => {
      const { porta, conversa, servidor } = await subir();
      conversa.guardados = Array.from({ length: 80 }, (_, i) => resposta(i + 1, 'a'.repeat(100 * 1024)));
      let res!: ServerResponse;
      servidor.prependListener('request', (_req, resposta: ServerResponse) => (res = resposta));
      const tela = await abrirEventos(porta);
      await vi.waitFor(() => expect(tela.eventos()).toHaveLength(80), { timeout: 5000 });
      await vi.waitFor(() => expect(res.writableLength).toBe(0));

      tela.res.pause();
      let maior = 0;
      for (let i = 0; i < 400 && conversa.assinantes.size > 0; i++) {
        conversa.emitir({ tipo: 'parcial', texto: 'a'.repeat(100 * 1024) });
        maior = Math.max(maior, res.writableLength);
        await esperar(1);
      }
      expect(conversa.assinantes.size).toBe(0);
      // A folga dos 8 MB do histórico não pode ter ficado.
      expect(maior).toBeGreaterThan(1024 * 1024);
      expect(maior).toBeLessThan(1.5 * 1024 * 1024);
    });
  });
});

it.each(['/prova/publicar', '/prova/desfazer', '/prova/entrar', '/prova/ler'])('numa sala, %s não existe', async (caminho) => {
  const { pedir } = await subir();
  expect((await pedir(caminho, { method: 'POST', body: '{}' })).status).toBe(404);
});
