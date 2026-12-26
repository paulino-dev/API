import type { McpSdkServerConfigWithInstance, Query, query, SDKMessage, SDKResultMessage } from '@anthropic-ai/claude-agent-sdk';
import type { Aviso } from './ferramentas.ts';
import { TextoParcial } from './parcial.ts';
import type { PedidoDaSala } from './pontos.ts';
import type { Atividade, Evento, PontosDoPedido } from './protocolo.ts';
import type { Publicador } from './publicacao.ts';
import { RegistroDaConversa, type NovoEvento } from './registro.ts';
import {
  AcompanhamentoDaResposta, atividadeDaFerramenta, AVISO_DE_FALHA, classificarFalha, montarOpcoesDoSdk, naoAdiantaInsistir, perdeuASessao,
  type Desfecho,
} from './sdk.ts';
import { criarFiltro } from './segredos.ts';
import type { ConversaDoServico, ExtrasDoPedido } from './servidor.ts';

export interface OpcoesDaConversa {
  consultar: typeof query;
  publicador?: Pick<Publicador, 'destravar' | 'interromper' | 'haMudancaNaoPublicada' | 'descartarRascunho'>; // falta no preparo, que não tem rascunho
  ferramentas: McpSdkServerConfigWithInstance;
  modelo: string;
  tetoAtingido: () => boolean; // a última chamada foi recusada por isso
  pastaDeEstado: string;
  instrucoes: string;
  pastaDeTrabalho?: string; // sem ela, a do rascunho
  // Um pedido foi aceito e guardado, e ainda não começou; se lançar, ele termina como falho. `pontos`: a lista que veio com ele.
  aoPedir?: (pontos?: PontosDoPedido) => void;
  aoParar?: () => void; // o pedido em andamento foi interrompido, ou o serviço vai encerrar
  ambiente: Record<string, string>; // o processo do SDK só recebe isto
  segredos: string[]; // nunca aparecem em evento nem no log
}

interface Pedido {
  saldoUsd: number; // o que a sala ainda podia gastar quando ele chegou
  custoAntesUsd: number;
  interrompido: boolean;
  voltou?: boolean; // a publicação foi interrompida, e a versão anterior voltou ou não
  parciais: TextoParcial;
  consulta?: Query;
  atividade?: Atividade;
  parcial?: string;
}

const AVISO_DE_DESCARTE = 'Parte da mudança não ficou pronta e foi descartada.';
const AVISO_SEM_RESPOSTA = 'O agente terminou sem escrever uma resposta. Confira a tela ou pergunte de novo.';

const AVISO_DE_VOLTA = 'A última mudança não ficou pronta, e a versão anterior voltou.';
const AVISO_SEM_VOLTA =
  'Não foi possível voltar à versão anterior: a última mudança pode ter ficado, e a aplicação pode estar fora do ar. Fale com a equipe.';

const PEDIDO_DE_PUBLICACAO =
  'O rascunho tem mudança que não foi publicada, e o cliente não a vê. Se ela faz parte do pedido, termine e use ' +
  '`publicar` agora. Se não faz, volte os arquivos ao que estavam. Depois, escreva de novo a resposta final ' +
  'ao cliente, completa, sem mencionar esta mensagem: ele não a viu.';

const PEDIDO_DE_RESPOSTA =
  'O cliente só recebe o seu último texto, e você usou uma ferramenta de anotação ou dos pontos depois de escrever. Escreva agora a resposta final a ele, ' +
  'completa, sem usar ferramentas e sem mencionar esta mensagem nem as anotações. Se registrou um ponto, conte isso ' +
  'numa frase curta.';

/** Na sessão retomada, o modelo ainda se lembra das edições que foram descartadas. Explicado em instrucoes.ts. */
const AVISO_AO_MODELO =
  '[Aviso do sistema: o pedido anterior não terminou. O que não foi publicado foi descartado do rascunho. ' +
  'Confira os arquivos antes de continuar.]';

const AVISO_AO_MODELO_NO_PREPARO =
  '[Aviso do sistema: o pedido anterior não terminou. Confira como ficaram os arquivos, os serviços e a aplicação antes de continuar.]';

