import { request, type ClientRequest, type IncomingMessage, type ServerResponse } from 'node:http';
import { connect, type Socket } from 'node:net';
import { PassThrough, pipeline, type Duplex } from 'node:stream';
import { portaDe } from '../../agente/src/rotas.ts';
import type { Endereco } from '../salas/gerente.js';
import { SALA_DESLIGADA } from '../salas/salas.js';
import { COOKIE_DA_SESSAO } from '../usuarios/sessoes.js';
import { injetarScript, TAG_DO_PREVIEW } from './injecao.js';

export interface Proxy {
  tratarRequisicao(req: IncomingMessage, res: ServerResponse): Promise<void>;
  tratarUpgrade(req: IncomingMessage, socket: Duplex, cabeca: Buffer): Promise<void>;
}

/** A sala que existe, mas cuja aplicação não está no ar. */
type Parada = 'pausada' | 'desligada';

/** Nomes e valores alternados, como em `rawHeaders`: mantém separados os cabeçalhos repetidos. */
type Cabecalhos = string[];

/** Uma VM parada pode não recusar a conexão, só não responder. */
const PRAZO_DE_CONEXAO_MS = 5_000;

/** A injeção precisa da página inteira na memória; uma maior que isto segue sem a tag. */
const LIMITE_DA_INJECAO = 10 * 1024 * 1024;

// `data-plataforma-espera` diz ao preview.js que a aplicação estava fora do ar quando a página foi servida.
export const PAGINA_DE_ESPERA = `<!DOCTYPE html>
<html lang="pt-BR" data-plataforma-espera>
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Aplicando alteração…</title>
<style>
body { margin: 0; min-height: 100vh; display: grid; place-items: center; font: 1.125rem system-ui, sans-serif; color: #444; background: #fafafa; }
</style>
${TAG_DO_PREVIEW}
</head>
<body><p role="status">Aplicando alteração…</p></body>
</html>
`;

const CONTINUAR = `<p id="estado" role="status">Sala pausada por falta de uso.</p>
<button type="button" id="continuar">Continuar</button>
<p id="erro" role="alert"></p>`;
const encerrar = (salaId: string) => `<p role="status">${SALA_DESLIGADA}</p>
<a href="/_plataforma/sala.html?sala=${salaId}" target="_top">Ir para a sala</a>`;

/** Toma o lugar da aplicação. O id entra no HTML: só pode ser o de uma sala que existe. */
const paginaDaParada = (salaId: string, estado: Parada) => `<!DOCTYPE html>
<html lang="pt-BR">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="light dark">
<title>Sala ${estado}</title>
<style>
body { margin: 0; padding: 1.5rem; min-height: 100vh; box-sizing: border-box; display: grid; place-content: center; justify-items: center; gap: 1rem; font: 1.125rem/1.5 system-ui, sans-serif; text-align: center; }
p { margin: 0; }
button, a { min-height: 44px; padding: 0.5rem 1.5rem; font: inherit; font-weight: 600; color: #fff; background: #1f3a5f; border: 1px solid #7b8594; border-radius: 8px; cursor: pointer; }
a { box-sizing: border-box; text-decoration: none; }
button:disabled { opacity: 0.6; cursor: default; }
</style>
</head>
<body data-sala="${salaId}" data-estado="${estado}">
${estado === 'pausada' ? CONTINUAR : encerrar(salaId)}
<script type="module" src="/_plataforma/pausada.js"></script>
</body>
</html>
`;

/**
 * Repassa requisições e WebSockets à aplicação da sala `salaId`. `resolverDestino` devolve `undefined` quando não há
 * sala ativa, e 'pausada' ou 'desligada' quando ela está assim; se rejeitar, o cliente é atendido como se a aplicação estivesse fora do ar.
 */
