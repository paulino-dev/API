import type { IncomingMessage, ServerResponse } from 'node:http';
import { eObjeto } from '../json.js';
import { responderJson } from '../resposta-json.js';
import { eIdDeSala } from '../salas/configuracao-da-sala.js';
import type { Endereco, Sala } from '../salas/gerente.js';
import type { Chat } from './chat.js';
import type { Demonstracao } from '../demonstracao.js';
import { CABECALHOS_DO_SSE, transmitir } from './sse.js';

const LIMITE_DO_CORPO = 64 * 1024;
const LIMITE_DO_TEXTO = 8000; // o mesmo do serviço do agente

const RECUSAS = {
  ocupado: [409, 'O agente ainda está trabalhando no pedido anterior.'],
  teto: [402, 'O limite de uso desta sala foi atingido.'],
  indisponivel: [503, 'O agente está indisponível. Tente de novo em instantes.'],
} as const;

export interface SalaPronta { sala: Sala; endereco: Endereco }

export interface DependenciasDasRotas {
  chat: Chat;
  salaPronta: () => Promise<SalaPronta | undefined>; // pode vir da memória
  consultarSalaPronta: () => Promise<SalaPronta | undefined>; // sempre consulta
  intervaloDoComentarioMs?: number;
  demonstracao?: Demonstracao; // só o que a tela usa
}

export function rotasDoChat(d: DependenciasDasRotas, req: IncomingMessage, res: ServerResponse) {
  const recusar = (status: number, erro: string) => responderJson(res, status, { erro });

  /**
   * A tela diz de que sala é: os números dos eventos recomeçam em cada uma. Se ela não for a que está pronta,
   * responde e devolve `undefined`.
   */
  async function exigirSala(): Promise<SalaPronta | undefined> {
    const id = lerConsulta(req).get('sala') ?? '';
    if (!eIdDeSala(id)) return void recusar(400, 'Informe a sala em `sala`.');
    let pronta;
    try {
      pronta = await d.salaPronta();
      // A memória pode ser de antes de a sala ficar pronta, e o navegador não tenta de novo depois de um 409.
      if (pronta?.sala.id !== id) pronta = await d.consultarSalaPronta();
    } catch {
      // Quem consulta já registrou a falha.
      return void recusar(503, 'Não foi possível consultar a sala. Tente de novo em instantes.');
    }
    if (pronta?.sala.id === id) return pronta;
    recusar(409, pronta ? 'Esta conversa é de uma sala que já foi encerrada.' : 'Não há sala pronta para conversar.');
    return undefined;
  }

  const { demonstracao } = d;
  return {
    // Fica aqui pela conferência de sala, que é a mesma da conversa.
    ...(demonstracao && {
      'api/sala/demonstracao': {
        async GET() {
          if (await exigirSala()) responderJson(res, 200, demonstracao);
        },
      },
    }),
    'api/sala/chat': {
      async POST() {
        const corpo = await lerCorpo(req);
        if (corpo === undefined) return recusar(413, 'O pedido é grande demais.');
        const texto = lerTexto(corpo);
        if (texto === undefined) return recusar(400, 'Escreva um pedido de 1 a 8.000 caracteres.');
        const pronta = await exigirSala();
        if (!pronta) return;
        const resposta = await d.chat.pedir(pronta.sala, pronta.endereco, texto);
        if (resposta !== 'aceito') {
          const [status, erro] = RECUSAS[resposta];
          return recusar(status, erro);
        }
        res.writeHead(202).end();
      },
    },
    'api/sala/chat/interromper': {
      async POST() {
        const pronta = await exigirSala();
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
          (receber, avisos) => d.chat.assinar(pronta.sala, pronta.endereco, desde, receber, avisos),
          d.intervaloDoComentarioMs,
        );
      },
    },
  };
}

function lerConsulta(req: IncomingMessage): URLSearchParams {
  return new URLSearchParams(req.url!.split('?').slice(1).join('?'));
}

/** O navegador, ao reconectar, repete o endereço original; o cabeçalho é que diz onde ele parou. */
function lerDesde(req: IncomingMessage): number | undefined {
  const valor = req.headers['last-event-id'] || lerConsulta(req).get('desde') || '0';
  const desde = Number(valor);
  return /^\d+$/.test(String(valor)) && Number.isSafeInteger(desde) ? desde : undefined;
}

/** Devolve `undefined` se passar do limite; lê até o fim mesmo assim, para o cliente receber a resposta. */
async function lerCorpo(req: IncomingMessage): Promise<string | undefined> {
  const partes: Buffer[] = [];
  let tamanho = 0;
  for await (const parte of req as AsyncIterable<Buffer>) {
    tamanho += parte.length;
    if (tamanho <= LIMITE_DO_CORPO) partes.push(parte);
  }
  return tamanho > LIMITE_DO_CORPO ? undefined : Buffer.concat(partes).toString();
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
