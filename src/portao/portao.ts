import http, { type IncomingMessage, type OutgoingHttpHeaders, type ServerResponse } from 'node:http';
import type { Socket } from 'node:net';
import type { Duplex } from 'node:stream';
import { comLimite } from '../com-limite.js';
import { Chamada, mensagemDe, recusar, type DadosDaChamada } from './chamada.js';
import { custoMaximoUsd, type CorpoPronto } from './corpo.ts';
import { Interprete } from './interprete.js';
import { Livro } from './livro.js';
import { motivoNosCabecalhos } from './regras.js';
import { UmPedido } from './um-pedido.js';

export interface ContaDaSala { modelo: string; tetoUsd: number; gastoUsd: number; chave: string }

const PRAZOS = {
  corpoMs: 60_000, // para o pedido chegar inteiro
  silencioMs: 15 * 60_000, // da Anthropic: sem streaming, a resposta longa só chega no fim
  usoMs: 5 * 60_000, // da chamada abandonada, até a Anthropic dizer o que a entrada custou: estimar sairia bem mais caro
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

const DESTINO = 'https://api.anthropic.com';
const MENSAGENS = '/v1/messages';
const CAMINHOS = [MENSAGENS, `${MENSAGENS}/count_tokens`];
const CHAMADAS_POR_SALA = 4;
const LIMITE_DO_CORPO = 32 * 1024 * 1024; // o da própria Anthropic
const LIMITE_DOS_CORPOS = 4 * LIMITE_DO_CORPO;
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
  const conexoes = new Map<Duplex, string>(); // as abertas
  const mesas = new Map<string, Mesa>();
  const emAndamento = new Map<string, Set<Promise<void>>>();
  const chamadas = new Set<Chamada>();
  let bytesDosCorpos = 0;
  let encerrando = false;

  const ler = (salaId: string) => livro.ler(salaId, () => d.sala(salaId));

  /**
   * O que dá para recusar sem ler o corpo é recusado antes, e o resto dele não é lido: nem a memória nem o tempo da
   * plataforma são gastos.
   */
  async function atender(req: IncomingMessage, res: ServerResponse, salaId: string): Promise<void> {
    const caminho = req.url!.replace(/\?.*$/s, '');
    if (req.method !== 'POST' || !CAMINHOS.includes(caminho)) return recusar(res, 404, 'not_found_error', 'Não encontrado.');
    const motivo = motivoNosCabecalhos(req.headers);
    if (motivo) return recusar(res, 403, 'permission_error', motivo);
    // Em pedaços, só interpretar o corpo já travaria tudo. A porta local da sala manda sempre o tamanho.
    if (req.headers['content-length'] === undefined) return recusar(res, 411, 'invalid_request_error', 'Informe o tamanho do pedido.');
    const tamanho = Number(req.headers['content-length']);
    if (tamanho > LIMITE_DO_CORPO) return recusar(res, 413, 'request_too_large', 'O pedido passa de 32 MB.');

    const mesa = mesas.get(salaId) ?? { chamadas: 0, reservas: new Set(), corpo: Promise.resolve() };
    if (mesa.chamadas >= CHAMADAS_POR_SALA) {
      return recusar(res, 429, 'rate_limit_error', 'Esta sala já tem o máximo de chamadas em andamento.', TENTE_DE_NOVO);
    }
    mesas.set(salaId, mesa);
    mesa.chamadas++;
    try {
      const conta = await ler(salaId);
      const recusa = recusaDaConta(conta);
      if (recusa) return recusar(res, ...recusa);
      const vez = mesa.corpo;
      const enviado = Promise.withResolvers<void>();
      mesa.corpo = vez.then(() => enviado.promise);
      try {
        await vez;
        if (bytesDosCorpos + tamanho > limiteDosCorpos) {
          return recusar(res, 503, 'api_error', 'A plataforma está ocupada.', TENTE_DE_NOVO);
        }
        bytesDosCorpos += tamanho;
        void enviado.promise.then(() => (bytesDosCorpos -= tamanho));
        await chamar(req, res, { salaId, tamanho, modelo: conta!.modelo, cobrada: caminho === MENSAGENS }, mesa, enviado.resolve);
      } finally {
        enviado.resolve();
      }
    } finally {
      if (--mesa.chamadas === 0) mesas.delete(salaId);
    }
  }

  async function chamar(
    req: IncomingMessage, res: ServerResponse,
    { salaId, tamanho, modelo, cobrada }: { salaId: string; tamanho: number; modelo: string; cobrada: boolean },
    mesa: Mesa, aoEnviar: () => void,
  ): Promise<void> {
    const pronto = await interprete.preparar(await lerCorpo(req, tamanho, prazos.corpoMs), modelo);
    if ('motivo' in pronto) return recusar(res, pronto.status, pronto.tipo, pronto.motivo);
    const { entradaMaxima, maiorSaida } = pronto;
    // Lida de novo: enquanto o corpo chegava, outra chamada pode ter gasto o saldo.
    const conta = await ler(salaId);
    const recusa = recusaDaConta(conta);
    if (recusa) return recusar(res, ...recusa);
    if (res.destroyed || encerrando) return void res.destroy();

    // Daqui até a reserva não há espera: duas chamadas não contam com o mesmo saldo.
    const { tetoUsd, gastoUsd, chave } = conta!;
    const reserva = { usd: custoMaximoUsd(modelo, entradaMaxima, maiorSaida) };
    const reservado = [...mesa.reservas].reduce((soma, { usd }) => soma + usd, 0);
    if (cobrada && mesa.reservas.size > 0 && reserva.usd > tetoUsd - gastoUsd - reservado) {
      return recusar(res, 429, 'rate_limit_error', 'O saldo da sala não cobre outra chamada ao mesmo tempo.', TENTE_DE_NOVO);
    }
    if (cobrada) mesa.reservas.add(reserva);
    const chamada = criarChamada(pronto, {
      salaId, chave, cobrada, prazos, aoEnviar, url: destino + req.url, cabecalhos: req.headers,
      gravar: (usd) => livro.somar(salaId, usd),
      // A entrada já está no gasto. O preço da saída pode depender do tamanho dela.
      aoContarEntrada: () => (reserva.usd -= custoMaximoUsd(modelo, entradaMaxima, 0)),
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
    const salaId = conexoes.get(req.socket)!;
    if (encerrando) return recusar(res, 503, 'api_error', 'A plataforma está reiniciando.');
    const chamada = atender(req, res, salaId).catch((erro: unknown) => {
      if (res.destroyed || encerrando) return void res.destroy();
      console.error('Falha no portão da sala %s: %s', salaId, mensagemDe(erro));
      if (res.headersSent) return void res.destroy();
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
    for (const conexao of conexoes.keys()) conexao.destroy();
    interprete.fechar();
  }

  return {
    receber(socket, salaId) {
      const conexao = new UmPedido(socket);
      conexoes.set(conexao, salaId);
      conexao.on('error', () => {}).once('close', () => conexoes.delete(conexao));
      servidor.emit('connection', conexao);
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
      for (const chamada of chamadas) chamada.cancelar('a plataforma está parando', 'provável');
      await comLimite<unknown>(prazoMs / 4, todas, () => undefined);
      await comLimite(prazoMs / 4, () => livro.esvaziar(), () => {
        console.error('Nem todo o gasto das salas pôde ser gravado antes de parar.');
      });
    },
    fechar,
  };
}

/**
 * Uma função comum, que apaga o corpo de `pronto`: suspensa até a resposta terminar, uma `async` guardaria na memória
 * tudo o que passou pelas variáveis dela.
 */
function criarChamada(pronto: Omit<CorpoPronto, 'corpo'> & { corpo?: Uint8Array }, dados: Omit<DadosDaChamada, keyof CorpoPronto>, res: ServerResponse): Chamada {
  const { corpo, ...medidas } = pronto;
  pronto.corpo = undefined;
  return new Chamada({ ...medidas, ...dados, corpo }, res);
}

type RecusaDaConta = [status: number, tipo: string, motivo: string, cabecalhos?: OutgoingHttpHeaders];

function recusaDaConta(conta: ContaDaSala | undefined): RecusaDaConta | undefined {
  if (!conta) return [403, 'permission_error', 'Esta sala foi encerrada.'];
  if (conta.gastoUsd < conta.tetoUsd) return undefined;
  return [402, 'billing_error', 'O limite de uso desta sala foi atingido.', { 'x-portao': 'teto', 'x-should-retry': 'false' }];
}

/** Lança se a conexão cair ou o prazo acabar. O resultado é dono da própria memória. */
async function lerCorpo(req: IncomingMessage, tamanho: number, prazoMs: number): Promise<Uint8Array<ArrayBuffer>> {
  const prazo = setTimeout(() => req.destroy(), prazoMs);
  try {
    const corpo = new Uint8Array(tamanho); // de uma vez: guardar cada pedaço que chega ocuparia muito mais
    let lidos = 0;
    for await (const parte of req as AsyncIterable<Buffer>) {
      corpo.set(parte, lidos);
      lidos += parte.length;
    }
    return corpo;
  } finally {
    clearTimeout(prazo);
  }
}