export function criarProxy(
  resolverDestino: (req: IncomingMessage) => Promise<Endereco | Parada | undefined>, salaId?: string,
): Proxy {
  return {
    async tratarRequisicao(req, res) {
      try {
        const destino = await resolverDestino(req);
        if (!destino) return responderSemSala(req, res);
        if (typeof destino === 'string') return responderParada(req, res, salaId!, destino);
        const conexao = await conectar(destino, req.url!);
        if (res.destroyed) conexao.destroy();
        else repassarRequisicao(req, res, conexao, salaId);
      } catch {
        responderForaDoAr(req, res);
      }
    },

    async tratarUpgrade(req, socket, cabeca) {
      socket.on('error', ignorar);
      try {
        const destino = await resolverDestino(req);
        if (!destino) return recusarUpgrade(socket, '404 Not Found');
        if (typeof destino === 'string') return recusarUpgrade(socket, '503 Service Unavailable');
        const conexao = await conectar(destino, req.url!);
        if (socket.destroyed) conexao.destroy();
        else repassarUpgrade(req, socket, cabeca, conexao);
      } catch {
        recusarUpgrade(socket, '502 Bad Gateway');
      }
    },
  };
}

/** O fim de cada conexão é tratado pelo evento 'close'; sem ouvinte, 'error' derrubaria o processo. */
function ignorar(): void {}

/**
 * O pedido escolhe, pelo caminho, entre as portas que a receita declarou, e nunca a máquina, que é a VM da sala.
 * O prazo vale só para conectar: depois disso a aplicação demora o quanto precisar.
 */
function conectar({ host, porta, apoio }: Endereco, caminho: string): Promise<Socket> {
  return new Promise((resolve, reject) => {
    const conexao = connect({ host, port: portaDe(caminho, porta, apoio), noDelay: true });
    const prazo = setTimeout(() => conexao.destroy(), PRAZO_DE_CONEXAO_MS);
    conexao.on('error', ignorar);
    conexao.once('connect', () => {
      clearTimeout(prazo);
      resolve(conexao);
    });
    conexao.once('close', () => {
      clearTimeout(prazo);
      reject(new Error('A aplicação da sala não aceitou a conexão.'));
    });
  });
}

function pedirAplicacao(req: IncomingMessage, headers: Cabecalhos, conexao: Socket): ClientRequest {
  try {
    return request({ createConnection: () => conexao, method: req.method, path: req.url, headers });
  } catch (erro) {
    conexao.destroy();
    throw erro;
  }
}

function repassarRequisicao(req: IncomingMessage, res: ServerResponse, conexao: Socket, salaId?: string): void {
  const pedido = pedirAplicacao(req, [...cabecalhosDoPedido(req), ...tamanhoDoCorpo(req)], conexao);
  let respondeu = false;
  pedido.on('error', ignorar);
  pedido.on('response', (resposta) => {
    respondeu = true;
    void repassarResposta(req, res, resposta, salaId);
  });
  pedido.on('close', () => {
    if (!respondeu) responderForaDoAr(req, res);
  });
  // Resposta concluída ou cliente desconectado: nos dois casos o pedido à aplicação acabou.
  res.on('close', () => {
    pedido.destroy();
    // Consome o que restar do corpo, para a conexão do cliente servir ao próximo pedido.
    req.unpipe(pedido);
    req.resume();
  });
  req.pipe(pedido);
}

/**
 * Nunca rejeita. O código da sala não é confiável, e o cliente HTTP do Node aceita respostas que
 * `writeHead` recusa: a que não puder ser repassada conta como aplicação fora do ar.
 */
