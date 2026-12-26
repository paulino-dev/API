import type { Evento, EventoGuardado, EventoPassageiro, PontosDoPedido } from '../../agente/src/protocolo.ts';
import type { BuscaDePontos } from '../pontos/busca.js';
import type { Pontos } from '../pontos/pontos.js';
import type { Portao } from '../portao/portao.js';
import type { Endereco, Sala } from '../salas/gerente.js';
import type { ClienteDoAgente, RespostaDoPedido } from './cliente-do-agente.js';
import { Historico, lerParteDaConversa, type ParteDaConversa } from './historico.js';

export interface DependenciasDoChat {
  pastaDeDados: string;
  conectar: (sala: Sala, endereco: Endereco) => ClienteDoAgente;
  contas: Pick<Portao, 'conta' | 'fecharConta'>;
  usou?: (salaId: string) => void; // um pedido enviado daqui foi aceito, ou terminou
  aoMudarCodigo?: (salaId: string) => void; // uma publicação ou um "desfazer" acabou de chegar
  aoPoderMudar?: (salaId: string) => void; // o código pode ter mudado sem que isso fosse dito
  aoPoderAnotar?: (salaId: string) => void; // pode haver anotações novas do agente
  aoPoderHaverPontos?: (salaId: string) => void; // o mesmo, com operações de mudanças e pontos
  pontos?: Pick<BuscaDePontos, 'buscarAgora'> & Pick<Pontos, 'paraAgente'>; // a lista que vai com cada pedido
  limiteDoHistorico?: number; // por sala, em bytes
  esperaDaReposicaoMs?: number;
  esperaDoPedidoMs?: number;
}

const MENOR_SALDO_USD = 0.01; // o mesmo do agente: com menos, nenhum pedido chega ao fim
const ESPERA_DA_REPOSICAO_MS = 5000; // ao ligar, o agente manda o que faltou, sem dizer onde termina
const ESPERA_DO_PEDIDO_MS = 20_000; // do aceite ao evento dele; a tela espera o mesmo
const PRAZO_DOS_PONTOS_MS = 5000; // antes de cada pedido
const PRAZO_DA_GRAVACAO_MS = 2000; // depois dele, a entrega não espera mais o disco

/** O que a tela precisa saber além dos eventos. */
export interface AvisosDaTela {
  conexao?(agente: boolean): void; // ao assinar e a cada mudança
  encerrar?(): void; // a sala acabou ou foi pausada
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
  endereco?: Endereco; // falta na sala pausada
  cliente: ClienteDoAgente;
  parar(): void;
  historico: Historico;
  fila: Entrega[]; // o que chegou e ainda não foi entregue, na ordem
  telas: Set<Tela>;
  recebido: number; // o `n` do último evento que chegou, gravado ou não
  gastoUsd: number; // da sala, no último `fim`
  acerto?: Promise<void>; // o `fim` que espera a conta; o que chega depois é gravado depois dele
  conectado: boolean;
  conectadoDesde: number;
  ocupada: boolean; // chegou um `pedido` cujo `fim` ainda não chegou
  enviando: number; // pedidos daqui a caminho do agente
  enviados: number; // pedidos daqui cujo evento `pedido` ainda não chegou
  aceitoEm: number; // quando o agente aceitou o último
  aceito: boolean; // o agente aceitou um pedido, e o `fim` dele ainda não contou como uso; ele atende um por vez
  daqui: boolean; // o que está em andamento é um deles
  atividade?: EventoPassageiro;
  parcial?: EventoPassageiro;
}

/** Guarda a conversa de cada sala, por uma assinatura só no serviço do agente, e a entrega às telas. */
export class Chat {
  private readonly conversas = new Map<string, Conversa>();
  // Uma consulta iniciada antes do fim da sala não pode trazê-la de volta. Os ids não se repetem.
  private readonly encerradas = new Set<string>();
  private readonly pausadas = new Set<string>();

  constructor(private readonly d: DependenciasDoChat) {}

  /** Passa a guardar a conversa, mesmo sem nenhuma tela. */
  acompanhar(sala: Sala, endereco: Endereco): void {
    this.abrir(sala, endereco);
  }

