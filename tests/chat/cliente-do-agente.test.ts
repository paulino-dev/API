import { createHmac } from 'node:crypto';
import http, { type RequestListener } from 'node:http';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Evento } from '../../agente/src/protocolo.ts';
import { ClienteDoAgente, tokenDoAgente, type PrazosDoCliente } from '../../src/chat/cliente-do-agente.js';
import type { Endereco } from '../../src/salas/gerente.js';
import { ConversaFalsa, escutar, pedido, subirServico, TOKEN } from '../apoio/servico-falso.js';

const encerramentos: (() => unknown)[] = [];
afterEach(async () => {
  for (const encerrar of encerramentos.splice(0).reverse()) await encerrar();
  vi.restoreAllMocks();
});

async function subirCru(tratar: RequestListener): Promise<Endereco> {
  const { endereco, parar } = await escutar(http.createServer(tratar));
  encerramentos.push(parar);
  return endereco;
}

async function subirComConversa() {
  const conversa = new ConversaFalsa();
  const servico = await subirServico(conversa);
  encerramentos.push(servico.parar);
  return { conversa, ...servico };
}

const RAPIDO: Partial<PrazosDoCliente> = { esperaInicialMs: 10, esperaMaximaMs: 40 };

function acompanhar(endereco: Endereco, prazos: Partial<PrazosDoCliente> = {}) {
  const recebidos: Evento[] = [];
  const conexoes: boolean[] = [];
  let ultimo = 0;
  const parar = new ClienteDoAgente(endereco, TOKEN, { ...RAPIDO, ...prazos }).acompanhar({
    ultimo: () => ultimo,
    receber(evento) {
      recebidos.push(evento);
      if ('n' in evento) ultimo = evento.n;
    },
    aoMudarConexao: (conectado) => void conexoes.push(conectado),
  });
  encerramentos.push(parar);
  return { recebidos, conexoes, parar };
}

describe('tokenDoAgente', () => {
  it('é o HMAC-SHA256 de `agente:<id>` em hexadecimal', () => {
    const segredo = Buffer.alloc(32, 7);
    const esperado = createHmac('sha256', segredo).update('agente:1a2b3c4d').digest('hex');
    expect(tokenDoAgente(segredo, '1a2b3c4d')).toBe(esperado);
    expect(tokenDoAgente(segredo, '1a2b3c4e')).not.toBe(esperado);
    expect(tokenDoAgente(Buffer.alloc(32, 8), '1a2b3c4d')).not.toBe(esperado);
  });
});

describe('ClienteDoAgente: pedidos', () => {
  it('traduz a resposta do serviço', async () => {
    const { conversa, endereco } = await subirComConversa();
    const cliente = new ClienteDoAgente(endereco, TOKEN);
    for (const resposta of ['aceito', 'ocupado', 'teto'] as const) {
      conversa.resposta = resposta;
      expect(await cliente.pedir('mude a cor — já', 1.25)).toBe(resposta);
    }
    expect(conversa).toMatchObject({ pedidos: Array(3).fill('mude a cor — já'), saldos: [1.25, 1.25, 1.25] });
    await cliente.interromper();
    expect(conversa.interrupcoes).toBe(1);
    expect(await cliente.responde()).toBe(true);
  });

  it('serviço fora do ar, token recusado ou resposta que não vem: indisponível', async () => {
    const { endereco, parar } = await escutar(http.createServer());
    await parar();
    const mudo = await subirCru(() => {});
    const { endereco: comOutroToken } = await subirComConversa();
    for (const cliente of [
      new ClienteDoAgente(endereco, TOKEN),
      new ClienteDoAgente(mudo, TOKEN, { respostaMs: 50 }),
      new ClienteDoAgente(comOutroToken, 'outro'),
    ]) {
      expect(await cliente.pedir('oi', 1)).toBe('indisponivel');
      expect(await cliente.responde()).toBe(false);
      const erro: unknown = await cliente.interromper().catch((motivo: unknown) => motivo);
      expect(erro).toBeInstanceOf(Error);
      expect(String(erro)).not.toContain(TOKEN);
    }
  });
});

