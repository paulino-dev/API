import type { IncomingMessage, ServerResponse } from 'node:http';
import type { Chat } from '../chat/chat.js';
import { lerConsulta, SEM_SESSAO } from '../chat/rotas.js';
import { comLimite } from '../com-limite.js';
import { ErroDeConhecimento, type Conhecimento } from '../conhecimento/conhecimento.js';
import { lerCorpo } from '../corpo-do-pedido.js';
import type { AcessoConferido } from '../github/acesso.js';
import { eObjeto } from '../json.js';
import { conferirComLimite, type LimiteDeTentativas } from '../limite-de-tentativas.js';
import { ErroDePonto, type Pontos } from '../pontos/pontos.js';
import { MODELOS } from '../portao/precos.js';
import { ErroDePreparo, type Preparos } from '../preparo/preparos.js';
import type { conferirCadastro } from '../projetos/conferencia.js';
import { ErroDeSegredoIlegivel } from '../projetos/erro.js';
import { ErroDeProjeto, type DadosDoProjeto, type Projetos } from '../projetos/projetos.js';
import { responderJson } from '../resposta-json.js';
import { eIdDeSala, resumirFalha } from '../salas/configuracao-da-sala.js';
import { ErroDeAcesso, ErroDeTeto, SALA_NAO_ENCONTRADA, type SalaAberta, type Salas } from '../salas/salas.js';
import { ErroDeProtecao, ErroDeUsuario, ErroDeUsuarioInexistente, type Usuario, type Usuarios } from '../usuarios/usuarios.js';
import { ROTAS_DO_CONHECIMENTO } from './conhecimento.js';
import { ROTAS_DO_PREPARO } from './preparo.js';
import type { Acesso } from './sessao.js';

export interface DependenciasDaAdministracao {
  salas: Salas;
  projetos: Pick<Projetos, 'criar' | 'alterar' | 'aConferir' | 'listar' | 'receitas' | 'vincular' | 'desvincular' | 'porCliente' | 'receita' | 'receitasEmUso'>;
  usuarios: Usuarios;
  conhecimento: Conhecimento;
  preparos: Pick<Preparos, 'pedir' | 'responder' | 'cancelar' | 'situacoes' | 'gastoPorProjeto' | 'limites'>;
  pontos: Pick<Pontos, 'contar' | 'paraAdministracao' | 'cancelar'>;
  chat: Pick<Chat, 'lerGuardada' | 'avisarPontos'>;
  limite: LimiteDeTentativas;
  acesso: Acesso;
  porQueNaoGuardou: (salaId: string) => string | undefined; // da sala vencida que por isso não foi encerrada
  /** O que a chave do GitHub pode fazer; `conferido`, se ele já respondeu. Nunca rejeita. */
  conferirPermissao: (projetoId: string, conferido?: AcessoConferido) => Promise<unknown>;
  conferirCadastro: typeof conferirCadastro; // antes de salvar um projeto
}

interface Pedido {
  req: IncomingMessage;
  ids: string[]; // os do endereço, na ordem
  dados: Record<string, unknown>; // o corpo, em POST e PATCH; quem recebe confere os tipos
}
/** O que responder; sem `dados`, 204. */
type Resposta = { status?: number; dados: unknown; cabecalhos?: Record<string, string> } | void;
export type Tratar = (d: DependenciasDaAdministracao, pedido: Pedido) => Promise<Resposta>;

const PREFIXO = 'api/admin/';
const LIMITE_DO_CORPO = 256 * 1024; // cabem os segredos de teste de um projeto
const LIMITE_DA_PERMISSAO_MS = 5000; // a conferência continua depois, e a lista mostra o resultado quando ele chegar