const MENOR_ORCAMENTO_USD = 0.01; // o mesmo da plataforma: abaixo disto, o teto conta como atingido
const PRAZO_DA_INTERRUPCAO_MS = 10_000;

/** Um pedido por vez. Tudo o que acontece vira evento, e o que fica no histórico sobrevive a uma queda. */
export class Conversa implements ConversaDoServico {
  private readonly opcoes: OpcoesDaConversa;
  private readonly registro: RegistroDaConversa;
  private readonly limpar: (texto: string) => string;
  private readonly limparParcial: (texto: string) => string;
  private readonly assinantes = new Set<(evento: Evento) => void>();
  private atual: Pedido | undefined;
  private trabalho: Promise<void> = Promise.resolve();
  private encerrando = false;

  private constructor(opcoes: OpcoesDaConversa) {
    this.opcoes = opcoes;
    this.registro = new RegistroDaConversa(opcoes.pastaDeEstado);
    this.limpar = criarFiltro(opcoes.segredos);
    this.limparParcial = criarFiltro(opcoes.segredos, { chegando: true });
  }

  static async abrir(opcoes: OpcoesDaConversa): Promise<Conversa> {
    const conversa = new Conversa(opcoes);
    await opcoes.publicador?.destravar();
    await conversa.fecharPedidoPendente();
    return conversa;
  }

  pedir(texto: string, saldoUsd: number, { pontos, autor }: ExtrasDoPedido = {}): 'aceito' | 'ocupado' | 'teto' {
    if (this.atual || this.encerrando) return 'ocupado';
    if (saldoUsd < MENOR_ORCAMENTO_USD) return 'teto';
    // Sem conseguir gravar, lança: melhor recusar agora do que perder o pedido numa queda.
    this.emitir(this.registro.acrescentar({ tipo: 'pedido', texto: this.limpar(texto), ...(autor && { autor: this.limpar(autor) }) }, { obrigatorio: true }));
    const pedido: Pedido = {
      saldoUsd,
      custoAntesUsd: this.registro.estado.custoDaSalaUsd,
      interrompido: false,
      parciais: new TextoParcial((parcial) => {
        pedido.parcial = this.limparParcial(parcial);
        this.emitir({ tipo: 'parcial', texto: pedido.parcial });
      }),
    };
    this.atual = pedido;
    this.trabalho = this.atender(pedido, texto, pontos)
      .catch((erro: unknown) => this.registrarFalha('Falha ao terminar o pedido', erro))
      .finally(() => {
        if (this.atual === pedido) this.atual = undefined; // já pode ser o pedido seguinte
      });
    return 'aceito';
  }

  /** A mudança que ainda não ficou pronta na tela não é mais esperada, e a versão anterior volta. */
  interromper(): void {
    if (!this.atual || this.atual.interrompido) return;
    this.opcoes.publicador?.interromper();
    this.pararConsulta();
  }

  private pararConsulta(): void {
    const pedido = this.atual;
    if (!pedido || pedido.interrompido) return;
    pedido.interrompido = true;
    this.opcoes.aoParar?.();
    const { consulta } = pedido;
    if (!consulta) return;
    consulta.interrupt().catch((erro: unknown) => {
      this.registrarFalha('A interrupção falhou; encerrando o agente', erro);
      consulta.close();
    });
    // Se o agente não parar por bem, para assim mesmo. Fechar o que já terminou não tem efeito.
    setTimeout(() => consulta.close(), PRAZO_DA_INTERRUPCAO_MS).unref();
  }

  assinar(desde: number, receber: (evento: Evento) => void): () => void {
    const entregar = (evento: Evento) => {
      try {
        receber(evento);
      } catch (erro) {
        this.registrarFalha('Falha ao entregar um evento', erro);
      }
    };
    for (const evento of this.registro.eventos) if (evento.n > desde) entregar(evento);
    if (this.atual?.atividade) entregar({ tipo: 'atividade', atividade: this.atual.atividade });
    if (this.atual?.parcial) entregar({ tipo: 'parcial', texto: this.atual.parcial });
    this.assinantes.add(entregar);
    return () => void this.assinantes.delete(entregar);
  }