describe('ClienteDoAgente: eventos', () => {
  it('depois de uma queda, retoma do último `n` guardado', async () => {
    const { conversa, endereco, derrubar } = await subirComConversa();
    const { recebidos, conexoes } = acompanhar(endereco);
    await vi.waitFor(() => expect(conexoes).toEqual([true]));
    conversa.emitir(pedido(1), { tipo: 'atividade', atividade: 'pensando' });
    await vi.waitFor(() => expect(recebidos).toHaveLength(2));
    derrubar();
    await vi.waitFor(() => expect(conexoes).toEqual([true, false, true]));
    conversa.emitir(pedido(2));
    await vi.waitFor(() => expect(recebidos.at(-1)).toEqual(pedido(2)));
    expect(conversa.desdes).toEqual([0, 1]);
    expect(recebidos).toHaveLength(3);
  });

  it('junta linhas quebradas entre pedaços, também no meio de um caractere, e pula as inválidas', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const bytes = Buffer.from(
      `\n${JSON.stringify(pedido(1, 'ação — ✓'))}\n{quebrada\n{"n":"2","tipo":"pedido"}\n{"tipo":"outro"}\n` +
        `null\n${JSON.stringify(pedido(2))}\n`,
    );
    const endereco = await subirCru(async (_req, res) => {
      for (const byte of bytes) {
        res.write(Buffer.from([byte]));
        await new Promise((resolver) => setImmediate(resolver));
      }
    });
    const { recebidos } = acompanhar(endereco);
    await vi.waitFor(() => expect(recebidos).toEqual([pedido(1, 'ação — ✓'), pedido(2)]));
  });

  it('ignora o evento com campo faltando ou de outro tipo, avisa uma vez sem o conteúdo, e o fluxo segue', async () => {
    const registro = vi.spyOn(console, 'error').mockImplementation(() => {});
    const quando = '2026-12-24T12:00:00.000Z';
    const fim = {
      n: 1, quando, tipo: 'fim', situacao: 'falhou', aviso: 'x', custoUsd: 0, custoDaSalaUsd: 0.5, duracaoMs: 10,
    };
    const validos = [
      pedido(1), { n: 2, quando, tipo: 'publicada' }, { n: 3, quando, tipo: 'desfeita' },
      { n: 4, quando, tipo: 'resposta', texto: '' }, { ...fim, n: 5 }, { ...fim, n: 6, situacao: 'concluido', aviso: undefined },
      { tipo: 'parcial', texto: 'Vou' }, { tipo: 'atividade', atividade: 'pensando' },
      { tipo: 'entrar', perfil: 'Diretor' },
    ];
    const invalidos = [
      { n: 1, quando, tipo: 'pedido' }, { n: 1, quando, tipo: 'resposta', texto: { segredo: 1 } },
      { n: 1, tipo: 'publicada' }, { n: 1, quando: 5, tipo: 'desfeita' },
      { ...fim, situacao: 'outra' }, { ...fim, situacao: 'constructor' }, { ...fim, aviso: ['segredo'] },
      { ...fim, custoUsd: '1' }, { ...fim, custoDaSalaUsd: null }, { ...fim, duracaoMs: undefined },
      { tipo: 'parcial', texto: 7 }, { tipo: 'atividade', atividade: 'segredo' }, { tipo: 'atividade' },
      { tipo: 'entrar' }, { tipo: 'entrar', perfil: { segredo: 1 } },
      { n: 1, quando, tipo: 'constructor' },
    ];
    const infinito = JSON.stringify(fim).replace('0.5', '1e999');
    const linhas = [...invalidos.map((e) => JSON.stringify(e)), infinito, ...validos.map((e) => JSON.stringify(e))];
    const endereco = await subirCru((_req, res) => void res.write(`${linhas.join('\n')}\n`));
    const { recebidos } = acompanhar(endereco);
    await vi.waitFor(() => expect(recebidos.at(-1)).toEqual(validos.at(-1)));
    expect(recebidos).toEqual(JSON.parse(JSON.stringify(validos)));
    expect(registro).toHaveBeenCalledOnce();
    expect(JSON.stringify(registro.mock.calls)).not.toContain('segredo');
  });

  it('a espera entre tentativas cresce até o máximo e volta ao início depois de conectar', async () => {
    const instantes: number[] = [];
    let aceitar = false;
    const endereco = await subirCru((_req, res) => {
      instantes.push(performance.now());
      res.writeHead(aceitar ? 200 : 503).end();
      aceitar = false;
    });
    acompanhar(endereco, { esperaInicialMs: 40, esperaMaximaMs: 160 });
    const intervalo = (i: number) => instantes[i + 1]! - instantes[i]!;
    await vi.waitFor(() => expect(instantes).toHaveLength(5), 5000);
    expect(intervalo(0)).toBeGreaterThanOrEqual(39);
    expect(intervalo(1)).toBeGreaterThanOrEqual(79);
    expect(intervalo(2)).toBeGreaterThanOrEqual(159);
    expect(intervalo(3)).toBeGreaterThanOrEqual(159);
    expect(intervalo(3)).toBeLessThan(310); // sem o máximo, seriam 320
    aceitar = true;
    await vi.waitFor(() => expect(instantes).toHaveLength(7), 5000);
    expect(intervalo(5)).toBeLessThan(150);
  });

  it('conexão sem nenhum byte é dada como morta; a linha vazia a mantém', async () => {
    let conexoes = 0;
    const endereco = await subirCru((_req, res) => {
      conexoes++;
      res.writeHead(200).flushHeaders();
      if (conexoes === 1) return; // muda
      const temporizador = setInterval(() => res.write('\n'), 30);
      res.on('close', () => clearInterval(temporizador));
    });
    const tela = acompanhar(endereco, { silencioMs: 150 });
    await vi.waitFor(() => expect(tela.conexoes).toEqual([true, false, true]));
    await new Promise((resolver) => setTimeout(resolver, 400));
    expect(tela.conexoes).toEqual([true, false, true]);
    expect(conexoes).toBe(2);
  });

  it('desiste da conexão que manda uma linha sem fim', async () => {
    let conexoes = 0;
    const endereco = await subirCru((_req, res) => {
      conexoes++;
      res.write('x'.repeat(5 * 1024 * 1024));
    });
    acompanhar(endereco);
    await vi.waitFor(() => expect(conexoes).toBeGreaterThan(1), 5000);
  });

  it('parar fecha a conexão, não avisa mais nada e não tenta de novo', async () => {
    const { conversa, endereco } = await subirComConversa();
    const { conexoes, parar } = acompanhar(endereco);
    await vi.waitFor(() => expect(conversa.assinantes.size).toBe(1));
    await vi.waitFor(() => expect(conexoes).toEqual([true]));
    parar();
    await vi.waitFor(() => expect(conversa.assinantes.size).toBe(0));
    await new Promise((resolver) => setTimeout(resolver, 100));
    expect(conversa.desdes).toEqual([0]);
    expect(conexoes).toEqual([true]);
  });
});