async function repassarResposta(
  req: IncomingMessage, res: ServerResponse, resposta: IncomingMessage, salaId?: string,
): Promise<void> {
  try {
    const status = resposta.statusCode!;
    const cabecalhos = cabecalhosDaResposta(resposta);
    const injeta = aceitaInjecao(req, resposta);
    if (!injeta && copiaAtual(req, resposta)) {
      resposta.resume(); // o corpo não interessa, e a conexão precisa terminar
      res.writeHead(304, sem(cabecalhos, ['content-length', 'content-encoding']));
      res.end();
      return;
    }
    const lido = injeta ? await lerAteOLimite(resposta) : Buffer.alloc(0);
    if (!injeta || lido.length > LIMITE_DA_INJECAO) {
      res.writeHead(status, resposta.statusMessage, cabecalhos);
      res.flushHeaders();
      if (lido.length > 0) res.write(lido);
      pipeline(resposta, res, ignorar); // queda de um lado encerra o outro
      return;
    }
    // latin1 leva cada byte a um caractere e de volta, qualquer que seja o charset da página.
    const original = lido.toString('latin1');
    const corpo = Buffer.from(injetarScript(original, salaId), 'latin1');
    // Os validadores são do corpo sem a tag: com eles, o navegador poderia receber 304 para outro conteúdo.
    const mantidos = sem(cabecalhos, ['content-length', 'etag', 'last-modified']);
    res.writeHead(status, resposta.statusMessage, [...mantidos, 'Content-Length', String(corpo.length)]);
    res.end(corpo);
  } catch {
    resposta.destroy();
    responderForaDoAr(req, res);
  }
}

