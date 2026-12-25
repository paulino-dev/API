import http, { type IncomingMessage, type OutgoingHttpHeaders, type ServerResponse } from 'node:http';
import type { Socket } from 'node:net';
import { comLimite } from '../com-limite.js';
import { Chamada, mensagemDe, recusar } from './chamada.js';
import { Interprete } from './interprete.js';
import { Livro } from './livro.js';
import { motivoNosCabecalhos } from './regras.js';

export interface ContaDaSala { modelo: string; tetoUsd: number; gastoUsd: number; chave: string }

const PRAZOS = {
  corpoMs: 60_000, // para o pedido chegar inteiro
  silencioMs: 15 * 60_000, // da Anthropic: sem streaming, a resposta longa só chega no fim
  usoMs: 30_000, // da chamada abandonada, até a Anthropic dizer o que a entrada custou
  pensamentoMs: 5 * 60_000, // da abandonada num pensamento sem estimativa, até o fim dizer quanto ele custou
  leituraMs: 5000, // para a sala voltar a ler o que ficou parado
  parcialMs: 5000, // entre uma gravação e outra do gasto da resposta que ainda está vindo
};
export type Prazos = typeof PRAZOS;

export interface DependenciasDoPortao {
  sala: (id: string) => Promise<ContaDaSala | undefined>; // `undefined` se ela já foi encerrada
  registrarGasto: (salaId: string, usd: number) => Promise<void>;
  destino?: string;
  esperaParaRegravarMs?: number; // a inicial, quando o banco falha
  prazos?: Partial<Prazos>;
  limiteDosCorpos?: number; // em bytes, somando os de todas as salas
}

export interface SaldoDaSala { tetoUsd: number; gastoUsd: number }

export interface Portao {
  /** Passa a atender o que a sala mandar por esta conexão, que é quem diz de que sala é. Serve para um pedido. */
  receber(socket: Socket, salaId: string): void;
  /** O gasto inclui o que ainda não pôde ser gravado. */
  conta(salaId: string): Promise<SaldoDaSala | undefined>;
  /** O mesmo, depois de esperar, por um prazo curto, as chamadas da sala que ainda estão terminando. */
  fecharConta(salaId: string, prazoMs?: number): Promise<SaldoDaSala | undefined>;
  /** Para de atender, fecha as chamadas e grava as contas. Demora perto de `prazoMs`, no máximo. */
  encerrar(prazoMs?: number): Promise<void>;
  /** Derruba tudo, sem esperar. */
  fechar(): void;
}

/** O que uma sala ocupa agora. */
interface Mesa {
  chamadas: number; // também as abandonadas, até a conta delas fechar
  reservas: Set<{ usd: number }>; // o máximo que as chamadas em andamento ainda podem somar ao gasto
  corpo: Promise<void>; // termina quando o corpo da vez sai da memória
}
interface Conexao { salaId: string; pedidos: number }

const DESTINO = 'https://api.anthropic.com';
const MENSAGENS = '/v1/messages';
const CAMINHOS = [MENSAGENS, `${MENSAGENS}/count_tokens`];
const CHAMADAS_POR_SALA = 4;
const LIMITE_DO_CORPO = 32 * 1024 * 1024; // o da própria Anthropic
const LIMITE_DOS_CORPOS = 4 * LIMITE_DO_CORPO;
const MAXIMO_EM_SEQUENCIA = 1000; // pedidos a mais numa conexão, que são ignorados, antes de ela ser derrubada
const PRAZO_DO_FECHAMENTO_MS = 5000;
const TENTE_DE_NOVO = { 'retry-after': '5', 'x-should-retry': 'true' };

/**
 * Por onde o agente das salas fala com a Anthropic. A chave só entra aqui, e o gasto é contado aqui. Qualquer processo
 * da VM alcança o portão, inclusive a aplicação: nada do que chega é confiável, e o pior que se consegue é gastar o
 * teto da própria sala, mais uma chamada.
 */
