import type { IncomingMessage, ServerResponse } from 'node:http';
import { lerConsulta, OUTRA_SALA } from '../chat/rotas.js';
import { lerCorpo } from '../corpo-do-pedido.js';
import { eObjeto } from '../json.js';
import type { Pendentes, Pontos } from '../pontos/pontos.js';
import type { Projetos } from '../projetos/projetos.js';
import { responderJson } from '../resposta-json.js';
import type { Conexoes } from '../salas/conexoes.js';
import { eIdDeSala } from '../salas/configuracao-da-sala.js';
import {
  ErroDeAcesso, ErroDeCapacidade, ErroDeConsulta, ErroDeEncerramento, ErroDeEstado, ErroDeImagemBase, ErroDeRetomada, ErroDeSalaDesligada,
  SALA_NAO_ENCONTRADA, type SalaDoUsuario, type Salas,
} from '../salas/salas.js';
import type { Sessoes } from '../usuarios/sessoes.js';
import type { Usuario } from '../usuarios/usuarios.js';
import type { Acesso } from './sessao.js';

const SEM_ACESSO_A_ATIVA = 'Esta sala foi encerrada, ou você não tem mais acesso a ela.';

export interface Saude { pronta: boolean; pausada?: true; desligada?: true }

export interface DependenciasDasSalas {
  salas: Salas;
  projetos: Pick<Projetos, 'doUsuario' | 'imagemEmUso'>;
  pontos: Pick<Pontos, 'pendentes'>;
  sessoes: Sessoes;
  conexoes: Conexoes;
  acesso: Acesso;
  aplicacaoPronta: (salaId: string) => Promise<Saude>;
  usou: (salaId: string) => void;
}

export function rotasDasSalas(d: DependenciasDasSalas, recurso: string, req: IncomingMessage, res: ServerResponse) {
  const { sessao: { usuario, salaAtiva }, token } = d.acesso;
  const recusar = (status: number, erro: string) => responderJson(res, status, { erro });

  async function entrar(id: string): Promise<void> {
    await d.sessoes.ativarSala(token, id);
    d.conexoes.trocou(token, id); // depois de gravar: quem abrir uma conexão daqui em diante já lê a nova
  }

  const [, id, acao] = /^api\/salas\/([^/]+)(?:\/(entrar|retomar))?$/.exec(recurso) ?? [];
  return {
    'api/salas': {
      async GET() {
        const [{ salas, semVaga }, projetos, prontas] = await Promise.all([
          d.salas.inicio(usuario), d.projetos.doUsuario(usuario), d.salas.imagensProntas(),
        ]);
        const pendentes = await d.pontos.pendentes(salas.map(({ id }) => id));
        // No meio de uma troca, a imagem falta por um instante: o que já teve uma aprovada continua podendo abrir.
        const semPreparo = async (id: string) => Boolean(prontas && !prontas.includes(id)) && (await d.projetos.imagemEmUso(id)) === null;
        responderJson(res, 200, {
          salas: salas.map((sala) => ({ ...paraTela(sala, usuario), ...pendencias(pendentes, sala.id) })),
          projetos: await Promise.all(projetos.map(async ({ id, nome }) => ({ id, nome, ...(await semPreparo(id) && { semPreparo: true }) }))),
          semVaga,
        });
      },
      async POST() {
        const corpo = await lerCorpo(req);
        if (corpo === undefined) return recusar(413, 'O pedido é grande demais.');
        const projetoId = lerProjetoId(corpo);
        if (projetoId === undefined) return recusar(400, 'Informe o projeto em `projetoId`.');
        const sala = await d.salas.abrir(usuario, projetoId);
        await entrar(sala.id);
        responderJson(res, 202, paraTela(sala, usuario));
      },
    },
    ...(id !== undefined && acao === undefined && {
      [recurso]: {
        async DELETE() {
          const encerramento = await d.salas.encerrar(usuario, id);
          await d.sessoes.deixarSala(token, id);
          responderJson(res, 200, encerramento);
        },
      },
    }),
    ...(id !== undefined && acao !== undefined && {
      [recurso]: {
        async POST() {
          if (!(await d.salas.podeAcessar(usuario, id))) return recusar(404, SALA_NAO_ENCONTRADA);
          d.usou(id); // antes: a sala que está para ser pausada ou encerrada por prazo fica
          if (acao === 'entrar') await entrar(id);
          else await d.salas.retomar(usuario, id);
          res.writeHead(204).end();
        },
      },
    }),
    /** A que a tela mostra, que ela diz qual é. Responde o mesmo a todo id que não seja o de uma sala aberta da pessoa. */
    'api/sala': {
      async GET() {
        const id = lerConsulta(req).get('sala') ?? '';
        // O administrador obtém até a instância sem dono, em que não se entra: ela não está aberta no banco.
        const sala = (await d.salas.podeAcessar(usuario, id)) && (await d.salas.obter(usuario, id));
        if (!sala) return recusar(404, SALA_NAO_ENCONTRADA);
        // Por onde a tela pode começar, se a página inicial da aplicação não for uma página.
        const caminho = sala.estado === 'pronta' ? (await d.salas.destino(id).catch(() => undefined))?.prontidao.caminho : undefined;
        responderJson(res, 200, { ...paraTela(sala, usuario), ...(caminho && caminho !== '/' && { caminho }), ativa: id === salaAtiva });
      },
    },
    /** A pessoa mexeu na tela ou na aplicação. Quem avisa diz de que sala é: a sessão pode ter entrado em outra. */
    'api/sala/uso': {
      async POST() {
        const id = lerConsulta(req).get('sala') ?? '';
        if (!eIdDeSala(id)) return recusar(400, 'Informe a sala em `sala`.');
        if (!(await d.salas.podeAcessar(usuario, id))) return recusar(404, SALA_NAO_ENCONTRADA);
        if (salaAtiva !== id) return recusar(409, OUTRA_SALA);
        d.usou(id);
        res.writeHead(204).end();
      },
    },
    'api/sala/saude': {
      async GET() {
        if (salaAtiva === undefined || !(await d.salas.podeAcessar(usuario, salaAtiva))) return recusar(404, SEM_ACESSO_A_ATIVA);
        responderJson(res, 200, await d.aplicacaoPronta(salaAtiva));
      },
    },
  };
}

