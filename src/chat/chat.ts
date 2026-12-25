import type { Evento, EventoPassageiro } from '../../agente/src/protocolo.ts';
import type { Endereco, Sala } from '../salas/gerente.js';
import type { ClienteDoAgente, RespostaDoPedido } from './cliente-do-agente.js';
import { Historico } from './historico.js';

export interface DependenciasDoChat {
  pastaDeDados: string;
  conectar: (sala: Sala, endereco: Endereco) => ClienteDoAgente;
  limiteDoHistorico?: number; // por sala, em bytes
}

const PRAZO_DA_GRAVACAO_MS = 2000; // depois dele, a entrega não espera mais o disco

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

interface Entrega {
  evento: Evento;
  pronta: boolean;
  guardar: boolean; // na memória, para as telas que entrarem depois
}

interface Conversa {
  endereco: Endereco;
  cliente: ClienteDoAgente;
  parar(): void;
  historico: Historico;
  fila: Entrega[]; // o que chegou e ainda não foi entregue, na ordem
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
    this.fechar(salaId);
  }

  get salasAbertas(): string[] {
    return [...this.conversas.keys()];
  }

  /**
   * Fecha as conversas de salas que não existem mais. `abertas` é o que `salasAbertas` dizia antes de a listagem
   * começar: uma sala aberta durante ela pode faltar sem ter sumido.
   */
  esquecerAusentes(abertas: string[], existentes: string[]): void {
    for (const id of abertas) if (!existentes.includes(id)) this.fechar(id);
  }

  private fechar(salaId: string): void {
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
        endereco, cliente, parar: () => {}, fila: [],
        historico: new Historico(this.d.pastaDeDados, sala.id, this.d.limiteDoHistorico),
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
        if (!('n' in evento)) return this.enfileirar(conversa, evento);
        if (evento.n > historico.ultimo) return this.enfileirar(conversa, evento, historico.gravar(evento));
        // O serviço só manda o que vem depois do último: ele perdeu os dados e recomeçou a contagem.
        if (!avisou) {
          console.error('Sala %s: o agente repetiu o evento %d, e o último é o %d. Ignorado.', salaId, evento.n, historico.ultimo);
        }
        avisou = true;
      },
    });
  }

  /** Entrega depois da gravação, sem passar à frente do que chegou antes. */
  private enfileirar(conversa: Conversa, evento: Evento, gravacao?: Promise<void>): void {
    const entrega: Entrega = { evento, pronta: !gravacao, guardar: gravacao !== undefined };
    conversa.fila.push(entrega);
    if (!gravacao) return this.entregarProntas(conversa);
    const liberar = () => {
      clearTimeout(prazo);
      entrega.pronta = true;
      this.entregarProntas(conversa);
    };
    // Conta da chegada: com o disco parado, as esperas de vários eventos não se somam.
    const prazo = setTimeout(liberar, PRAZO_DA_GRAVACAO_MS).unref();
    void gravacao.then(liberar);
  }

  // O estado da conversa muda junto com a entrega: a tela que entra agora vê o que as outras já viram, e o resto
  // da fila chega a todas.
  private entregarProntas(conversa: Conversa): void {
    while (conversa.fila[0]?.pronta) {
      const { evento, guardar } = conversa.fila.shift()!;
      if (evento.tipo === 'atividade') conversa.atividade = evento;
      else if (evento.tipo === 'parcial') conversa.parcial = evento;
      else if (evento.tipo !== 'entrar') {
        if (guardar) conversa.historico.eventos.push(evento);
        if (evento.tipo !== 'publicada' && evento.tipo !== 'desfeita') conversa.parcial = undefined;
        if (evento.tipo === 'pedido' || evento.tipo === 'fim') conversa.atividade = undefined;
      }
      for (const tela of conversa.telas) entregar(tela, evento);
    }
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