  /** `autor`: o nome de quem escreve, se não for quem abriu a sala. */
  async pedir(sala: Sala, endereco: Endereco, texto: string, autor?: string): Promise<RespostaDoPedido> {
    const conversa = this.abrir(sala, endereco);
    if (!conversa) return 'indisponivel';
    conversa.enviando++; // a lista de pontos vai com ele: ninguém pode mexer nela a partir daqui
    try {
      return await this.enviar(conversa, sala, texto, autor);
    } finally {
      conversa.enviando--;
    }
  }

  private async enviar(conversa: Conversa, sala: Sala, texto: string, autor?: string): Promise<RespostaDoPedido> {
    const pontos = await this.pontosParaPedido(sala.id);
    const conta = await this.d.contas.conta(sala.id);
    // A sala pode ter sido pausada ou encerrada durante a espera.
    if (!conta || this.conversas.get(sala.id) !== conversa || !conversa.endereco) return 'indisponivel';
    const saldoUsd = conta.tetoUsd - conta.gastoUsd;
    if (saldoUsd < MENOR_SALDO_USD) return 'teto';
    conversa.enviados++; // antes: o evento pode chegar antes da resposta
    const resposta = await conversa.cliente.pedir(texto, saldoUsd, { ...(pontos && { pontos }), ...(autor !== undefined && { autor }) });
    if (resposta === 'aceito') {
      conversa.aceito = true;
      conversa.aceitoEm = performance.now();
      this.d.usou?.(sala.id);
    } else if (conversa.enviados > 0) conversa.enviados--;
    else conversa.daqui = false;
    return resposta;
  }

