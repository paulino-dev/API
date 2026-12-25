import { createHash, timingSafeEqual } from 'node:crypto';
import { readFile, realpath, stat } from 'node:fs/promises';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { extname, join, sep } from 'node:path';
import type { Duplex } from 'node:stream';
import type { Chat } from './chat/chat.js';
import { rotasDoChat, type SalaPronta } from './chat/rotas.js';
import type { Configuracao } from './config.js';
import { LimiteDeTentativas } from './limite-de-tentativas.js';
import { criarProxy } from './proxy/proxy.js';
import { responderJson } from './resposta-json.js';
import { ErroDeSalaExistente, type Endereco, type GerenteDeSalas, type Sala, type SalaComEndereco } from './salas/gerente.js';

export interface DependenciasDoServidor {
  configuracao: Configuracao;
  gerente: GerenteDeSalas;
  chat: Chat;
  verificarProntidao: (endereco: Endereco, caminho: string) => Promise<number | undefined>; // status HTTP
  caminhoDeProntidao: string;
  statusDeProntidao: number;
  pastaPublica: string;
  prazoDaConsultaMs?: number; // das consultas ao Incus: a do endereço da sala e a do GET da sala
  intervaloDoComentarioMs?: number; // no SSE do chat
  limite?: LimiteDeTentativas; // de login
}

interface Recusa { status: string; erro: string; cabecalhos: Record<string, string> }

const PREFIXO = '/_plataforma/';
const PAGINA_INICIAL = 'sala.html';
const DESAFIO = 'Basic realm="API"';