  /** Do mais antigo ao mais novo, como foram guardados. */
  get pedidos(): readonly PedidoDaSala[] {
    return this.registro.eventos.filter((evento) => evento.tipo === 'pedido');
  }

  /** Chamado pelas ferramentas. */
  avisar(aviso: Aviso): void {
    if (typeof aviso === 'object') {
      if ('entrar' in aviso) this.emitir({ tipo: 'entrar', perfil: aviso.entrar });
      else if (this.atual) this.atual.voltou = aviso.voltou;
    } else if (aviso === 'publicada' || aviso === 'desfeita') this.guardar({ tipo: aviso });
    else if (aviso === 'pontos') this.emitir({ tipo: 'pontos' });
    else this.mudarAtividade(aviso);
  }

  /** Interrompe o pedido em andamento, espera por ele e não aceita outros. A publicação segue: uma volta poderia ficar pela metade. */
  async encerrar(): Promise<void> {
    this.encerrando = true;
    this.pararConsulta();
    await this.trabalho;
  }

  private async atender(pedido: Pedido, texto: string, pontos?: PontosDoPedido): Promise<void> {
    const inicio = performance.now();
    const avisado = this.avisarDoPedido(pontos);
    this.mudarAtividade('pensando');

    // Sobre o rascunho de um pedido que não terminou, o modelo publicaria o que foi interrompido.
    if (this.registro.estado.descarte === 'pendente') await this.descartarRascunho();
    const desfecho: Desfecho =
      !avisado || this.registro.estado.descarte === 'pendente'
        ? { situacao: 'falhou', aviso: AVISO_DE_FALHA }
        : await this.consultarEPublicar(pedido, texto);

    await pedido.parciais.terminar();
    if (desfecho.resposta?.trim()) this.guardar({ tipo: 'resposta', texto: this.limpar(desfecho.resposta) });
    else if (desfecho.situacao === 'concluido' && this.opcoes.publicador) desfecho.aviso ??= AVISO_SEM_RESPOSTA;
    if (pedido.voltou !== undefined) desfecho.aviso = pedido.voltou ? AVISO_DE_VOLTA : AVISO_SEM_VOLTA;
    const { custoDaSalaUsd } = this.registro.estado;
    // Antes do evento: quem o recebe já pode fazer outro pedido.
    this.atual = undefined;
    this.guardar({
      tipo: 'fim',
      situacao: desfecho.situacao,
      ...(desfecho.aviso && { aviso: desfecho.aviso }),
      custoUsd: custoDaSalaUsd - pedido.custoAntesUsd,
      custoDaSalaUsd,
      duracaoMs: Math.round(performance.now() - inicio),
    });
  }

  private avisarDoPedido(pontos?: PontosDoPedido): boolean {
    try {
      this.opcoes.aoPedir?.(pontos);
      return true;
    } catch (erro) {
      this.registrarFalha('Falha ao começar o pedido', erro);
      return false;
    }
  }

  /** Volta com o rascunho igual ao publicado, ou com o descarte pendente. */
  private async consultarEPublicar(pedido: Pedido, texto: string): Promise<Desfecho> {
    let desfecho = await this.consultarAteAResposta(pedido, texto);
    let sobrou = desfecho.situacao === 'concluido' && (await this.haMudancaNaoPublicada());
    if (sobrou && !pedido.interrompido && this.saldo(pedido) >= MENOR_ORCAMENTO_USD) {
      desfecho = await this.consultarAteAResposta(pedido, PEDIDO_DE_PUBLICACAO);
      sobrou = desfecho.situacao === 'concluido' && (await this.haMudancaNaoPublicada());
    }
    if (sobrou) desfecho = pedido.interrompido ? { situacao: 'interrompido' } : { ...desfecho, aviso: AVISO_DE_DESCARTE };
    // Uma publicação em andamento termina antes: o publicador faz uma coisa por vez.
    if (sobrou || desfecho.situacao !== 'concluido') await this.descartarRascunho();
    return desfecho;
  }

