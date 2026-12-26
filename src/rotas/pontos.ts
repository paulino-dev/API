import type { IncomingMessage, ServerResponse } from 'node:http';
import { LIMITES_DOS_PONTOS as LIMITES } from '../../agente/src/pontos.ts';
import type { Chat } from '../chat/chat.js';
import { lerConsulta } from '../chat/rotas.js';
import { lerCorpo } from '../corpo-do-pedido.js';
import { eObjeto } from '../json.js';
import { eNumeroDaSala } from '../pontos/filtro.js';
import { abrirImagem, type QualImagem } from '../pontos/imagens.js';
import { ErroDePonto, type Pontos } from '../pontos/pontos.js';
import { responderJson } from '../resposta-json.js';
import { SALA_NAO_ENCONTRADA, type Salas } from '../salas/salas.js';
import type { Acesso } from './sessao.js';

const PRAZO_DA_BUSCA_MS = 15_000; // a última mudança pode ainda estar trazendo as imagens
const SO_QUEM_ABRIU = 'Só quem abriu a sala pode fazer isso.';
const ESPERE = 'Espere o agente terminar.';
const SEM_LIGACAO = 'Sem ligação com a sala. Tente de novo em instantes.';

export interface DependenciasDosPontos {
  pontos: Pontos;
  salas: Pick<Salas, 'podeAcessar' | 'eDeQuemAbriu' | 'existe' | 'situacao'>;
  chat: Pick<Chat, 'ocupada' | 'avisarPontos'>;
  /** Traz o que falta da VM: `false` sem ligação com ela. Lança se não der. */
  buscarPontos: (salaId: string, prazoMs: number) => Promise<boolean>;
  pastaDeDados: string;
  acesso: Acesso;
  usou: (salaId: string) => void;
}

type Dados = Record<string, unknown> & { revisao: number };
interface Opcoes { comOAgente?: true; semRevisao?: true; buscarAntes?: true }

/** A revisão da lista, na sala. Quem abriu mexe nela; o administrador só lê a dos outros. */
export function rotasDosPontos(d: DependenciasDosPontos, req: IncomingMessage, res: ServerResponse) {
  const { usuario } = d.acesso.sessao;
  const id = lerConsulta(req).get('sala') ?? '';
  const recusar = (status: number, erro: string, campo?: string) => responderJson(res, status, { erro, ...(campo && { campo }) });

  /** Parada, ela não tem agente trabalhando nem nada a trazer. */
  async function estaNoAr(): Promise<boolean> {
    const { pausada, desligada } = await d.salas.situacao(id);
    return !pausada && !desligada;
  }

  /** Sem saber, com a sala no ar, vale o pior: ele usaria um número de ponto que a tela acabou de usar. */
  const agenteTrabalhando = async () => d.chat.ocupada(id) ?? (await estaNoAr());

  async function trouxeTudo(): Promise<boolean> {
    try {
      return (await d.buscarPontos(id, PRAZO_DA_BUSCA_MS)) || !(await estaNoAr());
    } catch {
      return false; // o motivo já está no log
    }
  }

  const acao = (mudar: (dados: Dados) => Promise<void>, { comOAgente, semRevisao, buscarAntes }: Opcoes = {}) => ({
    async POST() {
      const corpo = await lerCorpo(req);
      if (!(await d.salas.podeAcessar(usuario, id))) return recusar(404, SALA_NAO_ENCONTRADA);
      if (!(await d.salas.eDeQuemAbriu(usuario, id))) return recusar(403, SO_QUEM_ABRIU);
      if (corpo === undefined) return recusar(413, 'O pedido é grande demais.');
      const dados = lerDados(corpo);
      if (!dados || !(semRevisao || Number.isSafeInteger(dados.revisao))) return recusar(400, 'O pedido é inválido.');
      if (!comOAgente && (await agenteTrabalhando())) return recusar(409, ESPERE);
      if (buscarAntes) {
        if (!(await trouxeTudo())) return recusar(503, SEM_LIGACAO);
        if (await agenteTrabalhando()) return recusar(409, ESPERE); // pode ter começado durante a busca
      }
      try {
        await mudar(dados as Dados);
      } catch (erro) {
        if (!(erro instanceof ErroDePonto)) throw erro;
        return recusar(erro.status, erro.message, erro.campo);
      }
      d.usou(id);
      d.chat.avisarPontos(id);
      res.writeHead(204).end();
    },
  });

  // `Pontos` confere o tipo e o valor de cada um.
  const { pontos } = d;
  return {
    'api/sala/pontos': {
      async GET() {
        if (!(await d.salas.podeAcessar(usuario, id))) return recusar(404, SALA_NAO_ENCONTRADA);
        const [lista, podeMexer] = await Promise.all([pontos.daSala(id), d.salas.eDeQuemAbriu(usuario, id)]);
        responderJson(res, 200, { ...lista, podeMexer });
      },
    },
    'api/sala/pontos/incluir': acao(({ mudanca, revisao }) => pontos.incluir(id, mudanca as number, revisao), { buscarAntes: true }),
    'api/sala/pontos/editar': acao(({ numero, titulo, descricao, revisao }) => (
      pontos.editar(id, numero as number, { titulo, descricao } as { titulo?: string; descricao?: string }, revisao))),
    'api/sala/pontos/remover': acao(({ numero, revisao }) => pontos.remover(id, numero as number, revisao)),
    'api/sala/pontos/enviar': acao(({ numeros, revisao }) => pontos.enviar(id, numeros as number[], revisao), { buscarAntes: true }),
    'api/sala/pontos/cancelar': acao(({ numero }) => pontos.cancelar(id, numero as number), { comOAgente: true, semRevisao: true }),
    'api/sala/pontos/imagem': {
      async GET() {
        const podeVer = (await d.salas.podeAcessar(usuario, id)) || (usuario.papel === 'administrador' && (await d.salas.existe(id)));
        if (!podeVer) return recusar(404, SALA_NAO_ENCONTRADA);
        const qual = lerImagem(lerConsulta(req));
        if (!qual) return recusar(400, 'O pedido é inválido.');
        const imagem = await abrirImagem(d.pastaDeDados, id, qual);
        if (!imagem) return recusar(404, 'Esta imagem não foi guardada.');
        // Veio de uma VM: o navegador não pode tomá-la por outra coisa.
        res.writeHead(200, {
          'Content-Type': 'image/png', 'Content-Length': imagem.length, 'X-Content-Type-Options': 'nosniff', 'Cache-Control': 'private',
        }).end(imagem);
      },
    },
  };
}

function lerImagem(consulta: URLSearchParams): QualImagem | undefined {
  const inteiro = (nome: string) => (/^\d{1,9}$/.test(consulta.get(nome) ?? '') ? Number(consulta.get(nome)) : NaN);
  const [mudanca, tela, momento] = [inteiro('mudanca'), inteiro('tela'), consulta.get('momento')];
  if (!eNumeroDaSala(mudanca) || !(tela < LIMITES.telas) || (momento !== 'antes' && momento !== 'depois')) return undefined;
  return { mudanca, tela, momento };
}

function lerDados(corpo: string): Record<string, unknown> | undefined {
  try {
    const dados: unknown = JSON.parse(corpo);
    return eObjeto(dados) ? dados : undefined;
  } catch {
    return undefined;
  }
}