const VALIDADE_DO_DESTINO_MS = 1000;
const PRAZO_DA_CONSULTA_MS = 10_000;
const LIMITE_DA_SAUDE_MS = 1000; // vale para o destino, se ainda não for conhecido, e de novo para a aplicação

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
  const limite = d.limite ?? new LimiteDeTentativas();
  // A memória é uma só porque a sala ativa é a mesma para todos; com uma sala por sessão, será uma por sala.
  const destino = memorizarDestino(VALIDADE_DO_DESTINO_MS, consultarDestino);
  const proxy = criarProxy(async (req) => (await destino.obter(req))?.endereco);

  // Recebe a requisição porque a escolha passará a depender da sessão; por ora, só existe uma sala.
  async function consultarSalaAtiva(_req: IncomingMessage): Promise<SalaComEndereco | undefined> {
    const abertas = d.chat.salasAbertas;
    const itens = await gerente.listarComEndereco();
    d.chat.esquecerAusentes(abertas, itens.map(({ sala }) => sala.id)); // apagadas por fora da plataforma
    // A pronta vem antes: uma sala órfã em criação não pode escondê-la.
    return (
      itens.find(({ sala }) => sala.estado === 'pronta') ??
      itens.find(({ sala }) => sala.estado !== 'falhou') ??
      itens[0]
    );
  }

  // Sem o prazo, uma consulta presa prenderia todos os pedidos que a compartilham.
  async function consultarDestino(req: IncomingMessage): Promise<SalaPronta | undefined> {
    const prazoMs = d.prazoDaConsultaMs ?? PRAZO_DA_CONSULTA_MS;
    try {
      return await comLimite(
        prazoMs,
        async () => {
          const ativa = await consultarSalaAtiva(req);
          return ativa?.endereco && { sala: ativa.sala, endereco: ativa.endereco };
        },
        () => { throw new Error(`a consulta não terminou em ${prazoMs} ms`); },
      );
    } catch (erro) {
      // Quem usa o destino não registra a falha: ou segue com o último, ou trata a aplicação como fora do ar.
      const mensagem = erro instanceof Error ? erro.message : String(erro);
      console.error('Falha ao consultar o destino da sala: %s', mensagem.replace(/\s+/g, ' '));
      throw erro;
    }
  }

  // Só o que a tela usa, sem o resto de cada usuário.
  const demonstracao = configuracao.demonstracao && {
    entrar: configuracao.demonstracao.entrar,
    usuarios: configuracao.demonstracao.usuarios.map(({ perfil, usuario, senha }) => ({ perfil, usuario, senha })),
  };
  const paraTela = (sala: Sala) => ({
    ...sala,
    projetoNome: configuracao.projeto.nome,
    ...(configuracao.projeto.dadosFicticios && { comDadosFicticios: true }),
    ...(demonstracao && { comDemonstracao: true }),
    ...(configuracao.chaveDaAnthropic && { comAgente: true }),
  });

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
    const pronta = await comLimite(LIMITE_DA_SAUDE_MS, () => destino.obter(req), () => undefined);
    if (!pronta) return false;
    const status = await comLimite(
      LIMITE_DA_SAUDE_MS,
      () => d.verificarProntidao(pronta.endereco, d.caminhoDeProntidao).catch(() => undefined),
      () => undefined,
    );
    return status === d.statusDeProntidao;
  }

  /** O motivo de não atender, ou `undefined` se o login está certo. */
  function recusaDoLogin(req: IncomingMessage): Recusa | undefined {
    const origem = origemDe(req);
    if (limite.bloqueado(origem)) {
      return {
        status: '429 Too Many Requests',
        erro: 'Muitas tentativas de login. Espere alguns minutos e tente de novo.',
        cabecalhos: { 'Retry-After': String(limite.segundosDeEspera(origem)) },
      };
    }
    if (autorizado(req)) {
      limite.acertou(origem);
      return undefined;
    }
    // Só senha errada é tentativa: a primeira visita vem sem o cabeçalho, e a aplicação da sala pode usar outro
    // esquema, como Bearer, nos pedidos dela.
    if (/^basic(\s|$)/i.test(req.headers.authorization ?? '')) limite.falhou(origem);
    return { status: '401 Unauthorized', erro: 'Informe usuário e senha.', cabecalhos: { 'WWW-Authenticate': DESAFIO } };
  }

  function rotasDaApi(req: IncomingMessage, res: ServerResponse): Record<string, Metodos> {
    return {
      ...rotasDoChat(
        {
          chat: d.chat,
          salaPronta: () => destino.obter(req),
          consultarSalaPronta: () => destino.renovar(req),
          intervaloDoComentarioMs: d.intervaloDoComentarioMs,
          demonstracao,
        },
        req,
        res,
      ),
      'api/sala': {
        async GET() {
          const prazoMs = d.prazoDaConsultaMs ?? PRAZO_DA_CONSULTA_MS;
          const consulta = await comLimite(
            prazoMs,
            async () => ({ ativa: await consultarSalaAtiva(req) }),
            () => undefined,
          );
          if (!consulta) {
            console.error('Falha ao consultar a sala: a consulta não terminou em %d ms', prazoMs);
            return responderJson(res, 503, { erro: 'A consulta da sala demorou demais. Tente de novo em instantes.' });
          }
          responderJson(res, 200, consulta.ativa ? paraTela(consulta.ativa.sala) : null);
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
            const ativa = await consultarSalaAtiva(req);
            if (!ativa) return;
            await gerente.destruir(ativa.sala.id);
            d.chat.encerrar(ativa.sala.id);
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
      const recusa = recusaDoLogin(req);
      if (recusa) return responderJson(res, parseInt(recusa.status), { erro: recusa.erro }, recusa.cabecalhos);
      const caminho = tirarOrigem(req.url!);
      if (caminho.startsWith(PREFIXO)) {
        return await atenderPlataforma(req, res, caminho.slice(PREFIXO.length).replace(/[?#].*$/s, ''));
      }
      if (/^\/_plataforma(\?|$)/.test(caminho)) {
        const consulta = caminho.slice(PREFIXO.length - 1);
        return void res.writeHead(302, { Location: PREFIXO + consulta, 'Content-Length': 0 }).end();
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
      const recusa = recusaDoLogin(req);
      if (recusa) return recusarUpgrade(socket, recusa.status, recusa.cabecalhos);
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
 * O último endereço de X-Forwarded-For é o que o túnel acrescentou; os anteriores, quem pede escolhe. Só dá para
 * confiar nele porque a plataforma escuta em 127.0.0.1: de fora, ninguém chega aqui sem passar pelo túnel.
 */
function origemDe({ headers, socket }: IncomingMessage): string {
  return String(headers['x-forwarded-for'] ?? '').split(',').at(-1)!.trim() || (socket.remoteAddress ?? '');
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
 * Compartilha a consulta em andamento e guarda o resultado por `validadeMs`. Vencido o prazo, a
 * sala conhecida continua valendo enquanto é conferida em segundo plano, e só o resultado de uma
 * consulta concluída o troca: com o Incus lento ou fora do ar, a aplicação da sala segue acessível.
 */
function memorizarDestino(validadeMs: number, consultar: (req: IncomingMessage) => Promise<SalaPronta | undefined>) {
  interface Registro { pronta?: SalaPronta; consulta?: Promise<SalaPronta | undefined>; venceEm: number }
  let atual: Registro = { venceEm: 0 };

  // Só altera o registro que recebeu: a que termina depois do descarte não volta a valer.
  async function atualizar(registro: Registro, req: IncomingMessage): Promise<SalaPronta | undefined> {
    try {
      registro.pronta = await consultar(req);
      registro.venceEm = performance.now() + validadeMs;
      return registro.pronta;
    } catch (erro) {
      // Sem endereço conhecido, o próximo pedido já tenta de novo.
      registro.venceEm = registro.pronta ? performance.now() + validadeMs : 0;
      throw erro;
    } finally {
      registro.consulta = undefined;
    }
  }

  return {
    async obter(req: IncomingMessage): Promise<SalaPronta | undefined> {
      const registro = atual;
      if (!registro.consulta && performance.now() >= registro.venceEm) {
        registro.consulta = atualizar(registro, req);
        registro.consulta.catch(() => {}); // em segundo plano, ninguém espera por ela
      }
      return registro.pronta ?? registro.consulta;
    },
    /** Consulta de novo. Enquanto isso, e se a consulta falhar, o que já se sabia continua valendo. */
    renovar(req: IncomingMessage): Promise<SalaPronta | undefined> {
      const registro: Registro = { pronta: atual.pronta, venceEm: 0 };
      atual = registro;
      return (registro.consulta = atualizar(registro, req));
    },
    descartar(): void {
      atual = { venceEm: 0 };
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

function recusarUpgrade(socket: Duplex, status: string, cabecalhos: Record<string, string> = {}): void {
  const linhas = Object.entries(cabecalhos).map(([nome, valor]) => `${nome}: ${valor}\r\n`).join('');
  socket.end(`HTTP/1.1 ${status}\r\n${linhas}Connection: close\r\nContent-Length: 0\r\n\r\n`, () => socket.destroy());
}
