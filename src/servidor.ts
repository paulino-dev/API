import { readFile, realpath, stat } from 'node:fs/promises';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { extname, join, sep } from 'node:path';
import type { Duplex } from 'node:stream';
import { ErroDoBanco } from './banco/banco.js';
import type { Chat } from './chat/chat.js';
import { rotasDoChat, SEM_SESSAO } from './chat/rotas.js';
import { comLimite } from './com-limite.js';
import type { Conhecimento } from './conhecimento/conhecimento.js';
import type { Demonstracao } from './demonstracao.js';
import { LimiteDeTentativas } from './limite-de-tentativas.js';
import type { AcessoConferido } from './github/acesso.js';
import type { conferirCadastro } from './projetos/conferencia.js';
import type { Pontos } from './pontos/pontos.js';
import type { Projetos } from './projetos/projetos.js';
import { aceitaHtml, criarProxy } from './proxy/proxy.js';
import { responderJson } from './resposta-json.js';
import { rotasDaAdministracao } from './rotas/administracao.js';
import { rotasDosPontos, type DependenciasDosPontos } from './rotas/pontos.js';
import { recusaDaSala, rotasDasSalas, type Saude } from './rotas/salas.js';
import { rotasDaSessao, tokensDe, type Acesso } from './rotas/sessao.js';
import type { Preparos } from './preparo/preparos.js';
import { Conexoes } from './salas/conexoes.js';
import type { Endereco, Sala } from './salas/gerente.js';
import type { Salas } from './salas/salas.js';
import type { Sessoes } from './usuarios/sessoes.js';
import type { Usuarios } from './usuarios/usuarios.js';

export interface DependenciasDoServidor {
  salas: Salas;
  projetos: Projetos;
  chat: Chat;
  usuarios: Usuarios;
  conhecimento: Conhecimento;
  preparos: Preparos;
  sessoes: Sessoes;
  pontos: Pontos;
  buscarPontos: DependenciasDosPontos['buscarPontos'];
  pastaDeDados: string;
  verificarProntidao: (endereco: Endereco, caminho: string) => Promise<number | undefined>; // status HTTP
  lerDemonstracao: (caminho: string) => Demonstracao;
  usou: (salaId: string) => void; // alguém, e não uma consulta automática
  porQueNaoGuardou: (salaId: string) => string | undefined; // da sala vencida que por isso não foi encerrada
  /** O que a chave do GitHub pode fazer; `conferido`, se ele já respondeu. Nunca rejeita. */
  conferirPermissao: (projetoId: string, conferido?: AcessoConferido) => Promise<unknown>;
  conferirCadastro: typeof conferirCadastro; // antes de salvar um projeto
  pastaPublica: string;
  intervaloDoComentarioMs?: number; // no SSE do chat
  limite?: LimiteDeTentativas; // de senha
}

const PREFIXO = '/_plataforma/';
const PAGINA_INICIAL = 'inicio.html';
const ENTRADA = 'entrar.html';
// O que a tela de entrada carrega. Todo o resto, inclusive os outros arquivos, exige sessão.
const ARQUIVOS_LIVRES = new Set([ENTRADA, 'entrar-na-plataforma.js', 'volta.js', 'resposta.js']);

const BANCO_FORA_DO_AR = 'A plataforma está sem acesso ao banco de dados. Tente de novo em instantes.';
const PAGINA_SEM_BANCO = `<!DOCTYPE html>
<html lang="pt-BR">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="light dark">
<meta http-equiv="refresh" content="5">
<title>Plataforma indisponível</title>
<style>
body { margin: 0; padding: 1.5rem; min-height: 100vh; box-sizing: border-box; display: grid; place-items: center; font: 1.125rem/1.5 system-ui, sans-serif; text-align: center; }
</style>
</head>
<body><p role="status">${BANCO_FORA_DO_AR}</p></body>
</html>
`;

const LIMITE_DA_SAUDE_MS = 1000; // vale para o destino, se ainda não for conhecido, e de novo para a aplicação