  /**
   * A lista toma o lugar da que o agente tem. Sem ter trazido o que faltava, ela o faria esquecer o ponto que acabou de registrar,
   * e registrá-lo de novo: nesse caso não vai nenhuma, e ele fica com a dele.
   */
  private async pontosParaPedido(salaId: string): Promise<PontosDoPedido | undefined> {
    const { pontos } = this.d;
    const emDia = await pontos?.buscarAgora(salaId, PRAZO_DOS_PONTOS_MS).catch(() => false); // a falha já está no log
    return emDia ? pontos!.paraAgente(salaId) : undefined;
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

  /** Diz às telas que a lista de pontos mudou. */
  avisarPontos(salaId: string): void {
    const conversa = this.conversas.get(salaId);
    if (conversa) this.enfileirar(conversa, { tipo: 'pontos' });
  }

  /** Uma parte da conversa guardada, também de sala encerrada. `desde`: a `proxima` da parte anterior. */
  lerGuardada(salaId: string, desde: number): Promise<ParteDaConversa> {
    return lerParteDaConversa(this.d.pastaDeDados, salaId, desde);
  }

  /** Se há um pedido em andamento, ou sendo enviado daqui; `undefined` sem ligação com o agente, ou recém-ligado a ele. */
  ocupada(salaId: string): boolean | undefined {
    const conversa = this.conversas.get(salaId);
    const espera = this.d.esperaDaReposicaoMs ?? ESPERA_DA_REPOSICAO_MS;
    if (!conversa?.conectado || performance.now() - conversa.conectadoDesde < espera) return undefined;
    // O evento de um pedido aceito pode nunca chegar.
    const vaiComecar = conversa.enviados > 0 && performance.now() - conversa.aceitoEm < (this.d.esperaDoPedidoMs ?? ESPERA_DO_PEDIDO_MS);
    return conversa.ocupada || conversa.enviando > 0 || vaiComecar;
  }

  /** Quem fala com o agente da sala, enquanto houver ligação com ele. */
  cliente(salaId: string): ClienteDoAgente | undefined {
    const conversa = this.conversas.get(salaId);
    return conversa?.conectado ? conversa.cliente : undefined;
  }

  /** Solta a VM, que vai ser congelada. Até `retomar`, nada volta a se ligar a ela. */
  pausar(salaId: string): void {
    this.pausadas.add(salaId);
    const conversa = this.conversas.get(salaId);
    if (!conversa) return;
    conversa.parar();
    conversa.endereco = undefined;
    this.mudarConexao(conversa, false);
    fecharTelas(conversa);
  }

  retomar(sala: Sala, endereco: Endereco): void {
    this.pausadas.delete(sala.id);
    this.acompanhar(sala, endereco);
  }

  /** A conversa continua gravada. */
  encerrar(salaId: string): void {
    this.encerradas.add(salaId);
    const conversa = this.conversas.get(salaId);
    if (!conversa) return;
    this.conversas.delete(salaId);
    conversa.parar();
    fecharTelas(conversa);
  }

  private abrir(sala: Sala, endereco: Endereco): Conversa | undefined {
    if (this.encerradas.has(sala.id) || this.pausadas.has(sala.id)) return undefined;
    let conversa = this.conversas.get(sala.id);
    if (conversa?.endereco?.host === endereco.host && conversa.endereco.porta === endereco.porta) return conversa;

    const cliente = this.d.conectar(sala, endereco);
    if (conversa) {
      // A VM mudou de endereço, ou voltou da pausa: troca a conexão e mantém as telas.
      conversa.parar();
      this.mudarConexao(conversa, false);
      Object.assign(conversa, { cliente, endereco });
    } else {
      const historico = new Historico(this.d.pastaDeDados, sala.id, this.d.limiteDoHistorico);
      conversa = {
        endereco, cliente, parar: () => {}, fila: [], historico, telas: new Set(), conectado: false, conectadoDesde: 0,
        enviando: 0, enviados: 0, aceitoEm: -Infinity, aceito: false, daqui: false,
        ocupada: historico.eventos.findLast(({ tipo }) => tipo === 'pedido' || tipo === 'fim')?.tipo === 'pedido',
        recebido: historico.ultimo,
        gastoUsd: historico.eventos.findLast((evento) => evento.tipo === 'fim')?.custoDaSalaUsd ?? 0,
      };
      this.conversas.set(sala.id, conversa);
    }
    conversa.parar = this.assinarOServico(sala.id, conversa);
    // O último aviso pode ter se perdido numa queda. Com um pedido em andamento, o `fim` dele ainda vem.
    if (conversa.recebido > 0 && !conversa.ocupada) protegido(() => this.d.aoPoderMudar?.(sala.id));
    return conversa;
  }

  private assinarOServico(salaId: string, conversa: Conversa): () => void {
    let avisou = false;
    return conversa.cliente.acompanhar({
      ultimo: () => conversa.recebido,
      aoMudarConexao: (conectado) => {
        avisou = false;
        // Ao conectar, o serviço manda de novo o que estiver em andamento.
        if (conectado) conversa.atividade = conversa.parcial = undefined;
        this.mudarConexao(conversa, conectado);
        if (!conectado) return;
        protegido(() => this.d.aoPoderAnotar?.(salaId));
        protegido(() => this.d.aoPoderHaverPontos?.(salaId));
      },
      receber: (evento) => {
        if (evento.tipo === 'pontos') return protegido(() => this.d.aoPoderHaverPontos?.(salaId)); // as telas são avisadas depois da busca
        if (!('n' in evento)) return this.enfileirar(conversa, evento);
        if (evento.n > conversa.recebido) {
          conversa.recebido = evento.n;
          this.anotarAndamento(salaId, conversa, evento);
          if (evento.tipo === 'publicada' || evento.tipo === 'desfeita') protegido(() => this.d.aoMudarCodigo?.(salaId));
          // Uma publicação que não subiu, ou interrompida, pode ter ficado.
          if (evento.tipo === 'fim') {
            protegido(() => this.d.aoPoderMudar?.(salaId));
            protegido(() => this.d.aoPoderAnotar?.(salaId));
            protegido(() => this.d.aoPoderHaverPontos?.(salaId));
          }
          return this.guardar(salaId, conversa, evento);
        }
        // O serviço só manda o que vem depois do último: ele perdeu os dados e recomeçou a contagem.
        if (!avisou) {
          console.error('Sala %s: o agente repetiu o evento %d, e o último é o %d. Ignorado.', salaId, evento.n, conversa.recebido);
        }
        avisou = true;
      },
    });
  }

  /** Os eventos vêm da VM, que pode inventá-los: só o `fim` de um pedido enviado daqui conta como uso, e uma vez. */
  private anotarAndamento(salaId: string, conversa: Conversa, { tipo }: EventoGuardado): void {
    if (tipo === 'pedido') {
      conversa.ocupada = true;
      conversa.daqui = conversa.enviados > 0;
      if (conversa.daqui) conversa.enviados--;
    } else if (tipo === 'fim') {
      conversa.ocupada = false;
      if (conversa.daqui && conversa.aceito) {
        conversa.aceito = false;
        this.d.usou?.(salaId);
      }
      conversa.daqui = false;
    }
  }

  /** Os valores de custo do agente vêm de dentro da VM: valem os do portão, que é quem conta o gasto. */
  private async acertar(salaId: string, conversa: Conversa, fim: EventoGuardado): Promise<EventoGuardado> {
    let total = conversa.gastoUsd;
    try {
      total = (await this.d.contas.fecharConta(salaId))?.gastoUsd ?? total;
    } catch (erro) {
      console.error('Sala %s: o custo do pedido não pôde ser lido, e entra no do próximo: %s', salaId, (erro as Error).message);
    }
    const custoUsd = total - conversa.gastoUsd;
    conversa.gastoUsd = total;
    return { ...fim, custoUsd, custoDaSalaUsd: total } as EventoGuardado;
  }

  private enfileirar(conversa: Conversa, evento: EventoPassageiro): void {
    conversa.fila.push({ evento, pronta: true, guardar: false });
    this.entregarProntas(conversa);
  }

  /** Entrega depois da gravação, sem passar à frente do que chegou antes. */
  private guardar(salaId: string, conversa: Conversa, evento: EventoGuardado): void {
    const entrega: Entrega = { evento, pronta: false, guardar: true };
    conversa.fila.push(entrega);
    if (evento.tipo === 'fim') {
      conversa.acerto = (conversa.acerto ?? Promise.resolve()).then(async () => {
        entrega.evento = await this.acertar(salaId, conversa, evento);
      });
    }
    const { acerto } = conversa;
    if (!acerto) return this.gravar(conversa, entrega);
    void acerto.then(() => {
      if (conversa.acerto === acerto) conversa.acerto = undefined;
      this.gravar(conversa, entrega);
    });
  }

  private gravar(conversa: Conversa, entrega: Entrega): void {
    const gravacao = conversa.historico.gravar(entrega.evento as EventoGuardado);
    entrega.guardar = gravacao !== undefined;
    let prazo: NodeJS.Timeout | undefined;
    const liberar = () => {
      clearTimeout(prazo);
      entrega.pronta = true;
      this.entregarProntas(conversa);
    };
    if (!gravacao) return liberar();
    // Conta da chegada: com o disco parado, as esperas de vários eventos não se somam.
    prazo = setTimeout(liberar, PRAZO_DA_GRAVACAO_MS).unref();
    void gravacao.then(liberar);
  }

  // O estado da conversa muda junto com a entrega: a tela que entra agora vê o que as outras já viram, e o resto
  // da fila chega a todas.
  private entregarProntas(conversa: Conversa): void {
    while (conversa.fila[0]?.pronta) {
      const { evento, guardar } = conversa.fila.shift()!;
      if (evento.tipo === 'atividade') conversa.atividade = evento;
      else if (evento.tipo === 'parcial') conversa.parcial = evento;
      else if ('n' in evento) {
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
    conversa.conectadoDesde = performance.now();
    for (const tela of conversa.telas) avisarDaConexao(tela, conectado);
  }
}

function fecharTelas({ telas }: Conversa): void {
  for (const tela of telas) protegido(() => tela.avisos.encerrar?.());
  telas.clear();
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

/** Uma tela com defeito não pode atrapalhar as outras, nem quem é avisado de uma mudança. */
function protegido(acao: () => void): void {
  try {
    acao();
  } catch (erro) {
    console.error('Falha ao entregar um evento:', erro);
  }
}
