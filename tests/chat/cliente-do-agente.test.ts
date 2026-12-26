import { createHmac } from 'node:crypto';
import http, { type RequestListener } from 'node:http';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Evento } from '../../agente/src/protocolo.ts';
import { criarServidorDoAgente } from '../../agente/src/servidor.ts';
import { ClienteDoAgente, RespostaInvalida, tokenDoAgente, type PrazosDoCliente } from '../../src/chat/cliente-do-agente.js';
import type { Endereco } from '../../src/salas/gerente.js';
import { SEM_RECARGA } from '../apoio/receitas-de-exemplo.js';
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

describe('ClienteDoAgente: anotações', () => {
  const nota = (n: unknown) => ({ n, sobre: 'produto', assunto: `a${n}`, texto: 't' });
  async function responder(corpo: string, status = 200) {
    const pedidos: (string | undefined)[] = [];
    const endereco = await subirCru((req, res) => {
      pedidos.push(req.url);
      res.writeHead(status).end(corpo);
    });
    return { cliente: new ClienteDoAgente(endereco, TOKEN), pedidos };
  }

  it('pede as posteriores à última e as devolve em ordem, no máximo 50 de cada vez', async () => {
    const muitas = Array.from({ length: 80 }, (_, i) => nota(80 - i));
    const { cliente, pedidos } = await responder(JSON.stringify(muitas));
    const recebidas = await cliente.anotacoes(7);
    expect(pedidos).toEqual(['/anotacoes?desde=7']);
    expect(recebidas.map(({ n }) => n)).toEqual(Array.from({ length: 50 }, (_, i) => i + 8));
  });

  it('o agente de verdade as entrega', async () => {
    const servico = await escutar(criarServidorDoAgente(new ConversaFalsa(), TOKEN, { anotacoes: (desde) => [nota(desde + 1)] as never }));
    encerramentos.push(servico.parar);
    expect(await new ClienteDoAgente(servico.endereco, TOKEN).anotacoes(4)).toEqual([nota(5)]);
  });

  it('a sala de uma versão anterior responde 404: não há nada, e não é falha', async () => {
    const registro = vi.spyOn(console, 'error').mockImplementation(() => {});
    expect(await (await responder('{"erro":"Rota desconhecida."}', 404)).cliente.anotacoes(0)).toEqual([]);
    expect(registro).not.toHaveBeenCalled();
  });

  it('o que não tem um número válido é ignorado, com um aviso só e sem o conteúdo', async () => {
    const registro = vi.spyOn(console, 'error').mockImplementation(() => {});
    const { cliente } = await responder(JSON.stringify([null, 3, 'conteudo', nota('1'), nota(-1), nota(1.5), nota(2 ** 40), nota(2)]));
    expect(await cliente.anotacoes(0)).toEqual([nota(2)]);
    expect(registro).toHaveBeenCalledOnce();
    expect(JSON.stringify(registro.mock.calls)).not.toContain('conteudo');
  });

  it.each([
    ['que não é JSON', '{"n":', 200], ['que não é uma lista', '{"n":1}', 200], ['com outro status', '[]', 500],
    ['de mais de 1 MB', JSON.stringify([{ ...nota(1), texto: 'x'.repeat(1024 * 1024) }]), 200],
    ['com listas demais uma dentro da outra', '['.repeat(500_000), 200],
  ])('resposta %s: lança sem o conteúdo', async (_caso, corpo, status) => {
    const erro: unknown = await (await responder(corpo, status)).cliente.anotacoes(0).catch((motivo: unknown) => motivo);
    expect(erro).toBeInstanceOf(Error);
    expect((erro as Error).message.length).toBeLessThan(200);
  });

  it('distingue a resposta que não serve da falha passageira', async () => {
    const pedir = async (corpo: string, status = 200): Promise<unknown> => (await responder(corpo, status)).cliente.anotacoes(0).catch((erro: unknown) => erro);
    vi.spyOn(console, 'error').mockImplementation(() => {});
    for (const corpo of ['{', '{}', ' '.repeat(1024 * 1024 + 1)]) expect(await pedir(corpo)).toBeInstanceOf(RespostaInvalida);
    expect(await pedir('', 500)).not.toBeInstanceOf(RespostaInvalida);
  });

  it('sem resposta no prazo, ou cancelada, lança', async () => {
    const mudo = await subirCru((_req, res) => void res.writeHead(200).write('['));
    await expect(new ClienteDoAgente(mudo, TOKEN, { respostaMs: 50 }).anotacoes(0)).rejects.toThrow();
    const desistencia = new AbortController();
    const pedido = new ClienteDoAgente(mudo, TOKEN).anotacoes(0, desistencia.signal);
    desistencia.abort();
    await expect(pedido).rejects.toThrow();
  });
});

