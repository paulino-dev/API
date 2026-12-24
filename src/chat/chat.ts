import type { Evento, EventoPassageiro } from '../../agente/src/protocolo.ts';
import type { Endereco, Sala } from '../salas/gerente.js';
import type { ClienteDoAgente, RespostaDoPedido } from './cliente-do-agente.js';
import { Historico } from './historico.js';

export interface DependenciasDoChat {
  pastaDeDados: string;
  conectar: (sala: Sala, endereco: Endereco) => ClienteDoAgente;
}

/** O que a tela precisa saber além dos eventos. */
export interface AvisosDaTela {
  conexao?(agente: boolean): void; // ao assinar e a cada mudança
  encerrar?(): void; // a sala acabou
}

interface Tela {
  ultimo: number;
  receber(evento: Evento): void;
  avisos: AvisosDaTela;
}

interface Conversa {
  endereco: Endereco;
  cliente: ClienteDoAgente;
  parar(): void;
  historico: Historico;
  telas: Set<Tela>;
  conectado: boolean;
  atividade?: EventoPassageiro;
  parcial?: EventoPassageiro;
}

/** Guarda a conversa de cada sala, por uma assinatura só no serviço do agente, e a entrega às telas. */
export class Chat {
  private readonly conversas = new Map<string, Conversa>();
  // Uma consulta iniciada antes do fim da sala não pode trazê-la de volta. Os ids não se repetem.
  private readonly encerradas = new Set<string>();

  constructor(private readonly d: DependenciasDoChat) {}

  /** Passa a guardar a conversa, mesmo sem nenhuma tela. */
  acompanhar(sala: Sala, endereco: Endereco): void {
    this.abrir(sala, endereco);
  }

  async pedir(sala: Sala, endereco: Endereco, texto: string): Promise<RespostaDoPedido> {
    return (await this.abrir(sala, endereco)?.cliente.pedir(texto)) ?? 'indisponivel';
  }

  /** Lança se o serviço não confirmar. */
  async interromper(sala: Sala, endereco: Endereco): Promise<void> {
    await this.abrir(sala, endereco)?.cliente.interromper();
  }

  /** Entrega antes, de uma vez, os guardados com `n` maior que `desde` e o que está em andamento. */
  assinar(
    sala: Sala,
    endereco: Endereco,
    desde: number,
    receber: (evento: Evento) => void,
    avisos: AvisosDaTela = {},
  ): () => void {
    const conversa = this.abrir(sala, endereco);
    if (!conversa) {
      avisos.encerrar?.();
      return () => {};
    }
    const tela: Tela = { ultimo: desde, receber, avisos };
    // Tudo aqui é síncrono: nenhum evento novo chega entre os guardados e a inclusão da tela.
    avisarDaConexao(tela, conversa.conectado);
    for (const evento of conversa.historico.eventos) entregar(tela, evento);
    if (conversa.atividade) entregar(tela, conversa.atividade);
    if (conversa.parcial) entregar(tela, conversa.parcial);
    conversa.telas.add(tela);
    return () => void conversa.telas.delete(tela);
  }

  /** A conversa continua gravada. */
  encerrar(salaId: string): void {
    this.encerradas.add(salaId);
    const conversa = this.conversas.get(salaId);
    if (!conversa) return;
    this.conversas.delete(salaId);
    conversa.parar();
    for (const tela of conversa.telas) protegido(() => tela.avisos.encerrar?.());
    conversa.telas.clear();
  }

  private abrir(sala: Sala, endereco: Endereco): Conversa | undefined {
    if (this.encerradas.has(sala.id)) return undefined;
    let conversa = this.conversas.get(sala.id);
    if (conversa?.endereco.host === endereco.host && conversa.endereco.porta === endereco.porta) return conversa;

    const cliente = this.d.conectar(sala, endereco);
    if (conversa) {
      // A VM mudou de endereço: troca a conexão e mantém as telas.
      conversa.parar();
      this.mudarConexao(conversa, false);
      Object.assign(conversa, { cliente, endereco });
    } else {
      conversa = {
        endereco, cliente, parar: () => {}, historico: new Historico(this.d.pastaDeDados, sala.id),
        telas: new Set(), conectado: false,
      };
      this.conversas.set(sala.id, conversa);
    }
    conversa.parar = this.assinarOServico(sala.id, conversa);
    return conversa;
  }

  private assinarOServico(salaId: string, conversa: Conversa): () => void {
    const { historico } = conversa;
    let avisou = false;
    return conversa.cliente.acompanhar({
      ultimo: () => historico.ultimo,
      aoMudarConexao: (conectado) => {
        avisou = false;
        // Ao conectar, o serviço manda de novo o que estiver em andamento.
        if (conectado) conversa.atividade = conversa.parcial = undefined;
        this.mudarConexao(conversa, conectado);
      },
      receber: (evento) => {
        if (evento.tipo === 'atividade') conversa.atividade = evento;
        else if (evento.tipo === 'parcial') conversa.parcial = evento;
        else {
          if (evento.n <= historico.ultimo) {
            // O serviço só manda o que vem depois do último: ele perdeu os dados e recomeçou a contagem.
            if (!avisou) {
              console.error('Sala %s: o agente repetiu o evento %d, e o último é o %d. Ignorado.', salaId, evento.n, historico.ultimo);
            }
            avisou = true;
            return;
          }
          historico.acrescentar(evento);
          if (evento.tipo !== 'publicada' && evento.tipo !== 'desfeita') conversa.parcial = undefined;
          if (evento.tipo === 'pedido' || evento.tipo === 'fim') conversa.atividade = undefined;
        }
        for (const tela of conversa.telas) entregar(tela, evento);
      },
    });
  }

  private mudarConexao(conversa: Conversa, conectado: boolean): void {
    if (conversa.conectado === conectado) return;
    conversa.conectado = conectado;
    for (const tela of conversa.telas) avisarDaConexao(tela, conectado);
  }
}

function entregar(tela: Tela, evento: Evento): void {
  if ('n' in evento) {
    if (evento.n <= tela.ultimo) return;
    tela.ultimo = evento.n;
  }
  protegido(() => tela.receber(evento));
}

function avisarDaConexao(tela: Tela, conectado: boolean): void {
  protegido(() => tela.avisos.conexao?.(conectado));
}

/** Uma tela com defeito não pode atrapalhar as outras. */
function protegido(acao: () => void): void {
  try {
    acao();
  } catch (erro) {
    console.error('Falha ao entregar um evento à tela:', erro);
  }
}
