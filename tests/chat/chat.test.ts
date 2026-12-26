import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Evento, EventoGuardado } from '../../agente/src/protocolo.ts';
import { Chat, type DependenciasDoChat } from '../../src/chat/chat.js';
import { ClienteDoAgente } from '../../src/chat/cliente-do-agente.js';
import type { Endereco, Sala } from '../../src/salas/gerente.js';
import { ContasFalsas, ConversaFalsa, pedido, subirServico, TOKEN } from '../apoio/servico-falso.js';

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
let contas: ContasFalsas;
let registro: ReturnType<typeof vi.spyOn>;

beforeEach(async () => {
  dados = mkdtempSync(join(tmpdir(), 'api-chat-'));
  conversa = new ConversaFalsa();
  servico = await subirServico(conversa);
  chats = [];
  contas = new ContasFalsas();
  disco.livre = Promise.resolve();
  registro = vi.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(async () => {
  for (const chat of chats) chat.encerrar(sala.id);
  await servico.parar().catch(() => {});
  vi.restoreAllMocks();
  rmSync(dados, { recursive: true, force: true });
});

function novoChat(limiteDoHistorico?: number, esperaDaReposicaoMs = 0, aoMudarCodigo?: (salaId: string) => void, aoPoderMudar?: (salaId: string) => void, aoPoderAnotar?: (salaId: string) => void, outras: Partial<DependenciasDoChat> = {}) {
  const enderecos: Endereco[] = [];
  const usos: string[] = [];
  const chat = new Chat({
    pastaDeDados: dados, contas,
    limiteDoHistorico, esperaDaReposicaoMs, aoMudarCodigo, aoPoderMudar, aoPoderAnotar, usou: (id) => usos.push(id), ...outras,
    conectar: (_sala, endereco) => {
      enderecos.push(endereco);
      return new ClienteDoAgente(endereco, TOKEN, { esperaInicialMs: 10, esperaMaximaMs: 40 });
    },
  });
  chats.push(chat);
  return { chat, enderecos, usos };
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

  it('o aviso de que há pontos novos na VM não chega às telas nem ao histórico', async () => {
    const tela = abrirTela(novoChat().chat);
    await vi.waitFor(() => expect(conversa.assinantes.size).toBe(1));
    conversa.emitir(pedido(1), { tipo: 'pontos' }, fim(2));
    await vi.waitFor(() => expect(tela.eventos).toHaveLength(2));
    expect(tela.eventos).toEqual([pedido(1), fim(2)]);
    expect(gravados()).toEqual([pedido(1), fim(2)]);
  });

  it('avisa da hora de buscar os pontos ao se ligar, a cada aviso da VM e a cada `fim` novo', async () => {
    const buscar = vi.fn((_id: string) => { throw new Error('quebrou'); });
    const tela = abrirTela(novoChat(undefined, 0, undefined, undefined, undefined, { aoPoderHaverPontos: buscar }).chat);
    await vi.waitFor(() => expect(buscar.mock.calls).toEqual([[sala.id]]));
    conversa.emitir(pedido(1), { tipo: 'pontos' });
    await vi.waitFor(() => expect(buscar).toHaveBeenCalledTimes(2));
    conversa.emitir(fim(2), fim(2));
    await vi.waitFor(() => expect(tela.eventos).toHaveLength(2));
    expect(buscar).toHaveBeenCalledTimes(3);
  });

  it('`avisarPontos` diz às telas que a lista mudou, sem gravar nada; a tela que entra depois não o recebe', async () => {
    const { chat } = novoChat();
    chat.avisarPontos(sala.id); // sem conversa, nada acontece
    const tela = abrirTela(chat);
    chat.avisarPontos(sala.id);
    expect(tela.eventos).toEqual([{ tipo: 'pontos' }]);
    expect(abrirTela(chat).eventos).toEqual([]);
  });

  it('o pedido leva a lista, montada depois de trazer o que faltava da VM, e quem escreveu', async () => {
    const lista = { lista: [], proximo: 3 };
    const passos: string[] = [];
    const pontos = {
      buscarAgora: vi.fn(async (id: string, prazoMs: number) => (passos.push(`buscou ${id} ${prazoMs}`), true)),
      paraAgente: async (id: string) => (passos.push(`leu ${id}`), lista),
    };
    const { chat } = novoChat(undefined, 0, undefined, undefined, undefined, { pontos });
    expect(await chat.pedir(sala, servico.endereco, 'oi', 'Bia')).toBe('aceito');
    expect(passos).toEqual([`buscou ${sala.id} 5000`, `leu ${sala.id}`]);
    expect(conversa.extras).toEqual([{ pontos: lista, autor: 'Bia' }]);
    // Sem saber o que falta, a lista faria o agente esquecer o que registrou: ele fica com a que tem.
    pontos.buscarAgora.mockRejectedValueOnce(new Error('caiu')).mockResolvedValueOnce(false);
    expect(await chat.pedir(sala, servico.endereco, 'e mais', 'Bia')).toBe('aceito');
    expect(await chat.pedir(sala, servico.endereco, 'e mais')).toBe('aceito');
    expect(conversa.extras.slice(1)).toEqual([{ autor: 'Bia' }, {}]);
  });

  it('a sala pausada ou encerrada enquanto os pontos vinham não recebe o pedido', async () => {
    const porta = Promise.withResolvers<boolean>();
    const buscarAgora = vi.fn(() => porta.promise);
    const { chat } = novoChat(undefined, 0, undefined, undefined, undefined, { pontos: { buscarAgora, paraAgente: async () => ({ lista: [], proximo: 1 }) } });
    const resposta = chat.pedir(sala, servico.endereco, 'oi');
    await vi.waitFor(() => expect(buscarAgora).toHaveBeenCalled());
    chat.pausar(sala.id);
    porta.resolve(true);
    expect(await resposta).toBe('indisponivel');
    expect(conversa.pedidos).toEqual([]);
  });

  it('avisa que o código mudou a cada publicação e a cada "desfazer", só uma vez, e uma falha de quem é avisado não perde o evento', async () => {
    const [publicada, desfeita] = (['publicada', 'desfeita'] as const).map((tipo, i): EventoGuardado => ({ n: i + 2, quando: 'q', tipo }));
    const mudou = vi.fn((_id: string) => { throw new Error('quebrou'); });
    const { chat } = novoChat(undefined, 0, mudou);
    const tela = abrirTela(chat);
    await vi.waitFor(() => expect(conversa.assinantes.size).toBe(1));
    conversa.emitir(pedido(1), publicada!, desfeita!, desfeita!, fim(4));
    await vi.waitFor(() => expect(tela.eventos).toHaveLength(4));
    expect(mudou.mock.calls).toEqual([[sala.id], [sala.id]]);

    // Outra subida da plataforma: o que já estava guardado não conta de novo.
    chat.encerrar(sala.id);
    const depois = vi.fn();
    abrirTela(novoChat(undefined, 0, depois).chat);
    await vi.waitFor(() => expect(conversa.desdes).toHaveLength(2));
    conversa.emitir(publicada!, { n: 5, quando: 'q', tipo: 'publicada' });
    await vi.waitFor(() => expect(depois).toHaveBeenCalledOnce());
  });

  it('avisa da hora de buscar as anotações ao se ligar e a cada `fim` novo; o cliente só existe com a ligação', async () => {
    const anotar = vi.fn((_id: string) => { throw new Error('quebrou'); });
    const { chat } = novoChat(undefined, 0, undefined, undefined, anotar);
    expect(chat.cliente(sala.id)).toBeUndefined();
    const tela = abrirTela(chat);
    expect(chat.cliente(sala.id)).toBeUndefined();
    await vi.waitFor(() => expect(anotar.mock.calls).toEqual([[sala.id]]));
    expect(chat.cliente(sala.id)).toBeInstanceOf(ClienteDoAgente);
    conversa.emitir(pedido(1), pensando, fim(2), fim(2));
    await vi.waitFor(() => expect(tela.eventos).toHaveLength(3));
    expect(anotar).toHaveBeenCalledTimes(2);
    chat.pausar(sala.id);
    expect(chat.cliente(sala.id)).toBeUndefined();
    chat.retomar(sala, servico.endereco);
    await vi.waitFor(() => expect(anotar).toHaveBeenCalledTimes(3));
    chat.encerrar(sala.id);
    expect(chat.cliente(sala.id)).toBeUndefined();
  });

  it('pede para conferir o código a cada `fim` novo, e ao voltar a uma sala com conversa e sem pedido em andamento', async () => {
    const subir = async () => {
      const conferir = vi.fn();
      const { chat } = novoChat(undefined, 0, undefined, conferir);
      const ligacoes = conversa.desdes.length;
      const tela = abrirTela(chat);
      await vi.waitFor(() => expect(conversa.desdes).toHaveLength(ligacoes + 1));
      return { chat, conferir, tela };
    };
    const primeira = await subir();
    expect(primeira.conferir).not.toHaveBeenCalled(); // acabou de abrir
    conversa.emitir(pedido(1), fim(2), fim(2));
    await vi.waitFor(() => expect(primeira.tela.eventos).toHaveLength(2));
    expect(primeira.conferir.mock.calls).toEqual([[sala.id]]);
    primeira.chat.pausar(sala.id);
    primeira.chat.retomar(sala, servico.endereco);
    expect(primeira.conferir).toHaveBeenCalledTimes(2);
    primeira.chat.encerrar(sala.id);

    const segunda = await subir();
    expect(segunda.conferir).toHaveBeenCalledOnce();
    conversa.emitir(pedido(3));
    await vi.waitFor(() => expect(gravados()).toHaveLength(3));
    segunda.chat.encerrar(sala.id);
    const terceira = await subir();
    expect(terceira.conferir).not.toHaveBeenCalled(); // o `fim` ainda vem
    conversa.emitir(fim(4));
    await vi.waitFor(() => expect(terceira.conferir).toHaveBeenCalledOnce());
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

  it('o pedido leva o saldo da sala; no teto, é recusado sem chamar o serviço, e aumentá-lo libera a mesma sala', async () => {
    const { chat } = novoChat();
    Object.assign(contas, { tetoUsd: 2, gastoUsd: 0.5 });
    expect(await chat.pedir(sala, servico.endereco, 'um')).toBe('aceito');
    contas.gastoUsd = 1.991;
    expect(await chat.pedir(sala, servico.endereco, 'dois')).toBe('teto');
    contas.tetoUsd = 3;
    expect(await chat.pedir(sala, servico.endereco, 'três')).toBe('aceito');
    expect(conversa.pedidos).toEqual(['um', 'três']);
    expect(conversa.saldos).toEqual([1.5, expect.closeTo(1.009, 10)]);
  });

  describe('custo do pedido', () => {
    const doAgente = (n: number): EventoGuardado => ({ ...fim(n), custoUsd: 99, custoDaSalaUsd: 999 } as EventoGuardado);
    const comCusto = (n: number, custoUsd: number, custoDaSalaUsd: number) => ({ ...fim(n), custoUsd, custoDaSalaUsd });

    it('o que se guarda e se entrega é a conta da plataforma, com a diferença para o fim anterior, até depois de reiniciar', async () => {
      const { chat } = novoChat();
      const tela = abrirTela(chat);
      await vi.waitFor(() => expect(conversa.assinantes.size).toBe(1));
      contas.gastoUsd = 0.5;
      conversa.emitir(pedido(1), doAgente(2));
      await vi.waitFor(() => expect(tela.eventos).toEqual([pedido(1), comCusto(2, 0.5, 0.5)]));
      chat.encerrar(sala.id);
      const outra = abrirTela(novoChat().chat, 2);
      await vi.waitFor(() => expect(conversa.assinantes.size).toBe(1));
      contas.gastoUsd = 0.75;
      conversa.emitir(pedido(3), doAgente(4));
      await vi.waitFor(() => expect(outra.eventos).toEqual([pedido(3), comCusto(4, 0.25, 0.75)]));
      expect(gravados()).toEqual([pedido(1), comCusto(2, 0.5, 0.5), pedido(3), comCusto(4, 0.25, 0.75)]);
    });

    it('espera as chamadas que ainda estão fechando, e o que chega depois não passa à frente nem é pedido de novo', async () => {
      const { chat } = novoChat();
      const tela = abrirTela(chat);
      await vi.waitFor(() => expect(conversa.assinantes.size).toBe(1));
      const fechou = Promise.withResolvers<void>();
      contas.fechando = fechou.promise;
      conversa.emitir(pedido(1), doAgente(2), pedido(3), pensando);
      await vi.waitFor(() => expect(tela.eventos).toEqual([pedido(1)]));
      await servico.parar();
      servico = await subirServico(conversa, servico.endereco.porta);
      await vi.waitFor(() => expect(conversa.desdes).toEqual([0, 3]));
      expect(gravados()).toEqual([pedido(1)]);
      contas.gastoUsd = 0.25;
      fechou.resolve();
      await vi.waitFor(() => expect(tela.eventos).toEqual([pedido(1), comCusto(2, 0.25, 0.25), pedido(3), pensando]));
      expect(gravados()).toEqual([pedido(1), comCusto(2, 0.25, 0.25), pedido(3)]);
    });

    it('sem conseguir ler a conta, o custo entra no pedido seguinte', async () => {
      const { chat } = novoChat();
      const tela = abrirTela(chat);
      await vi.waitFor(() => expect(conversa.assinantes.size).toBe(1));
      const { fecharConta } = contas;
      contas.fecharConta = async () => { throw new Error('banco fora'); };
      conversa.emitir(doAgente(1));
      await vi.waitFor(() => expect(tela.eventos).toEqual([comCusto(1, 0, 0)]));
      expect(registro).toHaveBeenCalledOnce();
      contas.fecharConta = fecharConta;
      contas.gastoUsd = 0.5;
      conversa.emitir(doAgente(2));
      await vi.waitFor(() => expect(tela.eventos.at(-1)).toEqual(comCusto(2, 0.5, 0.5)));
    });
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

  describe('pausa', () => {
    it('fecha as telas e a assinatura, não atende ninguém enquanto dura, e continua de onde parou', async () => {
      const { chat, enderecos } = novoChat();
      const tela = abrirTela(chat);
      conversa.emitir(pedido(1), fim(2));
      await vi.waitFor(() => expect(tela.eventos).toHaveLength(2));
      chat.pausar(sala.id);
      expect(tela.encerrar).toHaveBeenCalledOnce();
      await vi.waitFor(() => expect(conversa.assinantes.size).toBe(0));
      chat.acompanhar(sala, servico.endereco);
      const recusada = abrirTela(chat);
      expect(recusada.encerrar).toHaveBeenCalledOnce();
      expect(await chat.pedir(sala, servico.endereco, 'oi')).toBe('indisponivel');
      expect([enderecos.length, conversa.pedidos.length]).toEqual([1, 0]);

      chat.retomar(sala, servico.endereco); // o mesmo endereço
      await vi.waitFor(() => expect(conversa.desdes).toEqual([0, 2]));
      const nova = abrirTela(chat);
      conversa.emitir(pedido(3));
      await vi.waitFor(() => expect(nova.eventos.map((e) => 'n' in e && e.n)).toEqual([1, 2, 3]));
      expect(await chat.pedir(sala, servico.endereco, 'oi')).toBe('aceito');
    });

    it('vale também para a sala que ainda não tinha conversa, e a encerrada não volta por ela', () => {
      const { chat, enderecos } = novoChat();
      chat.pausar(sala.id);
      chat.acompanhar(sala, servico.endereco);
      expect(enderecos).toEqual([]);
      chat.encerrar(sala.id);
      chat.retomar(sala, servico.endereco);
      expect(enderecos).toEqual([]);
    });
  });

  describe('ocupada', () => {
    it('é o que há entre o pedido e o fim; sem ligação com o agente, não se sabe', async () => {
      const { chat } = novoChat();
      expect(chat.ocupada(sala.id)).toBeUndefined();
      chat.acompanhar(sala, servico.endereco);
      expect(chat.ocupada(sala.id)).toBeUndefined();
      await vi.waitFor(() => expect(chat.ocupada(sala.id)).toBe(false));
      conversa.emitir(pedido(1));
      await vi.waitFor(() => expect(chat.ocupada(sala.id)).toBe(true));
      contas.fechando = new Promise(() => {}); // uma chamada abandonada ainda sendo contada não é um pedido
      conversa.emitir(fim(2));
      await vi.waitFor(() => expect(chat.ocupada(sala.id)).toBe(false));
      await servico.parar();
      await vi.waitFor(() => expect(chat.ocupada(sala.id)).toBeUndefined());
    });

    it('já é o pedido que está sendo enviado: a lista de pontos foi com ele, e a tela não pode mexer nela', async () => {
      const { chat } = novoChat();
      chat.acompanhar(sala, servico.endereco);
      await vi.waitFor(() => expect(chat.ocupada(sala.id)).toBe(false));
      conversa.resposta = 'teto';
      const espera = Promise.withResolvers<void>();
      const conta = contas.conta;
      contas.conta = async (id) => { await espera.promise; return conta(id); };
      const resposta = chat.pedir(sala, servico.endereco, 'oi');
      await vi.waitFor(() => expect(chat.ocupada(sala.id)).toBe(true));
      espera.resolve();
      expect(await resposta).toBe('teto');
      expect(chat.ocupada(sala.id)).toBe(false);
    });

    it('o pedido aceito já conta antes de o evento dele chegar, mas não para sempre: ele pode nunca chegar', async () => {
      const { chat } = novoChat(undefined, 0, undefined, undefined, undefined, { esperaDoPedidoMs: 200 });
      chat.acompanhar(sala, servico.endereco);
      await vi.waitFor(() => expect(chat.ocupada(sala.id)).toBe(false));
      expect(await chat.pedir(sala, servico.endereco, 'oi')).toBe('aceito');
      expect(chat.ocupada(sala.id)).toBe(true);
      await vi.waitFor(() => expect(chat.ocupada(sala.id)).toBe(false));
      conversa.emitir(pedido(1));
      await vi.waitFor(() => expect(chat.ocupada(sala.id)).toBe(true));
    });

    it('depois de um reinício, sabe do pedido que já estava guardado', async () => {
      const antes = novoChat().chat;
      antes.acompanhar(sala, servico.endereco);
      conversa.emitir(pedido(1));
      await vi.waitFor(() => expect(gravados()).toHaveLength(1));
      const { chat } = novoChat();
      chat.acompanhar(sala, servico.endereco);
      await vi.waitFor(() => expect(chat.ocupada(sala.id)).toBe(true));
    });

    it('recém-ligada, espera o que o agente tem a repor antes de dizer', async () => {
      const { chat } = novoChat(undefined, 60_000);
      const tela = abrirTela(chat);
      await vi.waitFor(() => expect(tela.conexoes).toEqual([false, true]));
      expect(chat.ocupada(sala.id)).toBeUndefined();
    });
  });

  describe('uso', () => {
    it('o pedido aceito conta, e o fim dele também, uma vez só', async () => {
      const { chat, usos } = novoChat();
      const tela = abrirTela(chat);
      await vi.waitFor(() => expect(conversa.assinantes.size).toBe(1));
      expect(await chat.pedir(sala, servico.endereco, 'oi')).toBe('aceito');
      expect(usos).toEqual([sala.id]);
      conversa.emitir(pedido(1));
      await vi.waitFor(() => expect(tela.eventos).toHaveLength(1));
      expect(usos).toHaveLength(1);
      conversa.emitir(fim(2));
      await vi.waitFor(() => expect(usos).toEqual([sala.id, sala.id]));
      conversa.emitir(fim(3), pedido(4), fim(5));
      await vi.waitFor(() => expect(tela.eventos).toHaveLength(5));
      expect(usos).toHaveLength(2);
    });

    it('a VM que aceita pedidos sem os terminar não junta renovações para depois', async () => {
      const { chat, usos } = novoChat();
      const tela = abrirTela(chat);
      await vi.waitFor(() => expect(conversa.assinantes.size).toBe(1));
      for (let i = 0; i < 4; i++) expect(await chat.pedir(sala, servico.endereco, 'oi')).toBe('aceito');
      expect(usos).toHaveLength(4);
      for (let n = 1; n <= 8; n += 2) conversa.emitir(pedido(n), fim(n + 1));
      await vi.waitFor(() => expect(tela.eventos).toHaveLength(8));
      expect(usos).toHaveLength(5);
    });

    it('o que a VM inventa, e o pedido recusado, não contam', async () => {
      const { chat, usos } = novoChat();
      const tela = abrirTela(chat);
      await vi.waitFor(() => expect(conversa.assinantes.size).toBe(1));
      conversa.emitir(fim(1), pedido(2), fim(3), fim(4));
      conversa.resposta = 'ocupado';
      expect(await chat.pedir(sala, servico.endereco, 'oi')).toBe('ocupado');
      conversa.emitir(pedido(5), fim(6));
      await vi.waitFor(() => expect(tela.eventos).toHaveLength(6));
      expect(usos).toEqual([]);
    });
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