/** O que começa por `:` é um id. Quem deixa só o administrador chegar aqui é o servidor, pelo prefixo do endereço. */
export const ROTAS_DA_ADMINISTRACAO: Record<string, Record<string, Tratar>> = {
  ...ROTAS_DO_CONHECIMENTO,
  ...ROTAS_DO_PREPARO,
  projetos: {
    async GET({ projetos, salas, preparos, conhecimento }) {
      const [lista, gastos, imagens, situacoes, gastosDosPreparos, receitas, estudados] = await Promise.all([
        projetos.listar(), salas.gastoPorProjeto(), salas.imagensProntas(), preparos.situacoes(), preparos.gastoPorProjeto(),
        projetos.receitasEmUso(), conhecimento.comProduto(),
      ]);
      return {
        dados: {
          projetos: lista.map((projeto) => ({
            ...projeto,
            gastoUsd: gastos.get(projeto.id) ?? 0, // só o das salas
            gastoDoPreparoUsd: gastosDosPreparos.get(projeto.id) ?? 0,
            preparo: situacoes.get(projeto.id), // falta no que nunca foi preparado pelo agente
            receitaEmUso: receitas.get(projeto.id) ?? null,
            comConhecimento: estudados.has(projeto.id), // do produto
            imagemBase: !imagens ? 'desconhecida' : imagens.includes(projeto.id) ? 'pronta' : 'ausente',
          })),
          opcoes: { receitas: projetos.receitas(), modelos: MODELOS, preparo: preparos.limites },
        },
      };
    },
    async POST(d, { dados }) {
      const { projetos, conferirPermissao } = d;
      const { recusado, avisos, acesso } = await conferirAntesDeSalvar(d, dados);
      if (recusado) return recusado;
      const { id, ativo } = await projetos.criar(dados as unknown as DadosDoProjeto);
      await comLimite(LIMITE_DA_PERMISSAO_MS, () => conferirPermissao(id, acesso), () => {});
      if (ativo) avisos.push(...await comecarPreparo(d, id));
      return { status: 201, dados: { id, ...(avisos.length > 0 && { avisos }) } };
    },
  },
  'projetos/:projeto': {
    async PATCH(d, { ids: [id], dados }) {
      const { recusado, avisos: daConferencia, acesso } = await conferirAntesDeSalvar(d, dados, id);
      if (recusado) return recusado;
      const { avisos: dosSegredos = [] } = await d.projetos.alterar(id!, dados);
      if (dados.ativo === false) await cancelarPreparo(d, id!);
      const avisos = [...dosSegredos, ...daConferencia];
      await comLimite(LIMITE_DA_PERMISSAO_MS, () => d.conferirPermissao(id!, acesso), () => {});
      if (avisos.length > 0) return { dados: { avisos } };
    },
  },
  'projetos/:projeto/ajuste': { // à parte: pode ter 200 KB, e a lista se atualiza a cada poucos segundos
    async GET({ projetos }, { ids: [id] }) {
      return { dados: { ajuste: (await projetos.receita(id!)).ajuste ?? '' } };
    },
  },
  'projetos/:projeto/clientes/:usuario': {
    async PUT({ projetos }, { ids: [id, usuarioId] }) {
      await projetos.vincular(id!, usuarioId!);
    },
    async DELETE({ projetos }, { ids: [id, usuarioId] }) {
      await projetos.desvincular(id!, usuarioId!);
    },
  },
  usuarios: {
    async GET({ usuarios, projetos, acesso }) {
      const [lista, porCliente, todos] = await Promise.all([usuarios.listar(), projetos.porCliente(), projetos.listar()]);
      return {
        dados: {
          usuarios: lista.map(({ id, nome, email, papel, ativo }) => ({
            id, nome, email, papel, ativo, projetos: porCliente.get(id) ?? [], voce: id === acesso.sessao.usuario.id,
          })),
          projetos: todos.map(({ id, nome, ativo }) => ({ id, nome, ativo })),
        },
      };
    },
    async POST({ usuarios }, { dados }) {
      const { id } = await usuarios.criar(dados as unknown as Parameters<Usuarios['criar']>[0]);
      return { status: 201, dados: { id } };
    },
  },
  'usuarios/:usuario': {
    async PATCH(d, { req, ids: [id], dados: { senhaAtual, ...dados } }) {
      const { usuario } = d.acesso.sessao;
      if (id === usuario.id && dados.senha !== undefined) {
        const recusa = await conferirSenhaAtual(d, req, senhaAtual);
        if (recusa) return recusa;
      }
      await d.usuarios.alterar(id!, dados as Parameters<Usuarios['alterar']>[1], usuario.id);
    },
  },
  salas: {
    async GET({ salas, pontos, acesso: { sessao: { usuario } }, porQueNaoGuardou }, { req }) {
      const antes = lerConsulta(req).get('antes');
      if (antes !== null) {
        if (!eIdDeSala(antes)) return recusa(400, '`antes` deve ser o id de uma sala.');
        const { salas: encerradas, haMais } = await salas.encerradas(antes);
        return { dados: { encerradas: await comPontos(encerradas, pontos), haMais } };
      }
      const { salas: abertas, semIncus } = await salas.abertas(); // antes: a consulta ao Incus encerra as que sumiram
      const { salas: encerradas, haMais } = await salas.encerradas();
      return {
        dados: {
          abertas: await comPontos(abertas.map((sala) => paraTela(sala, usuario, porQueNaoGuardou(sala.id))), pontos),
          semIncus,
          encerradas: await comPontos(encerradas, pontos),
          haMais,
        },
      };
    },
  },
  'salas/:sala': {
    async PATCH({ salas }, { ids: [id], dados: { tetoUsd } }) {
      await salas.mudarTeto(id!, tetoUsd);
    },
  },
  'salas/:sala/conversa': {
    async GET({ salas, chat }, { req, ids: [id] }) {
      if (!(await salas.existe(id!))) throw new ErroDeAcesso(SALA_NAO_ENCONTRADA);
      const desde = lerConsulta(req).get('desde') ?? '0';
      if (!/^\d+$/.test(desde) || !Number.isSafeInteger(Number(desde))) return recusa(400, '`desde` deve ser um número inteiro, a partir de 0.');
      return { dados: await chat.lerGuardada(id!, Number(desde)) };
    },
  },
  'salas/:sala/pontos': {
    async GET({ salas, pontos }, { ids: [id] }) {
      if (!(await salas.existe(id!))) throw new ErroDeAcesso(SALA_NAO_ENCONTRADA);
      return { dados: await pontos.paraAdministracao(id!) };
    },
  },
  'salas/:sala/pontos/:numero/retirada': { // o ponto volta para quem abriu a sala, também na encerrada
    async POST({ salas, pontos, chat }, { ids: [id, numero] }) {
      if (!(await salas.existe(id!))) throw new ErroDeAcesso(SALA_NAO_ENCONTRADA);
      await pontos.cancelar(id!, /^\d+$/.test(numero!) ? Number(numero) : NaN);
      chat.avisarPontos(id!);
    },
  },
};