describe('ClienteDoAgente: pontos', () => {
  const operacao = (n: number) => ({ n, tipo: 'remover' as const, numero: n });

  it('o agente de verdade entrega as operações e as imagens, e recebe a lista e quem escreveu', async () => {
    const conversa = new ConversaFalsa();
    const servico = await escutar(criarServidorDoAgente(conversa, TOKEN, {
      pontos: (desde) => [operacao(desde + 1)],
      imagem: (mudanca, tela, momento) => (mudanca === 1 ? Buffer.from([0xff, tela, momento === 'antes' ? 1 : 2]) : undefined),
    }));
    encerramentos.push(servico.parar);
    const cliente = new ClienteDoAgente(servico.endereco, TOKEN);
    expect(await cliente.pontos(4)).toEqual([operacao(5)]);
    expect(await cliente.imagem(1, 2, 'depois')).toEqual(Buffer.from([0xff, 2, 2]));
    expect(await cliente.imagem(9, 0, 'antes')).toBeUndefined();
    const extras = { pontos: { lista: [], proximo: 1 }, autor: 'Bia' };
    expect(await cliente.pedir('oi', 1, extras)).toBe('aceito');
    expect(conversa.extras).toEqual([extras]);
  });

  it('na sala de antes dos pontos, não há nenhuma operação', async () => {
    const { endereco } = await subirComConversa();
    expect(await new ClienteDoAgente(endereco, TOKEN).pontos(0)).toEqual([]);
  });

  it('a imagem de mais de 5 MB conta como sem imagem; outra falha lança', async () => {
    let [status, bytes] = [200, 5 * 1024 * 1024 + 1];
    const cliente = new ClienteDoAgente(await subirCru((_req, res) => void res.writeHead(status).end(Buffer.alloc(bytes))), TOKEN);
    expect(await cliente.imagem(1, 0, 'antes')).toBeUndefined();
    [status, bytes] = [500, 0];
    await expect(cliente.imagem(1, 0, 'antes')).rejects.toThrow();
  });
});

