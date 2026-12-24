import { createHash, timingSafeEqual } from 'node:crypto';
import { readFile, realpath, stat } from 'node:fs/promises';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { extname, join, sep } from 'node:path';
import type { Duplex } from 'node:stream';
import type { Configuracao } from './config.js';
import { criarProxy } from './proxy/proxy.js';
import { ErroDeSalaExistente, type Endereco, type GerenteDeSalas, type Sala } from './salas/gerente.js';

export interface DependenciasDoServidor {
  configuracao: Configuracao;
  gerente: GerenteDeSalas;
  verificarProntidao: (endereco: Endereco, caminho: string) => Promise<number | undefined>; // status HTTP
  caminhoDeProntidao: string;
  statusDeProntidao: number;
  pastaPublica: string;
  prazoDaConsultaMs?: number; // das consultas ao Incus: a do endereço da sala e a do GET da sala
}

const PREFIXO = '/_plataforma/';
const PAGINA_INICIAL = 'sala.html';
const DESAFIO = 'Basic realm="API"';

const VALIDADE_DO_DESTINO_MS = 1000;
const PRAZO_DA_CONSULTA_MS = 10_000;
const LIMITE_DA_SAUDE_MS = 1000;

const TIPOS: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml; charset=utf-8',
};

type Metodos = Record<string, () => Promise<void>>;

