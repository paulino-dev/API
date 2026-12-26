import type { IncomingMessage, ServerResponse } from 'node:http';
import type { Evento } from '../../agente/src/protocolo.ts';
import { lerCorpo } from '../corpo-do-pedido.js';
import { eObjeto } from '../json.js';
import { responderJson } from '../resposta-json.js';
import type { Acesso } from '../rotas/sessao.js';
import { PAUSADA } from '../salas/conexoes.js';
import { eIdDeSala } from '../salas/configuracao-da-sala.js';
import type { Sala, SalaPronta } from '../salas/gerente.js';
import { SALA_DESLIGADA, SALA_NAO_ENCONTRADA, type Salas } from '../salas/salas.js';
import type { Chat } from './chat.js';
import { CABECALHOS_DO_SSE, transmitir } from './sse.js';

const LIMITE_DO_TEXTO = 8000; // o mesmo do serviço do agente

export const SEM_SESSAO = 'Entre na plataforma para continuar.';
export const OUTRA_SALA = 'Você abriu outra sala neste navegador.';
const SALA_PAUSADA = 'A sala está pausada. Toque em "Continuar" e mande de novo.';
const RECUSAS = {
  ocupado: [409, 'O agente ainda está trabalhando no pedido anterior.'],
  teto: [402, 'O limite de uso desta sala foi atingido.'],
  indisponivel: [503, 'O agente está indisponível. Tente de novo em instantes.'],
} as const;

export interface DependenciasDasRotas {
  chat: Chat;
  salas: Salas;
  acesso: Acesso;
  usou: (salaId: string) => void;
  intervaloDoComentarioMs?: number;
  /** Do projeto da sala: só o que a tela usa, ou `undefined` se ele não tiver. */
  lerDemonstracao: (sala: Sala) => Promise<unknown>;
}

export function rotasDoChat(d: DependenciasDasRotas, req: IncomingMessage, res: ServerResponse) {
  const { sessao: { usuario, salaAtiva }, queda, conexao } = d.acesso;
  const recusar = (status: number, erro: string) => responderJson(res, status, { erro });

  /**
   * A tela diz de que sala é: os números dos eventos recomeçam em cada uma. Se ela não for a ativa da sessão, ou não
   * estiver pronta, responde e devolve `undefined`. A de outra pessoa responde como a que não existe.
   * `emUso`: quem pede é a pessoa, e não a tela sozinha.
   */
  async function exigirSala(emUso = false): Promise<SalaPronta | undefined> {
    const id = lerConsulta(req).get('sala') ?? '';
    if (!eIdDeSala(id)) return void recusar(400, 'Informe a sala em `sala`.');
    if (!(await d.salas.podeAcessar(usuario, id))) return void recusar(404, SALA_NAO_ENCONTRADA);
    if (salaAtiva !== id) return void recusar(409, OUTRA_SALA);
    conexao.usar(id);
    if (emUso) d.usou(id); // já aqui: uma pausa que esteja começando volta atrás
    // A memória pode ser de antes de a sala ficar pronta, e o navegador não tenta de novo depois de um 409.
    const pronta = (await d.salas.destino(id)) ?? (await d.salas.renovarDestino(id));
    // Durante a espera, a sessão pode ter caído ou trocado de sala: quem a perdeu não é mais atendido.
    if (queda.aborted) return void recusar(401, SEM_SESSAO);
    if (conexao.queda.aborted) {
      if (conexao.queda.reason === PAUSADA) return void recusar(409, SALA_PAUSADA);
      const existe = await d.salas.podeAcessar(usuario, id); // também cai quando a sala é encerrada
      return void (existe ? recusar(409, OUTRA_SALA) : recusar(404, SALA_NAO_ENCONTRADA));
    }
    if (pronta) return pronta;
    const { pausada, desligada } = await d.salas.situacao(id);
    recusar(409, desligada ? SALA_DESLIGADA : pausada ? SALA_PAUSADA : 'Não há sala pronta para conversar.');
  }

  return {
    // Fica aqui pela conferência de sala, que é a mesma da conversa.
    'api/sala/demonstracao': {
      async GET() {
        const pronta = await exigirSala();
        if (!pronta) return;
        const demonstracao = await d.lerDemonstracao(pronta.sala);
        if (demonstracao) responderJson(res, 200, demonstracao);
        else recusar(404, 'Este projeto não tem usuários de demonstração.');
      },
    },
    'api/sala/chat': {
      async POST() {
        const corpo = await lerCorpo(req);
        if (corpo === undefined) return recusar(413, 'O pedido é grande demais.');
        const texto = lerTexto(corpo);
        if (texto === undefined) return recusar(400, 'Escreva um pedido de 1 a 8.000 caracteres.');
        const pronta = await exigirSala(true);
        if (!pronta) return;
        const autor = (await d.salas.eDeQuemAbriu(usuario, pronta.sala.id)) ? undefined : usuario.nome;
        const resposta = await d.chat.pedir(pronta.sala, pronta.endereco, texto, autor);
        if (resposta !== 'aceito') {
          const [status, erro] = RECUSAS[resposta];
          return recusar(status, erro);
        }
        res.writeHead(202).end();
      },
    },
    'api/sala/chat/interromper': {
      async POST() {
        const pronta = await exigirSala(true);
        if (!pronta) return;
        try {
          await d.chat.interromper(pronta.sala, pronta.endereco);
        } catch {
          return recusar(...RECUSAS.indisponivel);
        }
        res.writeHead(204).end();
      },
    },
    'api/sala/chat/eventos': {
      async GET() {
        const desde = lerDesde(req);
        if (desde === undefined) return recusar(400, '`desde` deve ser um número inteiro, a partir de 0.');
        const pronta = await exigirSala();
        if (!pronta || res.destroyed) return; // o navegador pode ter saído durante a consulta
        if (req.method === 'HEAD') return void res.writeHead(200, CABECALHOS_DO_SSE).end();
        transmitir(
          res,
          (receber, avisos) => {
            const entregar = usuario.papel === 'administrador' ? receber : (evento: Evento) => receber(semGasto(evento));
            return d.chat.assinar(pronta.sala, pronta.endereco, desde, entregar, avisos);
          },
          { queda: AbortSignal.any([queda, conexao.queda]), intervaloMs: d.intervaloDoComentarioMs },
        );
      },
    },
  };
}

/** O gasto é assunto da equipe. */
function semGasto(evento: Evento): Evento {
  if (evento.tipo !== 'fim') return evento;
  const { custoUsd: _custo, custoDaSalaUsd: _total, ...resto } = evento;
  return resto as Evento;
}

export function lerConsulta(req: IncomingMessage): URLSearchParams {
  return new URLSearchParams(req.url!.split('?').slice(1).join('?'));
}

/** O navegador, ao reconectar, repete o endereço original; o cabeçalho é que diz onde ele parou. */
function lerDesde(req: IncomingMessage): number | undefined {
  const valor = req.headers['last-event-id'] || lerConsulta(req).get('desde') || '0';
  const desde = Number(valor);
  return /^\d+$/.test(String(valor)) && Number.isSafeInteger(desde) ? desde : undefined;
}

function lerTexto(corpo: string): string | undefined {
  try {
    const dados: unknown = JSON.parse(corpo);
    const texto = eObjeto(dados) ? dados.texto : undefined;
    return typeof texto === 'string' && texto.trim() && texto.length <= LIMITE_DO_TEXTO ? texto : undefined;
  } catch {
    return undefined;
  }
}
