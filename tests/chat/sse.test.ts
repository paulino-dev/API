import { once } from 'node:events';
import http, { type ServerResponse } from 'node:http';
import net from 'node:net';
import { expect, it, vi } from 'vitest';
import type { AvisosDaTela } from '../../src/chat/chat.js';
import { transmitir } from '../../src/chat/sse.js';
import { escutar } from '../apoio/servico-falso.js';

it('sala encerrada com uma tela que não lê: a resposta é destruída em 5 s', async () => {
  let resposta!: ServerResponse;
  let avisos!: AvisosDaTela;
  const cancelar = vi.fn();
  const { endereco, parar } = await escutar(http.createServer((_req, res) => {
    resposta = res;
    transmitir(res, (receber, daTela) => {
      avisos = daTela;
      for (let i = 0; i < 40; i++) receber({ tipo: 'parcial', texto: 'x'.repeat(1024 * 1024) });
      return cancelar;
    });
  }));
  const socket = net.connect(endereco.porta, endereco.host);
  socket.on('error', () => {});
  socket.write('GET / HTTP/1.1\r\nHost: x\r\n\r\n');
  await once(socket, 'readable'); // e não lê
  const inicio = performance.now();
  avisos.encerrar!();
  expect(resposta.destroyed).toBe(false);
  await vi.waitFor(() => expect(resposta.destroyed).toBe(true), 8000);
  expect(performance.now() - inicio).toBeGreaterThan(4900);
  await vi.waitFor(() => expect(cancelar).toHaveBeenCalledOnce());
  socket.destroy();
  await parar();
}, 15_000);