const MOLDES = Object.entries(ROTAS_DA_ADMINISTRACAO).map(([padrao, metodos]) => (
  { molde: new RegExp(`^${PREFIXO}${padrao.replace(/:\w+/g, '([^/]+)')}$`), metodos }
));

/** A do endereço pedido, com os métodos dela; vazio se não houver nenhuma. */
export function rotasDaAdministracao(
  d: DependenciasDaAdministracao, recurso: string, req: IncomingMessage, res: ServerResponse,
): Record<string, Record<string, () => Promise<void>>> {
  for (const { molde, metodos } of MOLDES) {
    const ids = molde.exec(recurso)?.slice(1);
    if (!ids) continue;
    const prontos = Object.entries(metodos).map(([metodo, tratar]) => [metodo, () => atender(d, metodo, tratar, ids, req, res)]);
    return { [recurso]: Object.fromEntries(prontos) };
  }
  return {};
}

async function atender(
  d: DependenciasDaAdministracao, metodo: string, tratar: Tratar, ids: string[], req: IncomingMessage, res: ServerResponse,
): Promise<void> {
  const corpo = metodo === 'GET' ? '' : await lerCorpo(req, LIMITE_DO_CORPO);
  // O corpo pode demorar o quanto quem pede quiser: nesse tempo, a pessoa pode ter deixado de ser administradora.
  if (d.acesso.queda.aborted) return responderJson(res, 401, { erro: SEM_SESSAO });
  if (corpo === undefined) return responderJson(res, 413, { erro: 'O pedido é grande demais.' });
  const dados = metodo === 'POST' || metodo === 'PATCH' ? lerObjeto(corpo) : {};
  if (!dados) return responderJson(res, 400, { erro: 'O pedido é inválido.' });
  let resposta: Resposta;
  try {
    resposta = await tratar(d, { req, ids, dados });
  } catch (erro) {
    resposta = recusaDoErro(erro);
  }
  if (resposta) responderJson(res, resposta.status ?? 200, resposta.dados, resposta.cabecalhos);
  else res.writeHead(204).end();
}

/** `avisos`: o que não impede salvar, para quem salvou saber. `id`: o do projeto que vai ser alterado. */
async function conferirAntesDeSalvar(
  { projetos, conferirCadastro, acesso }: DependenciasDaAdministracao, dados: Record<string, unknown>, id?: string,
): Promise<{ recusado?: Resposta; avisos: string[]; acesso?: AcessoConferido }> {
  const { problemas, acesso: conferido } = await conferirCadastro(...await projetos.aConferir(dados as Partial<DadosDoProjeto>, id));
  if (acesso.queda.aborted) return { recusado: recusa(401, SEM_SESSAO), avisos: [] }; // a conferência também demora
  const impedem = problemas.filter(({ impede }) => impede).map(({ campo, erro }) => ({ campo, erro }));
  const [primeiro] = impedem;
  if (primeiro) return { recusado: { status: 400, dados: { ...primeiro, problemas: impedem } }, avisos: [] };
  return { avisos: problemas.map(({ erro }) => erro), acesso: conferido };
}

