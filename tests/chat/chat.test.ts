import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Evento, EventoGuardado } from '../../agente/src/protocolo.ts';
import { Chat } from '../../src/chat/chat.js';
import { ClienteDoAgente } from '../../src/chat/cliente-do-agente.js';
import type { Endereco, Sala } from '../../src/salas/gerente.js';
import { ConversaFalsa, pedido, subirServico, TOKEN } from '../apoio/servico-falso.js';

// O disco: cada gravação espera `disco.livre`.
const disco = vi.hoisted(() => ({ livre: Promise.resolve() }));
vi.mock('node:fs/promises', async (original) => {
  const fs = await original<typeof import('node:fs/promises')>();
  const appendFile: typeof fs.appendFile = async (...argumentos) => {
    await disco.livre;
    return fs.appendFile(...argumentos);
  };
  return { ...fs, appendFile };
});

const sala: Sala = {
  id: '1a2b3c4d', projetoId: 'x', branch: 'main', commit: 'abc', estado: 'pronta', criadaEm: '', temposMs: {},
};
const pensando: Evento = { tipo: 'atividade', atividade: 'pensando' };
const parcial = (texto: string): Evento => ({ tipo: 'parcial', texto });
const fim = (n: number): EventoGuardado => ({
  n, quando: 'q', tipo: 'fim', situacao: 'concluido', custoUsd: 0, custoDaSalaUsd: 0, duracaoMs: 1,
});

let dados: string;
let conversa: ConversaFalsa;
let servico: Awaited<ReturnType<typeof subirServico>>;
let chats: Chat[];
let registro: ReturnType<typeof vi.spyOn>;