  /** Pede de novo, uma vez, a resposta que uma anotação ou um ponto deixou para trás. Se não der, vale a que veio. No preparo, ninguém a lê. */
  private async consultarAteAResposta(pedido: Pedido, texto: string): Promise<Desfecho> {
    const desfecho = await this.consultar(pedido, texto);
    if (!desfecho.respostaPerdida || !this.opcoes.publicador || pedido.interrompido || this.saldo(pedido) < MENOR_ORCAMENTO_USD) return desfecho;
    const outro = await this.consultar(pedido, PEDIDO_DE_RESPOSTA);
    if (outro.situacao === 'interrompido') return outro;
    return outro.situacao === 'concluido' && outro.resposta?.trim() ? outro : desfecho;
  }

  private async consultar(pedido: Pedido, texto: string): Promise<Desfecho> {
    const { sessao, descarte } = this.registro.estado;
    if (descarte) texto = `${this.opcoes.publicador ? AVISO_AO_MODELO : AVISO_AO_MODELO_NO_PREPARO}\n\n${texto}`;
    const desfecho = await this.consultarUmaVez(pedido, texto, sessao);
    if (desfecho !== 'sessao-perdida') return desfecho;
    console.error('A sessão guardada não existe mais: a conversa com o modelo recomeça.');
    this.registro.salvar({ sessao: undefined, totalDaSessaoUsd: 0 });
    return (await this.consultarUmaVez(pedido, texto)) as Desfecho; // sem sessão, não há o que perder
  }

  private async consultarUmaVez(pedido: Pedido, texto: string, sessao?: string): Promise<Desfecho | 'sessao-perdida'> {
    if (pedido.interrompido) return { situacao: 'interrompido' };
    let resultado: SDKResultMessage | undefined;
    let erroDaApi: string | undefined;
    let falha: unknown;
    const escrita = new AcompanhamentoDaResposta();
    try {
      const options = {
        ...montarOpcoesDoSdk(this.opcoes),
        resume: sessao,
        maxBudgetUsd: this.saldo(pedido),
        stderr: (dados: string) => this.registrarFalha('Agente', dados),
      };
      pedido.consulta = this.opcoes.consultar({ prompt: texto, options });
      for await (const mensagem of pedido.consulta) {
        if (mensagem.type === 'system' && mensagem.subtype === 'init') {
          this.registro.salvar({ sessao: mensagem.session_id, descarte: undefined }); // começou: o aviso foi entregue
        } else if (mensagem.type === 'system' && mensagem.subtype === 'api_retry') {
          if (!naoAdiantaInsistir(mensagem)) continue;
          erroDaApi = mensagem.error;
          pedido.consulta.close();
          break;
        } else if (mensagem.type === 'stream_event') {
          this.acompanhar(pedido, mensagem.event);
        } else if (mensagem.type === 'assistant') {
          if (!mensagem.parent_tool_use_id) escrita.ver(mensagem.message.content as Parameters<typeof escrita.ver>[0]);
          erroDaApi = mensagem.error; // o que vale é o último: do resto o SDK se recuperou
          if (erroDaApi) this.registrarFalha(`Erro da API: ${erroDaApi}`, JSON.stringify(mensagem.message.content));
        } else if (mensagem.type === 'result') {
          resultado = mensagem;
          this.somarCusto(mensagem.total_cost_usd);
        }
      }
    } catch (erro) {
      falha = erro; // o iterador também lança depois de um resultado com erro
    } finally {
      pedido.consulta = undefined;
    }

    if (resultado?.subtype === 'success' && !resultado.is_error && !erroDaApi) {
      const { result: resposta } = resultado;
      return { situacao: 'concluido', resposta, ...(escrita.perdida(resposta) && { respostaPerdida: true }) };
    }
    if (sessao && perdeuASessao(resultado)) return 'sessao-perdida';
    if (pedido.interrompido) return { situacao: 'interrompido' };
    this.registrarFalha('O pedido falhou', falha ?? resultado ?? erroDaApi ?? 'o agente terminou sem resultado');
    return classificarFalha(resultado, erroDaApi, this.opcoes.tetoAtingido());
  }

