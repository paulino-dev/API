import type { IncomingMessage, ServerResponse } from 'node:http';
import { lerCorpo } from '../corpo-do-pedido.js';
import { eObjeto } from '../json.js';
import { origemDe, type LimiteDeTentativas } from '../limite-de-tentativas.js';
import { responderJson } from '../resposta-json.js';
import type { Conexao } from '../salas/conexoes.js';
import { COOKIE_DA_SESSAO, type Sessao, type Sessoes } from '../usuarios/sessoes.js';
import { LIMITE_DO_EMAIL, normalizarEmail, type Conferido, type Usuario, type Usuarios } from '../usuarios/usuarios.js';

// Quem decide se a sessão vale é o banco. Com 7 dias também no cookie, ele teria de ser reenviado a cada renovação.
const VALIDADE_DO_COOKIE_S = 400 * 24 * 60 * 60; // o máximo que os navegadores aceitam

const FORMATO_DO_TOKEN = /^[\w-]{43}$/; // 32 bytes em base64url
const LIMITE_DE_COPIAS = 5;

/** Quem está pedindo. `queda` avisa se a sessão cair durante o pedido, e a da `conexao`, se ela deixar a sala. */
export interface Acesso { sessao: Sessao; token: string; queda: AbortSignal; conexao: Conexao }

export interface DependenciasDaSessao {
  usuarios: Usuarios;
  sessoes: Sessoes;
  limite: LimiteDeTentativas;
  acesso?: Acesso; // só falta no POST, que é como se entra
}

export function rotasDaSessao(d: DependenciasDaSessao, req: IncomingMessage, res: ServerResponse) {
  const recusar = (status: number, erro: string, cabecalhos?: Record<string, string>) =>
    responderJson(res, status, { erro }, cabecalhos);
  const paraTela = ({ nome, papel }: Usuario) => ({ nome, papel });

  return {
    'api/sessao': {
      async GET() {
        responderJson(res, 200, paraTela(d.acesso!.sessao.usuario));
      },
      async POST() {
        const corpo = await lerCorpo(req);
        if (corpo === undefined) return recusar(413, 'O pedido é grande demais.');
        const credenciais = lerCredenciais(corpo);
        if (!credenciais) return recusar(400, 'Informe o e-mail e a senha.');

        const { limite } = d;
        const porOrigem = `origem ${origemDe(req)}`;
        const porEmail = `e-mail ${normalizarEmail(credenciais.email)}`;
        const espera = Math.max(limite.segundosDeEspera(porOrigem), limite.segundosDeEspera(porEmail));
        if (espera > 0) {
          return recusar(429, 'Muitas tentativas de login. Espere alguns minutos e tente de novo.', {
            'Retry-After': String(espera),
          });
        }
        // Conta antes de conferir, o que demora: senão, muitas tentativas simultâneas passariam juntas pelo limite.
        limite.falhou(porOrigem);
        limite.falhou(porEmail);
        let conferido: Conferido | undefined;
        let token: string | undefined;
        try {
          conferido = await d.usuarios.autenticar(credenciais.email, credenciais.senha);
          token = conferido && (await d.sessoes.abrir(conferido.usuario.id, conferido.resumo));
        } catch (erro) {
          limite.desfazer(porOrigem);
          limite.desfazer(porEmail);
          throw erro;
        }
        if (!conferido || !token) return recusar(401, 'E-mail ou senha incorretos.');
        // As outras falhas da origem continuam: quem tem uma conta não pode zerá-las para testar as dos outros.
        limite.desfazer(porOrigem);
        limite.acertou(porEmail);

        for (const anterior of tokensDe(req)) await d.sessoes.encerrar(anterior); // o navegador vai esquecê-la
        responderJson(res, 200, paraTela(conferido.usuario), { 'Set-Cookie': montarCookie(req, token, VALIDADE_DO_COOKIE_S) });
      },
      async DELETE() {
        // Todas as cópias: a que sobrasse valendo manteria a pessoa dentro.
        for (const token of tokensDe(req)) await d.sessoes.encerrar(token);
        res.writeHead(204, { 'Set-Cookie': montarCookie(req, '', 0) }).end();
      },
    },
  };
}

/**
 * O JavaScript da aplicação pode criar cópias do cookie em outros caminhos, e o navegador manda todas: só o banco diz
 * qual vale. O que não tem forma de token nem conta para o limite.
 */
export function tokensDe({ headers }: IncomingMessage): string[] {
  const tokens = new Set<string>();
  for (const cookie of (headers.cookie ?? '').split(';')) {
    const [nome, valor = ''] = cookie.split('=').map((parte) => parte.trim());
    if (nome === COOKIE_DA_SESSAO && FORMATO_DO_TOKEN.test(valor)) tokens.add(valor);
    if (tokens.size === LIMITE_DE_COPIAS) break; // cada uma é uma consulta ao banco
  }
  return [...tokens];
}

/** Dá para confiar em X-Forwarded-Proto porque a plataforma só escuta em 127.0.0.1: de fora, só se chega pelo túnel. */
function montarCookie({ headers }: IncomingMessage, valor: string, validadeS: number): string {
  const porHttps = String(headers['x-forwarded-proto'] ?? '').split(',').at(-1)!.trim().toLowerCase() === 'https';
  const atributos = `Path=/; Max-Age=${validadeS}; HttpOnly; SameSite=Lax${porHttps ? '; Secure' : ''}`;
  return `${COOKIE_DA_SESSAO}=${valor}; ${atributos}`;
}

function lerCredenciais(corpo: string): { email: string; senha: string } | undefined {
  try {
    const dados: unknown = JSON.parse(corpo);
    if (!eObjeto(dados)) return undefined;
    const { email, senha } = dados;
    if (typeof email !== 'string' || typeof senha !== 'string' || !email.trim() || !senha) return undefined;
    return email.length <= LIMITE_DO_EMAIL ? { email, senha } : undefined;
  } catch {
    return undefined;
  }
}
