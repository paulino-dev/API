import { createHash, timingSafeEqual } from 'node:crypto';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { Socket } from 'node:net';
import type { DesfechoDoPreparo } from './entrega.ts';
import type { Momento } from './imagens.ts';
import { lerPontosDoPedido, LIMITES_DOS_PONTOS } from './pontos.ts';
import type { Anotacao, Evento, OperacaoDePonto, PontosDoPedido } from './protocolo.ts';

/** O que pode vir com um pedido. `autor`: quem o escreveu, se não foi quem abriu a sala. */
export interface ExtrasDoPedido { pontos?: PontosDoPedido; autor?: string }

export interface ConversaDoServico {
  pedir(texto: string, saldoUsd: number, extras?: ExtrasDoPedido): 'aceito' | 'ocupado' | 'teto';
  interromper(): void;
  assinar(desde: number, receber: (evento: Evento) => void): () => void; // entrega antes os guardados com n > desde
}

export interface OpcoesDoServidor {
  anotacoes?: (desde: number) => Anotacao[]; // as primeiras com n > desde
  pontos?: (desde: number) => OperacaoDePonto[]; // só numa sala, como a seguinte; as primeiras com n > desde
  imagem?: (mudanca: number, tela: number, momento: Momento) => Buffer | undefined; // em PNG; `tela`: a posição, a partir de 0
  desfecho?: () => DesfechoDoPreparo | null; // só no preparo: como terminou o último pedido
  limiteDoTexto?: number; // de um pedido, em caracteres
  intervaloDaLinhaVaziaMs?: number;
  aceitarPortao?: (socket: Socket) => void; // cada conexão aberta para levar as chamadas do agente à plataforma
}

export type Rotas = Record<string, { metodo: string; atender(req: IncomingMessage, res: ServerResponse, consulta: URLSearchParams): unknown }>;

export const PORTA_DO_AGENTE = 5190;

const INTERVALO_DA_LINHA_VAZIA_MS = 15_000; // mantém a conexão aberta quando não há eventos
const LIMITE_DO_PENDENTE = 1024 * 1024;
const LIMITE_DO_CORPO = 64 * 1024;
const LIMITE_DO_PEDIDO = 512 * 1024; // com a lista de pontos
const LIMITE_DO_AUTOR = 200;
const LIMITE_DO_TEXTO = 8000; // milhares inteiros, como a mensagem o diz

const RECUSAS = {
  ocupado: [409, 'Já há um pedido em andamento.'],
  teto: [402, 'O limite de uso desta sala foi atingido.'],
} as const;