/** Tudo exige o login. O que está sob `/_plataforma/` é daqui; o resto é da aplicação da sala ativa. */
export function criarServidor(d: DependenciasDoServidor): Server {
  const { gerente, configuracao } = d;
  const autorizado = criarVerificadorDeLogin(configuracao.usuario, configuracao.senha);
  // A memória é uma só porque a sala ativa é a mesma para todos; com uma sala por sessão, será uma por sala.
  const destino = memorizar(VALIDADE_DO_DESTINO_MS, consultarDestino);
  const proxy = criarProxy(destino.obter);

  // Recebe a requisição porque a escolha passará a depender da sessão; por ora, só existe uma sala.
  async function escolherSalaAtiva(_req: IncomingMessage): Promise<Sala | undefined> {
    const salas = await gerente.listar();
    return salas.find((sala) => sala.estado !== 'falhou') ?? salas[0];
  }

  // Sem o prazo, uma consulta presa prenderia todos os pedidos que a compartilham.
  async function consultarDestino(req: IncomingMessage): Promise<Endereco | undefined> {
    const prazoMs = d.prazoDaConsultaMs ?? PRAZO_DA_CONSULTA_MS;
    try {
      return await comLimite(
        prazoMs,
        async () => {
          const sala = await escolherSalaAtiva(req);
          return sala?.estado === 'pronta' ? gerente.endereco(sala.id) : undefined;
        },
        () => { throw new Error(`a consulta não terminou em ${prazoMs} ms`); },
      );
    } catch (erro) {
      // O proxy trata a falha como aplicação fora do ar, sem registrá-la.
      const mensagem = erro instanceof Error ? erro.message : String(erro);
      console.error('Falha ao consultar o destino da sala: %s', mensagem.replace(/\s+/g, ' '));
      throw erro;
    }
  }

  const paraTela = (sala: Sala) => ({ ...sala, projetoNome: configuracao.projeto.nome });

  // O descarte no fim alcança as consultas feitas enquanto a operação ainda mudava a sala.
  async function mudandoASala<T>(operacao: () => Promise<T>): Promise<T> {
    destino.descartar();
    try {
      return await operacao();
    } finally {
      destino.descartar();
    }
  }

  async function aplicacaoPronta(req: IncomingMessage): Promise<boolean> {
    const status = await comLimite(
      LIMITE_DA_SAUDE_MS,
      async () => {
        const endereco = await destino.obter(req);
        if (!endereco) return undefined;
        try {
          return await d.verificarProntidao(endereco, d.caminhoDeProntidao);
        } catch {
          return undefined;
        }
      },
      () => undefined,
    );
    return status === d.statusDeProntidao;
  }

  function rotasDaApi(req: IncomingMessage, res: ServerResponse): Record<string, Metodos> {
    return {
      'api/sala': {
        async GET() {
          const prazoMs = d.prazoDaConsultaMs ?? PRAZO_DA_CONSULTA_MS;
          const consulta = await comLimite(
            prazoMs,
            async () => ({ sala: await escolherSalaAtiva(req) }),
            () => undefined,
          );
          if (!consulta) {
            console.error('Falha ao consultar a sala: a consulta não terminou em %d ms', prazoMs);
            return responderJson(res, 503, { erro: 'A consulta da sala demorou demais. Tente de novo em instantes.' });
          }
          responderJson(res, 200, consulta.sala ? paraTela(consulta.sala) : null);
        },
        async POST() {
          try {
            responderJson(res, 202, paraTela(await mudandoASala(() => gerente.criar())));
          } catch (erro) {
            if (!(erro instanceof ErroDeSalaExistente)) throw erro;
            responderJson(res, 409, { erro: erro.message });
          }
        },
        async DELETE() {
          await mudandoASala(async () => {
            const sala = await escolherSalaAtiva(req);
            if (sala) await gerente.destruir(sala.id);
          });
          res.writeHead(204).end();
        },
      },
      'api/sala/saude': {
        async GET() {
          responderJson(res, 200, { pronta: await aplicacaoPronta(req) });
        },
      },
    };
  }

  async function atenderPlataforma(req: IncomingMessage, res: ServerResponse, recurso: string): Promise<void> {
    const rotas = rotasDaApi(req, res);
    const metodos = Object.hasOwn(rotas, recurso) ? rotas[recurso] : await rotaDoArquivo(d.pastaPublica, recurso, res);
    if (!metodos) return responderJson(res, 404, { erro: 'Não encontrado.' });

    // Em HEAD, o próprio Node deixa o corpo de fora.
    const metodo = req.method === 'HEAD' ? 'GET' : req.method!;
    if (Object.hasOwn(metodos, metodo)) {
      if (metodo !== 'GET' && veioDeOutraOrigem(req)) {
        return responderJson(res, 403, { erro: 'Pedido recusado: veio de outro site.' });
      }
      return metodos[metodo]!();
    }
    const aceitos = Object.keys(metodos).flatMap((nome) => (nome === 'GET' ? ['GET', 'HEAD'] : [nome]));
    responderJson(res, 405, { erro: 'Método não permitido.' }, { Allow: aceitos.join(', ') });
  }

  async function atender(req: IncomingMessage, res: ServerResponse): Promise<void> {
    try {
      if (!autorizado(req)) {
        return responderJson(res, 401, { erro: 'Informe usuário e senha.' }, { 'WWW-Authenticate': DESAFIO });
      }
      const caminho = tirarOrigem(req.url!);
      if (caminho.startsWith(PREFIXO)) {
        return await atenderPlataforma(req, res, caminho.slice(PREFIXO.length).replace(/[?#].*$/s, ''));
      }
      req.url = caminho;
      await proxy.tratarRequisicao(req, res);
    } catch (erro) {
      console.error('Falha ao atender %s %s:', req.method, req.url, erro);
      if (res.headersSent) res.destroy();
      else responderJson(res, 500, { erro: 'Erro interno da plataforma. Tente de novo em instantes.' });
    }
  }

  async function atenderUpgrade(req: IncomingMessage, socket: Duplex, cabeca: Buffer): Promise<void> {
    socket.on('error', () => {}); // sem ouvinte, a queda do cliente derrubaria o processo
    try {
      if (!autorizado(req)) return recusarUpgrade(socket, '401 Unauthorized', `WWW-Authenticate: ${DESAFIO}\r\n`);
      const caminho = tirarOrigem(req.url!);
      if (caminho.startsWith(PREFIXO)) return recusarUpgrade(socket, '404 Not Found');
      req.url = caminho;
      await proxy.tratarUpgrade(req, socket, cabeca);
    } catch (erro) {
      console.error('Falha no upgrade de %s:', req.url, erro);
      socket.destroy();
    }
  }

  const servidor = createServer((req, res) => void atender(req, res));
  servidor.on('upgrade', (req, socket, cabeca) => void atenderUpgrade(req, socket, cabeca));
  return servidor;
}

/** Compara hashes porque `timingSafeEqual` exige tamanhos iguais, e o tamanho também é segredo. */
function criarVerificadorDeLogin(usuario: string, senha: string): (req: IncomingMessage) => boolean {
  const hash = (dados: string | Buffer) => createHash('sha256').update(dados).digest();
  // O par inteiro é comparado de uma vez: não é preciso separá-lo, e a senha pode ter dois-pontos.
  const esperado = hash(`${usuario}:${senha}`);
  return (req) => {
    const [, base64] = /^Basic +([a-z\d+/]+={0,2})$/i.exec(req.headers.authorization ?? '') ?? [];
    return base64 !== undefined && timingSafeEqual(hash(Buffer.from(base64, 'base64')), esperado);
  };
}

/**
 * O navegador reenvia o login guardado também nos pedidos que outro site dispara. Quem não manda
 * nenhum dos dois cabeçalhos não é navegador e precisou informar o login.
 */
function veioDeOutraOrigem({ headers }: IncomingMessage): boolean {
  const relacao = headers['sec-fetch-site'];
  if (relacao !== undefined) return relacao !== 'same-origin';
  if (headers.origin === undefined) return false;
  try {
    const origem = new URL(headers.origin);
    // Atrás do túnel, o domínio público vem em X-Forwarded-Host. O protocolo iguala as portas padrão.
    const daqui = new URL(`${origem.protocol}//${headers['x-forwarded-host'] ?? headers.host}`);
    return origem.host !== daqui.host;
  } catch {
    return true; // `Origin: null` ou malformado
  }
}

/** `http://host/caminho` vira `/caminho`. Nada mais é normalizado: `..` e `%2e` ficam como vieram. */
function tirarOrigem(url: string): string {
  const caminho = url.replace(/^[a-z][a-z\d+.-]*:\/\/[^/?#]*/i, '');
  return caminho === url || caminho.startsWith('/') ? caminho : `/${caminho}`;
}

async function rotaDoArquivo(pasta: string, recurso: string, res: ServerResponse): Promise<Metodos | undefined> {
  const arquivo = await localizarArquivo(pasta, recurso || PAGINA_INICIAL);
  if (!arquivo) return undefined;
  return {
    async GET() {
      const conteudo = await readFile(arquivo);
      res.writeHead(200, {
        'Content-Type': TIPOS[extname(arquivo)] ?? 'application/octet-stream',
        'Content-Length': conteudo.length,
        'Cache-Control': 'no-cache',
      });
      res.end(conteudo);
    },
  };
}

/** Caminho real de um arquivo regular dentro da pasta, ou `undefined`. */
async function localizarArquivo(pasta: string, recurso: string): Promise<string | undefined> {
  try {
    const partes = recurso.split('/').map(decodeURIComponent);
    if (partes.some((parte) => ['', '.', '..'].includes(parte) || /[/\\\0]/.test(parte))) return undefined;
    const arquivo = await realpath(join(pasta, ...partes));
    const dentroDaPasta = arquivo.startsWith((await realpath(pasta)) + sep); // um link pode levar para fora
    return dentroDaPasta && (await stat(arquivo)).isFile() ? arquivo : undefined;
  } catch {
    return undefined; // não existe, ou o percent-encoding é inválido
  }
}

/**
 * Guarda o resultado por `validadeMs` e compartilha a consulta em andamento. Cada consulta só altera o
 * próprio registro: uma que termine depois do descarte não volta a valer.
 */
function memorizar<A, T>(validadeMs: number, consultar: (argumento: A) => Promise<T>) {
  let atual: { consulta: Promise<T>; venceEm: number } | undefined;
  return {
    obter(argumento: A): Promise<T> {
      if (atual && performance.now() < atual.venceEm) return atual.consulta;
      const nova = { consulta: consultar(argumento), venceEm: Infinity };
      atual = nova;
      nova.consulta.then(
        () => { nova.venceEm = performance.now() + validadeMs; },
        () => { nova.venceEm = 0; },
      );
      return nova.consulta;
    },
    descartar(): void {
      atual = undefined;
    },
  };
}

/** Resultado da tarefa ou, se ela não terminar no limite, o de `aoVencer`. */
async function comLimite<T>(limiteMs: number, tarefa: () => Promise<T>, aoVencer: () => T): Promise<T> {
  let prazo: NodeJS.Timeout | undefined;
  const limite = new Promise<void>((resolver) => {
    prazo = setTimeout(resolver, limiteMs);
  });
  try {
    return await Promise.race([tarefa(), limite.then(aoVencer)]);
  } finally {
    clearTimeout(prazo);
  }
}

function responderJson(res: ServerResponse, status: number, dados: unknown, cabecalhos: Record<string, string> = {}): void {
  const corpo = JSON.stringify(dados);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(corpo),
    'Cache-Control': 'no-store',
    ...cabecalhos,
  });
  res.end(corpo);
}

function recusarUpgrade(socket: Duplex, status: string, cabecalhos = ''): void {
  socket.end(`HTTP/1.1 ${status}\r\n${cabecalhos}Connection: close\r\nContent-Length: 0\r\n\r\n`, () => socket.destroy());
}