export function criarPortao(d: DependenciasDoPortao): Portao {
  const destino = d.destino ?? DESTINO;
  const prazos = { ...PRAZOS, ...d.prazos };
  const limiteDosCorpos = d.limiteDosCorpos ?? LIMITE_DOS_CORPOS;
  const livro = new Livro(d.registrarGasto, d.esperaParaRegravarMs);
  const interprete = new Interprete();
  const conexoes = new Map<Socket, Conexao>(); // as abertas
  const mesas = new Map<string, Mesa>();
  const emAndamento = new Map<string, Set<Promise<void>>>();
  const chamadas = new Set<Chamada>();
  let bytesDosCorpos = 0;
  let encerrando = false;

  const ler = (salaId: string) => livro.ler(salaId, () => d.sala(salaId));

  /** O que dá para recusar sem ler o corpo é recusado antes: nem a memória nem o tempo da plataforma são gastos. */
  async function atender(req: IncomingMessage, res: ServerResponse, salaId: string): Promise<void> {
    const negar = async (status: number, tipo: string, motivo: string, cabecalhos?: OutgoingHttpHeaders) => {
      await descartarCorpo(req, prazos.corpoMs); // com o corpo por ler, a conexão cairia antes de a resposta chegar
      recusar(res, status, tipo, motivo, cabecalhos);
    };
    const caminho = req.url!.replace(/\?.*$/s, '');
    if (req.method !== 'POST' || !CAMINHOS.includes(caminho)) return negar(404, 'not_found_error', 'Não encontrado.');
    const motivo = motivoNosCabecalhos(req.headers);
    if (motivo) return negar(403, 'permission_error', motivo);
    const tamanho = Number(req.headers['content-length'] ?? LIMITE_DO_CORPO);
    if (tamanho > LIMITE_DO_CORPO) return negar(413, 'request_too_large', 'O pedido passa de 32 MB.');

    const mesa = mesas.get(salaId) ?? { chamadas: 0, reservas: new Set(), corpo: Promise.resolve() };
    if (mesa.chamadas >= CHAMADAS_POR_SALA) {
      return negar(429, 'rate_limit_error', 'Esta sala já tem o máximo de chamadas em andamento.', TENTE_DE_NOVO);
    }
    mesas.set(salaId, mesa);
    mesa.chamadas++;
    try {
      const conta = await ler(salaId);
      const recusa = recusaDaConta(conta);
      if (recusa) return await negar(...recusa);
      const vez = mesa.corpo;
      const enviado = Promise.withResolvers<void>();
      mesa.corpo = vez.then(() => enviado.promise);
      try {
        await vez;
        if (bytesDosCorpos + tamanho > limiteDosCorpos) {
          return await negar(503, 'api_error', 'A plataforma está ocupada.', TENTE_DE_NOVO);
        }
        bytesDosCorpos += tamanho;
        void enviado.promise.then(() => (bytesDosCorpos -= tamanho));
        await chamar(req, res, salaId, conta!.modelo, mesa, caminho === MENSAGENS, enviado.resolve);
      } finally {
        enviado.resolve();
      }
    } finally {
      if (--mesa.chamadas === 0) mesas.delete(salaId);
    }
  }

  async function chamar(
    req: IncomingMessage, res: ServerResponse, salaId: string, modelo: string, mesa: Mesa, cobrada: boolean,
    aoEnviar: () => void,
  ): Promise<void> {
    const recebido = await lerCorpo(req, prazos.corpoMs);
    if (!recebido) return recusar(res, 413, 'request_too_large', 'O pedido passa de 32 MB.');
    const pronto = await interprete.preparar(recebido, modelo);
    if ('motivo' in pronto) return recusar(res, pronto.status, pronto.tipo, pronto.motivo);
    const { corpo, resume, ...custo } = pronto;
    // Lida de novo: enquanto o corpo chegava, outra chamada pode ter gasto o saldo.
    const conta = await ler(salaId);
    const recusa = recusaDaConta(conta);
    if (recusa) return recusar(res, ...recusa);
    if (res.destroyed || encerrando) return void res.destroy();

    // Daqui até a reserva não há espera: duas chamadas não contam com o mesmo saldo.
    const { tetoUsd, gastoUsd, chave } = conta!;
    const reserva = { usd: cobrada ? (custo.entradaUsd + custo.saidaUsd) * (resume ? 2 : 1) : 0 };
    const reservado = [...mesa.reservas].reduce((soma, { usd }) => soma + usd, 0);
    if (cobrada && mesa.reservas.size > 0 && reserva.usd > tetoUsd - gastoUsd - reservado) {
      return recusar(res, 429, 'rate_limit_error', 'O saldo da sala não cobre outra chamada ao mesmo tempo.', TENTE_DE_NOVO);
    }
    if (cobrada) mesa.reservas.add(reserva);
    const chamada = new Chamada({
      ...custo, corpo, salaId, chave, cobrada, prazos, aoEnviar, url: destino + req.url, cabecalhos: req.headers,
      gravar: (usd) => livro.somar(salaId, usd),
      aoContarEntrada: () => { if (!resume) reserva.usd = custo.saidaUsd; }, // a entrada já está no gasto
    }, res);
    chamadas.add(chamada);
    try {
      await chamada.levar();
    } finally {
      chamadas.delete(chamada);
      mesa.reservas.delete(reserva);
    }
  }

  const servidor = http.createServer({
    // As conexões ficam abertas à espera de uma chamada, e o Node derrubaria as paradas.
    headersTimeout: 0, requestTimeout: 0,
  }, (req, res) => {
    res.on('error', () => {});
    const conexao = conexoes.get(req.socket);
    // Sem resposta, o que veio em sequência some com a conexão, que fecha depois do primeiro.
    if (!conexao || ++conexao.pedidos > 1) return void ((conexao?.pedidos ?? Infinity) > MAXIMO_EM_SEQUENCIA && req.socket.destroy());
    const { salaId } = conexao;
    if (encerrando) return recusar(res, 503, 'api_error', 'A plataforma está reiniciando.');
    const chamada = atender(req, res, salaId).catch(async (erro: unknown) => {
      if (res.destroyed) return;
      console.error('Falha no portão da sala %s: %s', salaId, mensagemDe(erro));
      if (res.headersSent) return void res.destroy();
      await descartarCorpo(req, prazos.corpoMs);
      recusar(res, 503, 'api_error', 'A plataforma não pôde atender agora.');
    });
    const daSala = emAndamento.get(salaId) ?? new Set();
    emAndamento.set(salaId, daSala.add(chamada));
    void chamada.then(() => {
      daSala.delete(chamada);
      if (daSala.size === 0) emAndamento.delete(salaId);
    });
  });

  async function conta(salaId: string): Promise<SaldoDaSala | undefined> {
    const lida = await ler(salaId);
    return lida && { tetoUsd: lida.tetoUsd, gastoUsd: lida.gastoUsd };
  }

  function fechar(): void {
    encerrando = true;
    for (const socket of conexoes.keys()) socket.destroy();
    interprete.fechar();
  }

  return {
    receber(socket, salaId) {
      conexoes.set(socket, { salaId, pedidos: 0 });
      socket.on('error', () => {}).once('close', () => conexoes.delete(socket));
      servidor.emit('connection', socket);
    },
    conta,
    async fecharConta(salaId, prazoMs = PRAZO_DO_FECHAMENTO_MS) {
      await comLimite<unknown>(prazoMs, () => Promise.all(emAndamento.get(salaId) ?? []), () => undefined);
      return conta(salaId);
    },
    async encerrar(prazoMs = PRAZO_DO_FECHAMENTO_MS) {
      const todas = () => Promise.all([...emAndamento.values()].flatMap((daSala) => [...daSala]));
      fechar();
      for (const chamada of chamadas) chamada.abandonar();
      await comLimite<unknown>(prazoMs / 2, todas, () => undefined);
      for (const chamada of chamadas) chamada.cancelar('a plataforma está parando');
      await comLimite<unknown>(prazoMs / 2, async () => {
        await todas();
        await livro.esvaziar();
      }, () => console.error('Nem todo o gasto das salas pôde ser gravado antes de parar.'));
    },
    fechar,
  };
}