beforeEach(async () => {
  dados = mkdtempSync(join(tmpdir(), 'api-chat-'));
  conversa = new ConversaFalsa();
  servico = await subirServico(conversa);
  chats = [];
  disco.livre = Promise.resolve();
  registro = vi.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(async () => {
  for (const chat of chats) chat.encerrar(sala.id);
  await servico.parar().catch(() => {});
  vi.restoreAllMocks();
  rmSync(dados, { recursive: true, force: true });
});

function novoChat(limiteDoHistorico?: number) {
  const enderecos: Endereco[] = [];
  const chat = new Chat({
    pastaDeDados: dados,
    limiteDoHistorico,
    conectar: (_sala, endereco) => {
      enderecos.push(endereco);
      return new ClienteDoAgente(endereco, TOKEN, { esperaInicialMs: 10, esperaMaximaMs: 40 });
    },
  });
  chats.push(chat);
  return { chat, enderecos };
}

function abrirTela(chat: Chat, desde = 0) {
  const eventos: Evento[] = [];
  const conexoes: boolean[] = [];
  const encerrar = vi.fn();
  const sair = chat.assinar(sala, servico.endereco, desde, (e) => eventos.push(e), {
    conexao: (agente) => conexoes.push(agente), encerrar,
  });
  return { eventos, conexoes, encerrar, sair };
}

const gravados = () =>
  readFileSync(join(dados, 'salas', sala.id, 'eventos.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));

describe('Chat', () => {
  it('duas telas recebem o mesmo por uma assinatura só, e cada evento é gravado uma vez', async () => {
    const { chat } = novoChat();
    const [a, b] = [abrirTela(chat), abrirTela(chat)];
    await vi.waitFor(() => expect(a.conexoes).toEqual([false, true]));
    conversa.emitir(pedido(1), pensando, parcial('ol'), fim(2));
    await vi.waitFor(() => expect(b.eventos).toHaveLength(4));
    expect(a.eventos).toEqual([pedido(1), pensando, parcial('ol'), fim(2)]);
    expect(b).toMatchObject({ eventos: a.eventos, conexoes: [false, true] });
    expect(conversa.desdes).toEqual([0]);
    expect(gravados()).toEqual([pedido(1), fim(2)]);
  });

  it('queda do serviço: avisa as telas, retoma do último `n` e não repete', async () => {
    const { chat } = novoChat();
    const tela = abrirTela(chat);
    await vi.waitFor(() => expect(conversa.assinantes.size).toBe(1));
    conversa.emitir(pedido(1));
    await vi.waitFor(() => expect(tela.eventos).toHaveLength(1));
    await servico.parar();
    await vi.waitFor(() => expect(tela.conexoes).toEqual([false, true, false]));
    conversa.eventos.push(fim(2));
    servico = await subirServico(conversa, servico.endereco.porta);
    await vi.waitFor(() => expect(tela.eventos).toEqual([pedido(1), fim(2)]));
    expect(tela.conexoes).toEqual([false, true, false, true]);
    expect(conversa.desdes).toEqual([0, 1]);
    expect(gravados()).toEqual([pedido(1), fim(2)]);
  });

  it('tela que entra no meio recebe o que faltou, depois a atividade e o parcial atuais, depois o novo', async () => {
    const { chat } = novoChat();
    const primeira = abrirTela(chat);
    await vi.waitFor(() => expect(conversa.assinantes.size).toBe(1));
    conversa.emitir(pedido(1), fim(2), pedido(3), pensando, parcial('o'), parcial('olá'));
    await vi.waitFor(() => expect(primeira.eventos).toHaveLength(6));
    const segunda = abrirTela(chat, 1);
    expect(segunda.conexoes).toEqual([true]);
    expect(segunda.eventos).toEqual([fim(2), pedido(3), pensando, parcial('olá')]);
    conversa.emitir(fim(4));
    await vi.waitFor(() => expect(segunda.eventos.at(-1)).toEqual(fim(4)));
    // Terminado o pedido, não há mais nada em andamento.
    expect(abrirTela(chat, 3).eventos).toEqual([fim(4)]);
  });

  it('a resposta tira o parcial, que já está nela', async () => {
    const { chat } = novoChat();
    const primeira = abrirTela(chat);
    await vi.waitFor(() => expect(conversa.assinantes.size).toBe(1));
    const resposta: EventoGuardado = { n: 2, quando: 'q', tipo: 'resposta', texto: 'olá' };
    conversa.emitir(pedido(1), pensando, parcial('olá'), resposta);
    await vi.waitFor(() => expect(primeira.eventos).toHaveLength(4));
    expect(abrirTela(chat).eventos).toEqual([pedido(1), resposta, pensando]);
  });

  it('plataforma reiniciada continua do ponto certo, e a sala é acompanhada mesmo sem tela', async () => {
    const antes = novoChat().chat;
    antes.acompanhar(sala, servico.endereco);
    await vi.waitFor(() => expect(conversa.assinantes.size).toBe(1));
    conversa.emitir(pedido(1));
    await vi.waitFor(() => expect(gravados()).toHaveLength(1));
    antes.encerrar(sala.id);
    await vi.waitFor(() => expect(conversa.assinantes.size).toBe(0));
    conversa.eventos.push(fim(2));

    const { chat } = novoChat();
    chat.acompanhar(sala, servico.endereco);
    await vi.waitFor(() => expect(gravados()).toEqual([pedido(1), fim(2)]));
    expect(conversa.desdes).toEqual([0, 1]);
    expect(abrirTela(chat).eventos).toEqual([pedido(1), fim(2)]);
  });

  it('serviço que perdeu os dados e recomeçou a contagem: registra uma vez e segue', async () => {
    const { chat } = novoChat();
    const tela = abrirTela(chat);
    await vi.waitFor(() => expect(conversa.assinantes.size).toBe(1));
    conversa.emitir(pedido(5));
    await vi.waitFor(() => expect(tela.eventos).toHaveLength(1));
    conversa.emitir(pedido(1), pedido(2), pensando);
    await vi.waitFor(() => expect(tela.eventos.at(-1)).toEqual(pensando));
    expect(tela.eventos).toEqual([pedido(5), pensando]);
    expect(gravados()).toEqual([pedido(5)]);
    expect(registro).toHaveBeenCalledOnce();
    expect(conversa.desdes).toEqual([0]);
  });

  it('entrega às telas mesmo sem conseguir gravar', async () => {
    rmSync(dados, { recursive: true });
    const { chat } = novoChat();
    const tela = abrirTela(chat);
    rmSync(join(dados, 'salas'), { recursive: true, force: true });
    await vi.waitFor(() => expect(conversa.assinantes.size).toBe(1));
    conversa.emitir(pedido(1));
    await vi.waitFor(() => expect(tela.eventos).toEqual([pedido(1)]));
    expect(registro).toHaveBeenCalled();
  });

  it('tela que lança não impede as outras, e a que saiu não recebe mais', async () => {
    const { chat } = novoChat();
    chat.assinar(sala, servico.endereco, 0, () => { throw new Error('tela quebrada'); });
    const [a, b] = [abrirTela(chat), abrirTela(chat)];
    a.sair();
    await vi.waitFor(() => expect(conversa.assinantes.size).toBe(1));
    conversa.emitir(pedido(1));
    await vi.waitFor(() => expect(b.eventos).toEqual([pedido(1)]));
    expect(a.eventos).toEqual([]);
  });

  it('pedir e interromper chegam ao serviço', async () => {
    const { chat } = novoChat();
    expect(await chat.pedir(sala, servico.endereco, 'mude')).toBe('aceito');
    await chat.interromper(sala, servico.endereco);
    expect(conversa).toMatchObject({ pedidos: ['mude'], interrupcoes: 1 });
    await servico.parar();
    expect(await chat.pedir(sala, servico.endereco, 'mude')).toBe('indisponivel');
  });

  it('endereço novo da mesma sala troca a conexão e mantém as telas', async () => {
    const { chat, enderecos } = novoChat();
    const tela = abrirTela(chat);
    await vi.waitFor(() => expect(tela.conexoes).toEqual([false, true]));
    const nova = new ConversaFalsa();
    const outro = await subirServico(nova);
    chat.acompanhar(sala, outro.endereco);
    await vi.waitFor(() => expect(nova.assinantes.size).toBe(1));
    await vi.waitFor(() => expect(conversa.assinantes.size).toBe(0));
    nova.emitir(pedido(1));
    await vi.waitFor(() => expect(tela.eventos).toEqual([pedido(1)]));
    expect(enderecos).toEqual([servico.endereco, outro.endereco]);
    await outro.parar();
  });

  it('encerrar fecha as telas e a assinatura, e a sala encerrada não volta', async () => {
    const { chat } = novoChat();
    const tela = abrirTela(chat);
    await vi.waitFor(() => expect(conversa.assinantes.size).toBe(1));
    chat.encerrar(sala.id);
    expect(tela.encerrar).toHaveBeenCalledOnce();
    await vi.waitFor(() => expect(conversa.assinantes.size).toBe(0));
    chat.acompanhar(sala, servico.endereco);
    expect(abrirTela(chat).encerrar).toHaveBeenCalledOnce();
    expect(await chat.pedir(sala, servico.endereco, 'x')).toBe('indisponivel');
    expect(conversa.desdes).toEqual([0]);
  });

  it('grava antes de entregar, na ordem, sem buraco nem repetição para a tela que entra no meio', async () => {
    const { chat } = novoChat();
    const primeira = abrirTela(chat);
    await vi.waitFor(() => expect(conversa.assinantes.size).toBe(1));
    conversa.emitir(pedido(1));
    await vi.waitFor(() => expect(primeira.eventos).toHaveLength(1));
    const trava = Promise.withResolvers<void>();
    disco.livre = trava.promise;
    conversa.emitir(pensando, fim(2), pedido(3), parcial('o'));
    await vi.waitFor(() => expect(primeira.eventos).toEqual([pedido(1), pensando]));
    await new Promise((resolver) => setTimeout(resolver, 200));
    const segunda = abrirTela(chat);
    expect(segunda.eventos).toEqual([pedido(1), pensando]);
    trava.resolve();
    await vi.waitFor(() => expect(segunda.eventos).toEqual([pedido(1), pensando, fim(2), pedido(3), parcial('o')]));
    expect(primeira.eventos).toEqual(segunda.eventos);
    expect(gravados()).toEqual([pedido(1), fim(2), pedido(3)]);
  });

  it('gravação que passa de 2 s: entrega assim mesmo, sem somar as esperas, e termina de gravar depois', async () => {
    const { chat } = novoChat();
    const tela = abrirTela(chat);
    await vi.waitFor(() => expect(conversa.assinantes.size).toBe(1));
    const trava = Promise.withResolvers<void>();
    disco.livre = trava.promise;
    const inicio = performance.now();
    conversa.emitir(pedido(1), fim(2), pedido(3), pensando);
    await vi.waitFor(() => expect(tela.eventos).toEqual([pedido(1), fim(2), pedido(3), pensando]), 4000);
    const espera = performance.now() - inicio;
    expect(espera).toBeGreaterThan(1900);
    expect(espera).toBeLessThan(3500);
    expect(abrirTela(chat).eventos).toEqual(tela.eventos);
    trava.resolve();
    await vi.waitFor(() => expect(gravados()).toEqual([pedido(1), fim(2), pedido(3)]));
    expect(tela.eventos).toHaveLength(4);
  }, 10_000);

  it('acima do teto do histórico, entrega sem guardar', async () => {
    const { chat } = novoChat(200);
    const tela = abrirTela(chat);
    await vi.waitFor(() => expect(conversa.assinantes.size).toBe(1));
    const grande = pedido(2, 'x'.repeat(300));
    conversa.emitir(pedido(1), grande, fim(3));
    await vi.waitFor(() => expect(tela.eventos).toEqual([pedido(1), grande, fim(3)]));
    expect(gravados()).toEqual([pedido(1)]);
    expect(abrirTela(chat).eventos).toEqual([pedido(1)]);
    expect(registro).toHaveBeenCalledOnce();
  });
});