/** Como responder aos erros que `Salas` lança para a pessoa ler. */
export function recusaDaSala(erro: unknown): { status: number; erro: string } | undefined {
  if (erro instanceof ErroDeAcesso) return { status: 404, erro: erro.message };
  if ([ErroDeCapacidade, ErroDeImagemBase, ErroDeEstado, ErroDeSalaDesligada].some((classe) => erro instanceof classe)) {
    return { status: 409, erro: (erro as Error).message };
  }
  if ([ErroDeConsulta, ErroDeRetomada, ErroDeEncerramento].some((classe) => erro instanceof classe)) {
    return { status: 503, erro: (erro as Error).message };
  }
  return undefined;
}

/** Quantos pontos e mudanças fora da lista não foram enviados; falta se não há nenhum. */
export function pendencias(pendentes: Map<string, Pendentes>, id: string) {
  const daSala = pendentes.get(id);
  return daSala && { pontosPendentes: daSala.pontos, mudancasForaDaLista: daSala.mudancas };
}

/** Campo a campo, para que nada novo em `SalaDoUsuario` chegue ao cliente sem ser escolhido. */
function paraTela(sala: SalaDoUsuario, usuario: Usuario) {
  const { id, projetoId, projetoNome, estado, etapa, criadaEm, usadaEm, temposMs } = sala;
  return {
    id, projetoId, projetoNome, estado, etapa, criadaEm, usadaEm, temposMs,
    minha: sala.donoId === usuario.id,
    ...(sala.comDadosFicticios && { comDadosFicticios: true }),
    ...(sala.comDemonstracao && { comDemonstracao: true }),
    comAgente: true,
    ...(usuario.papel === 'administrador' && soDoAdministrador(sala)),
  };
}

function soDoAdministrador({ branch, commit, motivoDaFalha, donoId, donoNome, tetoUsd, gastoUsd }: SalaDoUsuario) {
  return { branch, commit, motivoDaFalha, donoNome, tetoUsd, gastoUsd, ...(donoId === undefined && { semDono: true }) };
}

function lerProjetoId(corpo: string): string | undefined {
  try {
    const dados: unknown = JSON.parse(corpo);
    return eObjeto(dados) && typeof dados.projetoId === 'string' ? dados.projetoId : undefined;
  } catch {
    return undefined;
  }
}