/** A comparação que a aplicação deixou de fazer: ver `cabecalhosDoPedido`. */
function copiaAtual(req: IncomingMessage, resposta: IncomingMessage): boolean {
  const { etag } = resposta.headers;
  if (!etag || resposta.statusCode !== 200 || !eLeitura(req)) return false;
  const semFraco = (valor: string) => valor.trim().replace(/^W\//, '');
  return (req.headers['if-none-match'] ?? '').split(',').some((guardado) => semFraco(guardado) === semFraco(etag));
}

function eLeitura({ method }: IncomingMessage): boolean {
  return method === 'GET' || method === 'HEAD';
}

/** O corpo inteiro ou, se passar do limite, só o começo: o resto continua por ler em `resposta`. */
async function lerAteOLimite(resposta: IncomingMessage): Promise<Buffer> {
  resposta.on('error', ignorar); // a queda entre esta leitura e o repasse
  const blocos: Buffer[] = [];
  let tamanho = 0;
  for await (const bloco of resposta.iterator({ destroyOnReturn: false }) as AsyncIterable<Buffer>) {
    blocos.push(bloco);
    tamanho += bloco.length;
    if (tamanho > LIMITE_DA_INJECAO) break;
  }
  return Buffer.concat(blocos);
}

function aceitaInjecao(req: IncomingMessage, resposta: IncomingMessage): boolean {
  const {
    'content-type': tipo = '', 'content-encoding': codificacao = 'identity', 'content-disposition': disposicao = '',
  } = resposta.headers;
  return (
    req.method !== 'HEAD' &&
    ![204, 206, 304].includes(resposta.statusCode!) && // sem corpo ou, no 206, só um trecho dele
    /^\s*text\/html\s*(;|$)/i.test(tipo) &&
    !/^\s*attachment\s*(;|$)/i.test(disposicao) && // arquivo para baixar, não página
    codificacao.trim().toLowerCase() === 'identity'
  );
}

function repassarUpgrade(req: IncomingMessage, socket: Duplex, cabeca: Buffer, conexao: Socket): void {
  const protocolo = ['Connection', 'Upgrade', 'Upgrade', req.headers.upgrade ?? 'websocket'];
  const pedido = pedirAplicacao(req, [...sem(cabecalhosDoPedido(req), ['content-length']), ...protocolo], conexao);
  let respondeu = false;
  // Lê o cliente desde já: um socket parado não avisa que o outro lado se foi. O que chegar antes
  // da resposta (a começar por `cabeca`) espera em `entrada`.
  const entrada = new PassThrough();
  entrada.write(cabeca);
  pipeline(socket, entrada, () => {
    if (!respondeu) socket.destroy();
  });
  pedido.on('error', ignorar);
  pedido.on('upgrade', (resposta, _conexao, inicio) => {
    respondeu = true;
    const aceite = ['Connection', 'Upgrade', 'Upgrade', resposta.headers.upgrade ?? 'websocket'];
    socket.write(inicioDaResposta(resposta, [...cabecalhosDaResposta(resposta), ...aceite]), 'latin1');
    socket.write(inicio);
    const encerrar = () => {
      socket.destroy();
      conexao.destroy();
    };
    pipeline(entrada, conexao, encerrar);
    pipeline(conexao, socket, encerrar);
  });
  // Recusa: a conexão termina com a resposta. Se continuasse aberta, os próximos pedidos do cliente
  // iriam direto à aplicação, sem passar pelas regras do proxy.
  pedido.on('response', (resposta) => {
    respondeu = true;
    const cabecalhos = [...cabecalhosDaResposta(resposta), 'Connection', 'close'];
    socket.write(inicioDaResposta(resposta, cabecalhos), 'latin1');
    pipeline(resposta, socket, () => socket.destroy());
  });
  pedido.on('close', () => {
    if (!respondeu) recusarUpgrade(socket, '502 Bad Gateway');
  });
  socket.on('close', () => conexao.destroy());
  pedido.end();
}

function inicioDaResposta(resposta: IncomingMessage, cabecalhos: Cabecalhos): string {
  const linhas = [`HTTP/1.1 ${resposta.statusCode} ${resposta.statusMessage}`];
  for (let i = 0; i < cabecalhos.length; i += 2) linhas.push(`${cabecalhos[i]}: ${cabecalhos[i + 1]}`);
  return `${linhas.join('\r\n')}\r\n\r\n`;
}

function recusarUpgrade(socket: Duplex, status: string): void {
  if (socket.destroyed) return;
  socket.end(`HTTP/1.1 ${status}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`, () => socket.destroy());
}

function responderForaDoAr(req: IncomingMessage, res: ServerResponse): void {
  if (res.destroyed) return;
  if (res.headersSent) {
    res.destroy();
  } else if (aceitaHtml(req)) {
    responderPagina(res, PAGINA_DE_ESPERA);
  } else {
    res.writeHead(502, 'Bad Gateway', { 'Content-Length': 0 });
    res.end();
  }
}

function responderParada(req: IncomingMessage, res: ServerResponse, salaId: string, estado: Parada): void {
  if (res.destroyed) return;
  if (aceitaHtml(req)) responderPagina(res, paginaDaParada(salaId, estado));
  else res.writeHead(503, { 'Content-Length': 0 }).end();
}

function responderPagina(res: ServerResponse, pagina: string): void {
  // O motivo vai explícito: um `writeHead` recusado antes deixa o texto inválido em `res`.
  res.writeHead(503, 'Service Unavailable', {
    'Content-Type': 'text/html; charset=utf-8',
    'Content-Length': Buffer.byteLength(pagina),
    'Cache-Control': 'no-store',
  });
  res.end(pagina);
}

function responderSemSala(req: IncomingMessage, res: ServerResponse): void {
  if (aceitaHtml(req)) res.writeHead(302, { Location: '/_plataforma/', 'Content-Length': 0 });
  else res.writeHead(404, { 'Content-Length': 0 });
  res.end();
}

export function aceitaHtml(req: IncomingMessage): boolean {
  return /text\/html/i.test(req.headers.accept ?? '');
}

function cabecalhosDoPedido(req: IncomingMessage): Cabecalhos {
  const { host = 'localhost', 'x-forwarded-for': origem, 'x-forwarded-proto': protocolo, 'x-forwarded-host': hostPublico } = req.headers;
  // `expect` fica de fora porque o servidor da plataforma já respondeu o 100-continue. A validação do cache, porque
  // o ASP.NET em desenvolvimento a compara com o arquivo da compilação: diria "não mudou" de um CSS que mudou.
  const mantidos = sem(semCredenciaisDaPlataforma(semCabecalhosDeConexao(req)), [
    'host', 'accept-encoding', 'expect', 'x-forwarded-for', 'x-forwarded-proto', 'x-forwarded-host',
    ...(eLeitura(req) ? ['if-none-match', 'if-modified-since'] : []),
  ]);
  return [
    'Host', host,
    ...mantidos,
    'Accept-Encoding', 'identity',
    'X-Forwarded-For', [origem, req.socket.remoteAddress].filter(Boolean).join(', '),
    'X-Forwarded-Proto', String(protocolo ?? 'http'),
    'X-Forwarded-Host', String(hostPublico ?? host),
  ];
}

/**
 * O que dá acesso à plataforma não chega ao código da sala, que não é confiável: o cookie da sessão e o Basic, que o
 * navegador de quem entrou antes de haver sessão ainda manda sozinho, com uma senha que pode ser a de hoje.
 */
function semCredenciaisDaPlataforma(cabecalhos: Cabecalhos): Cabecalhos {
  const mantidos: Cabecalhos = [];
  for (let i = 0; i < cabecalhos.length; i += 2) {
    const [nome, valor] = [cabecalhos[i]!, cabecalhos[i + 1]!];
    if (nome.toLowerCase() === 'authorization' && /^\s*basic(\s|$)/i.test(valor)) continue;
    if (nome.toLowerCase() !== 'cookie' || !valor.includes(COOKIE_DA_SESSAO)) {
      mantidos.push(nome, valor);
      continue;
    }
    const cookies = valor.split(';').filter((cookie) => cookie.split('=')[0]!.trim() !== COOKIE_DA_SESSAO);
    if (cookies.length > 0) mantidos.push(nome, cookies.join(';').trimStart());
  }
  return mantidos;
}

// Num cookie sem nome ("=valor"), o navegador guarda o valor e o devolve sozinho: "=nome=valor" volta como "nome=valor".
const COOKIE_IMITADO = new RegExp(`^[\\s=]*${COOKIE_DA_SESSAO}\\s*(=|;|$)`);

/** A aplicação não pode trocar a sessão de quem a está vendo. */
function cabecalhosDaResposta(resposta: IncomingMessage): Cabecalhos {
  const cabecalhos = semCabecalhosDeConexao(resposta);
  const mantidos: Cabecalhos = [];
  for (let i = 0; i < cabecalhos.length; i += 2) {
    if (cabecalhos[i]!.toLowerCase() === 'set-cookie' && COOKIE_IMITADO.test(cabecalhos[i + 1]!)) continue;
    mantidos.push(cabecalhos[i]!, cabecalhos[i + 1]!);
  }
  return mantidos;
}

/** `transfer-encoding` vale só para um trecho; o corpo em blocos precisa ser declarado de novo. */
function tamanhoDoCorpo(req: IncomingMessage): Cabecalhos {
  if (req.headers['transfer-encoding'] !== undefined) return ['Transfer-Encoding', 'chunked'];
  // Sem isto, o Node mandaria em blocos o corpo vazio de um POST.
  const semCorpo = req.headers['content-length'] === undefined;
  return semCorpo && ['POST', 'PUT', 'PATCH'].includes(req.method!) ? ['Content-Length', '0'] : [];
}

/** Tira os cabeçalhos que valem só para um trecho da conexão, inclusive os citados em `connection`. */
function semCabecalhosDeConexao(mensagem: IncomingMessage): Cabecalhos {
  const citados = (mensagem.headers.connection ?? '')
    .split(',')
    .map((nome) => nome.trim().toLowerCase())
    .filter((nome) => nome !== 'content-length'); // delimita o corpo, não a conexão
  const nomes = ['connection', 'keep-alive', 'te', 'trailer', 'transfer-encoding', 'upgrade', ...citados];
  return sem(mensagem.rawHeaders, nomes, 'proxy-');
}

function sem(cabecalhos: Cabecalhos, nomes: string[], prefixo?: string): Cabecalhos {
  const mantidos: Cabecalhos = [];
  for (let i = 0; i < cabecalhos.length; i += 2) {
    const nome = cabecalhos[i]!.toLowerCase();
    if (nomes.includes(nome) || (prefixo && nome.startsWith(prefixo))) continue;
    mantidos.push(cabecalhos[i]!, cabecalhos[i + 1]!);
  }
  return mantidos;
}