describe('ClienteDoAgente: desfecho do preparo', () => {
  const MUDANCA = { arquivo: 'public/index.php', de: 'Bem-vindo', para: 'Olá', pagina: '/' };
  const pedir = async (corpo: unknown, status = 200) => {
    const endereco = await subirCru((_req, res) => void res.writeHead(status).end(typeof corpo === 'string' ? corpo : JSON.stringify(corpo)));
    return new ClienteDoAgente(endereco, TOKEN).desfecho();
  };

  it('o serviço de verdade o entrega, só com os campos conhecidos', async () => {
    const receita = { tipo: 'receita', receita: { ...SEM_RECARGA, estranho: 1 }, mudanca: { ...MUDANCA, estranho: 2 }, estranho: 3 };
    let desfecho: unknown = null;
    const servico = await escutar(criarServidorDoAgente(new ConversaFalsa(), TOKEN, { desfecho: () => desfecho as never }));
    encerramentos.push(servico.parar);
    const cliente = new ClienteDoAgente(servico.endereco, TOKEN);
    expect(await cliente.desfecho()).toBeNull();
    desfecho = receita;
    expect(await cliente.desfecho()).toEqual({ tipo: 'receita', receita: SEM_RECARGA, mudanca: MUDANCA }); // o agente das VMs de antes não manda `simulado`
    desfecho = { ...receita, simulado: 'O pagamento é simulado.' };
    expect(await cliente.desfecho()).toMatchObject({ simulado: 'O pagamento é simulado.' });
    desfecho = { tipo: 'pergunta', pergunta: 'Qual delas?' };
    expect(await cliente.desfecho()).toEqual(desfecho);
    desfecho = { tipo: 'desistencia', motivo: 'Não é um site.', tentativas: ['Li o projeto.'] };
    expect(await cliente.desfecho()).toEqual(desfecho);
  });

  it.each([
    ['a receita que não serve', { tipo: 'receita', receita: { ...SEM_RECARGA, porta: 80 }, mudanca: MUDANCA }, /"porta"/],
    ['a mudança para fora do projeto', { tipo: 'receita', receita: SEM_RECARGA, mudanca: { ...MUDANCA, arquivo: '../fora' } }, /"arquivo"/],
    ['sem a mudança', { tipo: 'receita', receita: SEM_RECARGA }, /mudanca/],
    ...[4, 'a'.repeat(501), 'a\0b', '\ud800'].map((simulado): [string, object, RegExp] => (
      [`o simulado que não serve (${JSON.stringify(simulado).slice(0, 8)})`, { tipo: 'receita', receita: SEM_RECARGA, mudanca: MUDANCA, simulado }, /"simulado"/])),
    ['a pergunta grande demais', { tipo: 'pergunta', pergunta: 'x'.repeat(2001) }, /pergunta/],
    ['tentativas demais', { tipo: 'desistencia', motivo: 'm', tentativas: Array(31).fill('t') }, /tentativas/],
    ['outro tipo', { tipo: 'conteudo' }, /desconhecido/], ['uma lista', ['conteudo'], /objeto/], ['o que não é JSON', '{"conteudo', /formato/],
    ['mais de 1 MB', ' '.repeat(1024 * 1024 + 1), /1048576/],
  ])('recusa %s, com o motivo e sem o conteúdo', async (_caso, corpo, motivo) => {
    const erro = await pedir(corpo).catch((falha: unknown) => falha) as Error;
    expect(erro).toBeInstanceOf(RespostaInvalida);
    expect(erro.message).toMatch(motivo);
    expect(erro.message).not.toContain('conteudo');
  });

  it('numa sala, em que ele não existe, e quando o serviço falha, lança', async () => {
    const { endereco } = await subirComConversa();
    for (const pedido of [new ClienteDoAgente(endereco, TOKEN).desfecho(), pedir('', 500)]) {
      const erro = await pedido.catch((falha: unknown) => falha);
      expect(erro).toBeInstanceOf(Error);
      expect(erro).not.toBeInstanceOf(RespostaInvalida);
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
      { tipo: 'entrar', perfil: 'Diretor' }, { ...pedido(7), autor: 'Bia' }, { tipo: 'pontos' },
    ];
    const invalidos = [
      { n: 1, quando, tipo: 'pedido' }, { n: 1, quando, tipo: 'resposta', texto: { segredo: 1 } },
      { n: 1, tipo: 'publicada' }, { n: 1, quando: 5, tipo: 'desfeita' },
      { ...fim, situacao: 'outra' }, { ...fim, situacao: 'constructor' }, { ...fim, aviso: ['segredo'] },
      { ...fim, custoUsd: '1' }, { ...fim, custoDaSalaUsd: null }, { ...fim, duracaoMs: undefined },
      { tipo: 'parcial', texto: 7 }, { tipo: 'atividade', atividade: 'segredo' }, { tipo: 'atividade' },
      { tipo: 'entrar' }, { tipo: 'entrar', perfil: { segredo: 1 } },
      { n: 1, quando, tipo: 'constructor' }, { ...pedido(1), autor: { segredo: 1 } }, { n: 1, quando, tipo: 'pontos' },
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