const TIPOS: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml; charset=utf-8',
};

type Metodos = Record<string, () => Promise<void>>;

/** Tudo exige sessão, menos a tela de entrada. O que está sob `/_plataforma/` é daqui; o resto é da aplicação da sala ativa. */
export function criarServidor(d: DependenciasDoServidor): Server {
  const { salas } = d;
  const limite = d.limite ?? new LimiteDeTentativas();
  const conexoes = new Conexoes();
  salas.aoEncerrar((id) => {
    d.chat.encerrar(id);
    conexoes.encerrou(id);
  });
  salas.aoPausar((id) => {
    d.chat.pausar(id);
    conexoes.pausou(id);
  });
  salas.aoRetomar(({ sala, endereco }) => d.chat.retomar(sala, endereco));

  async function aplicacaoPronta(salaId: string): Promise<Saude> {
    const situacao = await comLimite(LIMITE_DA_SAUDE_MS, () => salas.situacao(salaId), () => undefined);
    if (situacao?.desligada) return { pronta: false, desligada: true };
    if (situacao?.pausada) return { pronta: false, pausada: true };
    if (!situacao?.pronta) return { pronta: false };
    const { pronta } = situacao;
    const { endereco, prontidao } = pronta;
    const status = await comLimite(
      LIMITE_DA_SAUDE_MS, () => d.verificarProntidao(endereco, prontidao.caminho).catch(() => undefined), () => undefined,
    );
    return { pronta: status === prontidao.status };
  }

  /** Lido a cada pedido: trocar o arquivo não exige reiniciar a plataforma. Sem ele, valem os que um preparo descobriu. */
  async function lerDemonstracao({ projetoId }: Sala) {
    const caminho = (await d.projetos.obter(projetoId))?.demonstracao;
    try {
      const demonstracao = caminho ? d.lerDemonstracao(caminho) : (await d.projetos.receita(projetoId)).demonstracao;
      if (!demonstracao) return undefined;
      const { entrar, usuarios } = demonstracao;
      // Só o que a tela usa, sem o resto de cada usuário.
      return { entrar, usuarios: usuarios.map(({ perfil, usuario, senha }) => ({ perfil, usuario, senha })) };
    } catch (erro) {
      console.error('Falha ao ler os usuários de demonstração do projeto %s: %s', projetoId, (erro as Error).message);
      return undefined;
    }
  }

  /**
   * A aplicação da sala ativa da sessão, com o acesso conferido a cada pedido. A conexão cai com a sessão, com a sala e
   * com a troca de sala; `undefined` se já caiu.
   */
  async function proxyDaSalaAtiva(req: IncomingMessage, { sessao, queda, conexao }: Acesso, socket: ServerResponse | Duplex) {
    const { usuario, salaAtiva } = sessao;
    const id = salaAtiva !== undefined && (await salas.podeAcessar(usuario, salaAtiva)) ? salaAtiva : undefined;
    if (id !== undefined) conexao.usar(id);
    const caiu = AbortSignal.any([queda, conexao.queda]);
    caiu.addEventListener('abort', () => socket.destroy());
    if (caiu.aborted) return void socket.destroy();
    // A página pode não ter como avisar do uso. O navegador só manda este cabeçalho quando a navegação parte da pessoa.
    if (id !== undefined && req.headers['sec-fetch-user'] === '?1') d.usou(id);
    return criarProxy(async () => {
      if (id === undefined) return undefined;
      const { pronta, pausada, desligada } = await salas.situacao(id);
      return desligada ? 'desligada' : pausada ? 'pausada' : pronta?.endereco;
    }, id);
  }

  /**
   * Quem está pedindo, ou `undefined` sem sessão. O aviso de queda vem antes da consulta: a sessão que caísse entre as
   * duas deixaria aberto o WebSocket, ou a conexão de eventos, que está começando.
   */
  async function identificar(req: IncomingMessage, socket: ServerResponse | Duplex): Promise<Acesso | undefined> {
    const candidatos = tokensDe(req).map((token) => {
      const queda = new AbortController();
      return {
        token, queda: queda.signal, conexao: conexoes.abrir(token), desistir: d.sessoes.aoCair(token, () => queda.abort()),
      };
    });
    socket.once('close', () => {
      for (const { desistir, conexao } of candidatos) {
        desistir();
        conexao.fechar();
      }
    });
    for (const { token, queda, conexao } of candidatos) {
      const sessao = await d.sessoes.obter(token);
      if (sessao && !queda.aborted) return { sessao, token, queda, conexao };
    }
    return undefined;
  }

  /** Só páginas vão para a tela de entrada: num pedido de dados, o HTML dela seria tomado pela resposta. */
  function recusarSemSessao(req: IncomingMessage, res: ServerResponse, caminho: string): void {
    if (!ePagina(req, caminho)) return responderJson(res, 401, { erro: SEM_SESSAO });
    // Quem enviava um formulário volta ao início: abrir o endereço dele não o reenviaria.
    const volta = ['GET', 'HEAD'].includes(req.method!) ? `?volta=${encodeURIComponent(caminho)}` : '';
    res.writeHead(302, { Location: `${PREFIXO}${ENTRADA}${volta}`, 'Cache-Control': 'no-store', 'Content-Length': 0 }).end();
  }

  function responderSemBanco(req: IncomingMessage, res: ServerResponse): void {
    if (!ePagina(req, tirarOrigem(req.url!))) return responderJson(res, 503, { erro: BANCO_FORA_DO_AR });
    res.writeHead(503, {
      'Content-Type': TIPOS['.html'],
      'Content-Length': Buffer.byteLength(PAGINA_SEM_BANCO),
      'Cache-Control': 'no-store',
    });
    res.end(PAGINA_SEM_BANCO);
  }

  function rotasDaApi(recurso: string, req: IncomingMessage, res: ServerResponse, acesso: Acesso): Record<string, Metodos> {
    const { chat, projetos, usuarios, conhecimento, preparos, sessoes, usou, porQueNaoGuardou, intervaloDoComentarioMs, pontos } = d;
    const { conferirPermissao, conferirCadastro, buscarPontos, pastaDeDados } = d;
    const daAdministracao = { salas, projetos, usuarios, conhecimento, preparos, pontos, chat, limite, acesso, porQueNaoGuardou, conferirPermissao, conferirCadastro };
    return {
      ...rotasDoChat({ chat, salas, acesso, usou, intervaloDoComentarioMs, lerDemonstracao }, req, res),
      ...rotasDasSalas({ salas, projetos, pontos, sessoes, conexoes, acesso, aplicacaoPronta, usou }, recurso, req, res),
      ...rotasDosPontos({ pontos, salas, chat, buscarPontos, pastaDeDados, acesso, usou }, req, res),
      ...rotasDaAdministracao(daAdministracao, recurso, req, res),
    };
  }

  async function atenderPlataforma(
    req: IncomingMessage, res: ServerResponse, recurso: string, acesso?: Acesso,
  ): Promise<void> {
    // Antes de tudo: quem não é administrador recebe o mesmo que num endereço inexistente, qualquer que seja o método.
    if (eDaAdministracao(recurso) && acesso?.sessao.usuario.papel !== 'administrador') return naoEncontrado(res);
    const rotas: Record<string, Metodos> = {
      ...rotasDaSessao({ usuarios: d.usuarios, sessoes: d.sessoes, limite, acesso }, req, res),
      ...(acesso && rotasDaApi(recurso, req, res, acesso)),
    };
    const metodos = Object.hasOwn(rotas, recurso) ? rotas[recurso] : await rotaDoArquivo(d.pastaPublica, recurso, res);
    if (!metodos) return naoEncontrado(res);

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
      const caminho = tirarOrigem(req.url!);
      const recurso = caminho.startsWith(PREFIXO) ? caminho.slice(PREFIXO.length).replace(/[?#].*$/s, '') : undefined;
      if (recurso !== undefined && dispensaSessao(req, recurso)) return await atenderPlataforma(req, res, recurso);

      const acesso = await identificar(req, res);
      if (!acesso) return recusarSemSessao(req, res, caminho);
      if (recurso !== undefined) return await atenderPlataforma(req, res, recurso, acesso);
      if (/^\/_plataforma(\?|$)/.test(caminho)) {
        const consulta = caminho.slice(PREFIXO.length - 1);
        return void res.writeHead(302, { Location: PREFIXO + consulta, 'Content-Length': 0 }).end();
      }
      req.url = caminho;
      await (await proxyDaSalaAtiva(req, acesso, res))?.tratarRequisicao(req, res);
    } catch (erro) {
      const recusa = recusaDaSala(erro);
      if (recusa && !res.headersSent) return responderJson(res, recusa.status, { erro: recusa.erro });
      const semBanco = erro instanceof ErroDoBanco;
      console.error('Falha ao atender %s %s:', req.method, req.url, semBanco ? erro.message : erro);
      if (res.headersSent) res.destroy();
      else if (semBanco) responderSemBanco(req, res);
      else responderJson(res, 500, { erro: 'Erro interno da plataforma. Tente de novo em instantes.' });
    }
  }

  async function atenderUpgrade(req: IncomingMessage, socket: Duplex, cabeca: Buffer): Promise<void> {
    socket.on('error', () => {}); // sem ouvinte, a queda do cliente derrubaria o processo
    socket.setMaxListeners(20); // o repasse nos dois sentidos passa dos 10 a partir dos quais o Node avisa de vazamento
    try {
      const acesso = await identificar(req, socket);
      if (!acesso) return recusarUpgrade(socket, '401 Unauthorized');
      const caminho = tirarOrigem(req.url!);
      if (caminho.startsWith(PREFIXO)) return recusarUpgrade(socket, '404 Not Found');
      req.url = caminho;
      await (await proxyDaSalaAtiva(req, acesso, socket))?.tratarUpgrade(req, socket, cabeca);
    } catch (erro) {
      const semBanco = erro instanceof ErroDoBanco;
      console.error('Falha no upgrade de %s:', req.url, semBanco ? erro.message : erro);
      if (semBanco) recusarUpgrade(socket, '503 Service Unavailable');
      else socket.destroy();
    }
  }

  const servidor = createServer((req, res) => void atender(req, res));
  servidor.on('upgrade', (req, socket, cabeca) => void atenderUpgrade(req, socket, cabeca));
  return servidor;
}

/** O login não tem como exigir sessão; consultar e encerrar a que existe, sim. */
function dispensaSessao({ method }: IncomingMessage, recurso: string): boolean {
  return ARQUIVOS_LIVRES.has(recurso) || (recurso === 'api/sessao' && method === 'POST');
}

function naoEncontrado(res: ServerResponse): void {
  responderJson(res, 404, { erro: 'Não encontrado.' });
}

/** Todo `api/admin/…` e todo arquivo `admin…`, também o que ainda vai ser criado. Os arquivos aceitam o nome codificado. */
function eDaAdministracao(recurso: string): boolean {
  let nome = recurso;
  try {
    nome = decodeURIComponent(recurso);
  } catch {
    // Malformado: não leva a arquivo nenhum.
  }
  return /^(api\/)?admin/.test(nome);
}

function ePagina(req: IncomingMessage, caminho: string): boolean {
  return !caminho.startsWith(`${PREFIXO}api/`) && aceitaHtml(req);
}

/**
 * O SameSite do cookie não basta: ele deixa passar um subdomínio do mesmo site, e no login ainda não há cookie, e outro
 * site poderia entrar aqui com a conta dele. Quem não manda nenhum dos dois cabeçalhos não é navegador.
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

function recusarUpgrade(socket: Duplex, status: string): void {
  socket.end(`HTTP/1.1 ${status}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`, () => socket.destroy());
}