/** O projeto já está salvo: o que impedir o preparo vira aviso, e o administrador pode pedi-lo depois. */
async function comecarPreparo({ preparos }: DependenciasDaAdministracao, id: string): Promise<string[]> {
  try {
    await preparos.pedir(id, 'completo');
    return [];
  } catch (erro) {
    if (!(erro instanceof ErroDePreparo)) console.error('O preparo do projeto %s não pôde ser pedido: %s', id, resumirFalha(erro));
    return [`O projeto foi salvo, mas o preparo não começou. ${erro instanceof ErroDePreparo ? erro.message : 'Peça-o de novo na lista de projetos.'}`];
  }
}

async function cancelarPreparo({ preparos }: DependenciasDaAdministracao, id: string): Promise<void> {
  await preparos.cancelar(id).catch((erro: unknown) => {
    if (!(erro instanceof ErroDePreparo)) throw erro; // não havia nenhum
  });
}

/** Os que são para quem administra corrigir; os outros seguem para o servidor. */
function recusaDoErro(erro: unknown): Resposta {
  if (erro instanceof ErroDeSegredoIlegivel) return recusa(409, erro.message);
  if (erro instanceof ErroDeProjeto && erro.campo && (erro.problemas?.length ?? 0) > 1) {
    return { status: 400, dados: { erro: erro.message, campo: erro.campo, problemas: erro.problemas } };
  }
  if (erro instanceof ErroDeProjeto) return recusa(erro.campo ? 400 : 404, erro.message, erro.campo);
  if (erro instanceof ErroDeUsuarioInexistente) return recusa(404, erro.message);
  if (erro instanceof ErroDeProtecao) return recusa(409, erro.message, erro.campo);
  if (erro instanceof ErroDeUsuario) return recusa(400, erro.message, erro.campo);
  if (erro instanceof ErroDePonto) return recusa(erro.status, erro.message);
  if (erro instanceof ErroDeConhecimento) return recusa(erro.status, erro.message);
  if (erro instanceof ErroDePreparo) return recusa(erro.status, erro.message, erro.campo);
  if (erro instanceof ErroDeTeto) return recusa(400, erro.message, 'tetoUsd');
  throw erro;
}

/** `campo`: ao lado de qual a tela mostra o erro. */
function recusa(status: number, erro: string, campo?: string, cabecalhos?: Record<string, string>) {
  return { status, dados: { erro, ...(campo && { campo }) }, cabecalhos };
}

/** Quem usa a sessão aberta de outra pessoa não pode trocar a senha dela, nem descobri-la por tentativas. */
async function conferirSenhaAtual({ usuarios, limite, acesso }: DependenciasDaAdministracao, req: IncomingMessage, senhaAtual: unknown) {
  const { email } = acesso.sessao.usuario;
  const naoConfere = recusa(400, 'A senha atual não confere.', 'senhaAtual');
  if (typeof senhaAtual !== 'string' || !senhaAtual) return naoConfere;
  const tentativa = await conferirComLimite(limite, req, email, () => usuarios.autenticar(email, senhaAtual));
  if (tentativa.esperaS !== undefined) {
    return recusa(429, 'Muitas tentativas. Espere alguns minutos e tente de novo.', 'senhaAtual', { 'Retry-After': String(tentativa.esperaS) });
  }
  return tentativa.resultado ? undefined : naoConfere;
}

/** Junta a cada sala a contagem dela; falta na que não tem ponto nem mudança fora da lista. */
async function comPontos<T extends { id: string }>(salas: T[], pontos: Pick<Pontos, 'contar'>) {
  const contagens = await pontos.contar(salas.map(({ id }) => id));
  return salas.map((sala) => ({ ...sala, ...(contagens.has(sala.id) && { pontos: contagens.get(sala.id) }) }));
}

/** Campo a campo, como na lista do cliente. O que for `undefined` não vai na resposta. */
function paraTela(sala: SalaAberta, usuario: Usuario, naoGuardou: string | undefined) {
  const { id, projetoId, projetoNome, donoId, donoNome, estado, branch, commit, motivoDaFalha, criadaEm, usadaEm, tetoUsd, gastoUsd } = sala;
  const { branchNoGithub, atrasoDaBranch } = sala;
  return {
    id, projetoId, projetoNome, donoNome, minha: donoId === usuario.id, estado, branch, commit, motivoDaFalha, criadaEm, usadaEm, tetoUsd, gastoUsd,
    ...(donoId === undefined && { semDono: true }),
    naoGuardou, branchNoGithub, atrasoDaBranch,
  };
}

function lerObjeto(corpo: string): Record<string, unknown> | undefined {
  try {
    const dados: unknown = JSON.parse(corpo);
    return eObjeto(dados) ? dados : undefined;
  } catch {
    return undefined;
  }
}