  private acompanhar(pedido: Pedido, evento: Extract<SDKMessage, { type: 'stream_event' }>['event']): void {
    if (evento.type === 'message_start') {
      this.mudarAtividade('pensando');
    } else if (evento.type === 'content_block_start') {
      const bloco = evento.content_block;
      if (bloco.type === 'text') pedido.parciais.comecarTrecho();
      const atividade = bloco.type === 'tool_use' ? atividadeDaFerramenta(bloco.name) : undefined;
      if (atividade) this.mudarAtividade(atividade);
    } else if (evento.type === 'content_block_delta' && evento.delta.type === 'text_delta') {
      pedido.parciais.acrescentar(evento.delta.text);
    }
  }

  /** O total do SDK é o da sessão inteira, e continua de onde estava quando ela é retomada. */
  private somarCusto(totalUsd: number): void {
    if (!(totalUsd > 0)) return; // uma falha ao iniciar informa zero, sem zerar a sessão
    const { totalDaSessaoUsd, custoDaSalaUsd } = this.registro.estado;
    const gasto = totalUsd >= totalDaSessaoUsd ? totalUsd - totalDaSessaoUsd : totalUsd;
    this.registro.salvar({ totalDaSessaoUsd: totalUsd, custoDaSalaUsd: custoDaSalaUsd + gasto });
  }

  private saldo({ saldoUsd, custoAntesUsd }: Pedido): number {
    return saldoUsd - (this.registro.estado.custoDaSalaUsd - custoAntesUsd);
  }

  /** Na dúvida, há: é melhor avisar de um descarte a mais do que perder uma mudança em silêncio. */
  private async haMudancaNaoPublicada(): Promise<boolean> {
    const { publicador } = this.opcoes;
    return publicador !== undefined && publicador.haMudancaNaoPublicada().catch((erro: unknown) => {
      this.registrarFalha('Falha ao conferir o rascunho', erro);
      return true;
    });
  }

  /** Se falhar, continua pendente, e o próximo pedido tenta de novo. */
  private async descartarRascunho(): Promise<void> {
    this.registro.salvar({ descarte: 'pendente' });
    try {
      await this.opcoes.publicador?.descartarRascunho();
      this.registro.salvar({ descarte: 'feito' });
    } catch (erro) {
      this.registrarFalha('Falha ao descartar o rascunho', erro);
    }
  }

  /** O serviço caiu no meio de um pedido: sem um `fim`, a tela ficaria ocupada para sempre. */
  private async fecharPedidoPendente(): Promise<void> {
    const { eventos, estado } = this.registro;
    const ultimo = eventos.findLast((e) => e.tipo === 'pedido' || e.tipo === 'fim');
    if (ultimo?.tipo !== 'pedido') return;
    await this.descartarRascunho();
    const custoAntes = eventos.findLast((e) => e.tipo === 'fim')?.custoDaSalaUsd ?? 0;
    this.guardar({
      tipo: 'fim',
      situacao: 'falhou',
      aviso: AVISO_DE_FALHA,
      custoUsd: estado.custoDaSalaUsd - custoAntes,
      custoDaSalaUsd: estado.custoDaSalaUsd,
      duracaoMs: 0, // não se sabe quando o serviço caiu
    });
  }

  private mudarAtividade(atividade: Atividade): void {
    if (!this.atual || this.atual.atividade === atividade) return;
    this.atual.atividade = atividade;
    this.emitir({ tipo: 'atividade', atividade });
  }

  private guardar(novo: NovoEvento): void {
    this.emitir(this.registro.acrescentar(novo));
  }

  private emitir(evento: Evento): void {
    for (const entregar of this.assinantes) entregar(evento);
  }

  private registrarFalha(contexto: string, erro: unknown): void {
    const detalhe = erro instanceof Error ? (erro.stack ?? erro.message) : typeof erro === 'string' ? erro : JSON.stringify(erro);
    console.error(this.limpar(`${contexto}: ${detalhe}`));
  }
}