type RecusaDaConta = [status: number, tipo: string, motivo: string, cabecalhos?: OutgoingHttpHeaders];

function recusaDaConta(conta: ContaDaSala | undefined): RecusaDaConta | undefined {
  if (!conta) return [403, 'permission_error', 'Esta sala foi encerrada.'];
  if (conta.gastoUsd < conta.tetoUsd) return undefined;
  return [402, 'billing_error', 'O limite de uso desta sala foi atingido.', { 'x-portao': 'teto', 'x-should-retry': 'false' }];
}

/** Lança se a conexão cair ou o prazo acabar. O resultado é dono da própria memória. */
async function lerCorpo(req: IncomingMessage, prazoMs: number): Promise<Uint8Array<ArrayBuffer> | undefined> {
  const prazo = setTimeout(() => req.destroy(), prazoMs);
  try {
    const partes: Buffer[] = [];
    let tamanho = 0;
    for await (const parte of req as AsyncIterable<Buffer>) {
      tamanho += parte.length;
      if (tamanho <= LIMITE_DO_CORPO) partes.push(parte);
    }
    if (tamanho > LIMITE_DO_CORPO) return undefined;
    const corpo = new Uint8Array(tamanho);
    let inicio = 0;
    for (const parte of partes) {
      corpo.set(parte, inicio);
      inicio += parte.length;
    }
    return corpo;
  } finally {
    clearTimeout(prazo);
  }
}

/** Lê o que falta sem guardar. */
function descartarCorpo(req: IncomingMessage, prazoMs: number): Promise<void> {
  if (req.readableEnded || req.destroyed) return Promise.resolve();
  return new Promise((resolver) => {
    const prazo = setTimeout(() => req.destroy(), prazoMs);
    const terminar = () => {
      clearTimeout(prazo);
      resolver();
    };
    req.on('error', () => {}).once('end', terminar).once('close', terminar).resume();
  });
}