/** Só a plataforma fala com este HTTP. Quem escolhe o endereço e escuta é quem chama. */
export function criarServidorDoAgente(conversa: ConversaDoServico, token: string, opcoes: OpcoesDoServidor = {}): Server {
  const intervalo = opcoes.intervaloDaLinhaVaziaMs ?? INTERVALO_DA_LINHA_VAZIA_MS;
  const { desfecho, pontos, imagem, limiteDoTexto = LIMITE_DO_TEXTO } = opcoes;
  const rotas: Rotas = {
    ...(desfecho && { '/desfecho': { metodo: 'GET', atender: (_req, res) => entregarJson(res, desfecho()) } }),
    '/eventos': { metodo: 'GET', atender: (_req, res, consulta) => transmitir(res, consulta.get('desde') ?? '0') },
    '/anotacoes': { metodo: 'GET', atender: (_req, res, consulta) => entregarDesde(res, consulta, opcoes.anotacoes ?? (() => [])) },
    ...(pontos && { '/pontos': { metodo: 'GET', atender: (_req, res, consulta) => entregarDesde(res, consulta, pontos) } }),
    ...(imagem && { '/imagens': { metodo: 'GET', atender: (_req, res, consulta) => entregarImagem(res, consulta, imagem) } }),
    '/pedidos': { metodo: 'POST', atender: receberPedido },
    '/interromper': {
      metodo: 'POST',
      atender: (_req, res) => {
        conversa.interromper();
        res.writeHead(204).end();
      },
    },
  };

  async function receberPedido(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const corpo = await lerCorpo(req, LIMITE_DO_PEDIDO);
    if (corpo === undefined) return recusar(res, 413, 'O pedido é grande demais.');
    const { texto, saldoUsd, pontos: lista, autor } = lerCampos(corpo);
    if (typeof texto !== 'string' || !texto.trim() || texto.length > limiteDoTexto) {
      return recusar(res, 400, `Envie um texto de 1 a ${limiteDoTexto / 1000}.000 caracteres.`);
    }
    if (typeof saldoUsd !== 'number' || !Number.isFinite(saldoUsd)) return recusar(res, 400, 'Envie o saldo da sala.');
    const pontosDoPedido = lista === undefined ? undefined : lerPontosDoPedido(lista);
    if (lista !== undefined && !pontosDoPedido) return recusar(res, 400, 'A lista de pontos não tem a forma esperada.');
    if (autor !== undefined && (typeof autor !== 'string' || !autor.trim() || autor.length > LIMITE_DO_AUTOR)) {
      return recusar(res, 400, 'O nome de quem escreveu o pedido é inválido.');
    }
    const resultado = conversa.pedir(texto, saldoUsd, { ...(pontosDoPedido && { pontos: pontosDoPedido }), ...(autor !== undefined && { autor }) });
    if (resultado !== 'aceito') {
      const [status, erro] = RECUSAS[resultado];
      return recusar(res, status, erro);
    }
    res.writeHead(202).end();
  }

  function entregarDesde(res: ServerResponse, consulta: URLSearchParams, ler: (desde: number) => unknown[]): void {
    const desde = consulta.get('desde') ?? '0';
    if (!eNumeroDeOrdem(desde)) return recusar(res, 400, DESDE_INVALIDO);
    entregarJson(res, ler(Number(desde)));
  }

  function entregarImagem(res: ServerResponse, consulta: URLSearchParams, ler: NonNullable<typeof imagem>): void {
    const [mudanca = '', tela = '', momento] = ['mudanca', 'tela', 'momento'].map((nome) => consulta.get(nome) ?? '');
    const certa = eNumeroDeOrdem(mudanca) && Number(mudanca) > 0 && eNumeroDeOrdem(tela) && Number(tela) < LIMITES_DOS_PONTOS.telas;
    if (!certa || (momento !== 'antes' && momento !== 'depois')) {
      return recusar(res, 400, 'Informe `mudanca`, a partir de 1, `tela`, a posição dela a partir de 0, e `momento`, "antes" ou "depois".');
    }
    const png = ler(Number(mudanca), Number(tela), momento);
    if (!png) return recusar(res, 404, 'Não há essa imagem.');
    res.writeHead(200, { 'content-type': 'image/png', 'content-length': png.length, 'cache-control': 'no-store' }).end(png);
  }

  function entregarJson(res: ServerResponse, dados: unknown): void {
    res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
    res.end(JSON.stringify(dados));
  }

  /** Um evento por linha, até o cliente sair. */
  function transmitir(res: ServerResponse, desde: string): void {
    if (!eNumeroDeOrdem(desde)) return recusar(res, 400, DESDE_INVALIDO);
    res.writeHead(200, { 'content-type': 'application/x-ndjson', 'cache-control': 'no-store' });
    res.flushHeaders();

    // A reposição sai de uma vez e pode passar do limite. Ela não conta como atraso: se contasse, um histórico
    // grande derrubaria até quem lê em dia, a cada reconexão.
    let repondo = true;
    let folga = 0;
    const enviar = (linha: string) => {
      if (res.destroyed) return;
      // Quem não acompanha é desligado; a plataforma reconecta com o último `n`.
      if (!repondo && res.writableLength > folga + LIMITE_DO_PENDENTE) return void res.destroy();
      res.write(linha);
    };
    res.on('drain', () => (folga = 0));

    const cancelar = conversa.assinar(Number(desde), (evento) => enviar(`${JSON.stringify(evento)}\n`));
    repondo = false;
    folga = res.writableLength;

    const temporizador = setInterval(() => enviar('\n'), intervalo).unref();
    res.on('close', () => {
      clearInterval(temporizador);
      cancelar();
    });
  }

  const autorizado = conferirToken(token);
  const servidor = criarServidorComRotas(token, rotas);
  servidor.on('upgrade', (req, socket: Socket) => {
    socket.on('error', () => {});
    const fechar = (status: string) => socket.end(`HTTP/1.1 ${status}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
    if (!autorizado(req)) return fechar('401 Unauthorized');
    if (req.url !== '/portao' || req.headers.upgrade !== 'portao' || !opcoes.aceitarPortao) return fechar('404 Not Found');
    socket.write('HTTP/1.1 101 Switching Protocols\r\nConnection: Upgrade\r\nUpgrade: portao\r\n\r\n');
    opcoes.aceitarPortao(socket);
  });
  return servidor;
}

function conferirToken(token: string): (req: IncomingMessage) => boolean {
  // Os resumos têm sempre o mesmo tamanho, o que a comparação em tempo constante exige.
  const resumir = (valor: string) => createHash('sha256').update(valor).digest();
  const esperado = resumir(`Bearer ${token}`);
  return (req) => timingSafeEqual(resumir(req.headers.authorization ?? ''), esperado);
}

/** `/saude` e as rotas dadas, todas só para quem tem o token. */
export function criarServidorComRotas(token: string, rotas: Rotas): Server {
  const autorizado = conferirToken(token);
  const todas: Rotas = { '/saude': { metodo: 'GET', atender: (_req, res) => res.writeHead(200).end() }, ...rotas };

  async function atender(req: IncomingMessage, res: ServerResponse): Promise<void> {
    if (!autorizado(req)) {
      return recusar(res, 401, 'Não autorizado.', { 'www-authenticate': 'Bearer' });
    }
    const [caminho = '', ...consulta] = (req.url ?? '').split('?');
    const rota = todas[caminho];
    if (!rota) return recusar(res, 404, 'Rota desconhecida.');
    if (req.method !== rota.metodo) return recusar(res, 405, 'Método não permitido.', { allow: rota.metodo });
    await rota.atender(req, res, new URLSearchParams(consulta.join('?')));
  }

  return createServer((req, res) => {
    atender(req, res).catch((erro: unknown) => {
      // Cliente que desistiu no meio do envio não é falha do serviço.
      if (req.destroyed && !req.complete) return;
      console.error('Falha no serviço do agente:', erro);
      if (res.headersSent) res.destroy();
      else recusar(res, 500, 'Falha no serviço do agente.');
    });
  });
}

const DESDE_INVALIDO = '`desde` deve ser um número inteiro, a partir de 0.';
const eNumeroDeOrdem = (valor: string) => /^\d+$/.test(valor) && Number.isSafeInteger(Number(valor));

export function recusar(res: ServerResponse, status: number, erro: string, cabecalhos: Record<string, string> = {}): void {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', ...cabecalhos });
  res.end(JSON.stringify({ erro }));
}

/** Devolve `undefined` se passar do limite; lê até o fim mesmo assim, para o cliente receber a resposta. */
export async function lerCorpo(req: IncomingMessage, limite = LIMITE_DO_CORPO): Promise<string | undefined> {
  const partes: Buffer[] = [];
  let tamanho = 0;
  for await (const parte of req as AsyncIterable<Buffer>) {
    tamanho += parte.length;
    if (tamanho <= limite) partes.push(parte);
  }
  return tamanho > limite ? undefined : Buffer.concat(partes).toString();
}

export function lerCampos(corpo: string): Record<string, unknown> {
  try {
    return (JSON.parse(corpo) as Record<string, unknown> | null) ?? {};
  } catch {
    return {};
  }
}
