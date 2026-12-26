import { randomBytes } from 'node:crypto';
import { setTimeout as esperar } from 'node:timers/promises';
import { LIMITES_DO_DESFECHO, type DesfechoDoPreparo, type Entrega } from '../../agente/src/entrega.ts';
import {
  avisoDaAnotacaoRecusada, lembreteDoDesfecho, PEDIDO_DE_ESTUDO, PEDIDO_DE_PREPARO, pedidoComResposta, pedidoDeCorrecao, pedidoDeEstudoAvulso,
} from '../../agente/src/instrucoes-do-preparo.ts';
import type { Atividade, Situacao } from '../../agente/src/protocolo.ts';
import { ErroDoBanco, type Banco } from '../banco/banco.js';
import { RespostaInvalida, type ClienteDoAgente } from '../chat/cliente-do-agente.js';
import { ateDesistir, comLimite } from '../com-limite.js';
import type { Conhecimento, Recusada } from '../conhecimento/conhecimento.js';
import { senhasDaDemonstracao } from '../demonstracao.js';
import type { SaldoDaSala } from '../portao/portao.js';
import { mesmoRepositorio, type Projeto, type Projetos } from '../projetos/projetos.js';
import type { Receita } from '../receita.js';
import { resumirFalha } from '../salas/configuracao-da-sala.js';
import { ErroDeConsulta, type Conta, type FaltaDeVaga } from '../salas/salas.js';
import { ocultarSegredos } from '../seguranca/ocultar.js';
import { ETAPA_DO_ESPACO, type ResultadoDaProva } from './prova.js';
import { conferirResposta, ErroDePreparo } from './resposta.js';
import { ErroDePreparoEmAndamento, type Trocas } from './troca.js';
import type { VmDoPreparo } from './vm-do-preparo.js';

export { ErroDePreparo };

export type EstadoDoPreparo = 'na-fila' | 'explorando' | 'provando' | 'estudando' | 'aguardando' | 'pronto' | 'nao-conseguiu' | 'interrompido';
export type TipoDePreparo = 'completo' | 'estudo';

/** O que o administrador vê. Os textos que vieram da VM já estão sem segredos, mas continuam sendo textos dela. */
export interface SituacaoDoPreparo {
  id: string;
  projetoId: string;
  tipo: TipoDePreparo;
  estado: EstadoDoPreparo;
  posicaoNaFila?: number;             // a partir de 1; só na fila
  andamento?: string;                 // o que está fazendo, ou o que espera
  tetoUsd: number;
  gastoUsd: number;
  trabalhadoMs: number;               // sem a espera por resposta
  limiteMs: number;
  provas: number;
  pergunta?: string;                  // só em `aguardando`
  venceEm?: string;                   // quando a pergunta deixa de esperar; ISO 8601
  motivo?: string;                    // por que não ficou pronto
  aviso?: string;                     // ficou pronto, mas o estudo não terminou
  simulado?: string;                  // o que o agente trocou por algo inventado na receita em uso, que pode ser de um preparo anterior
  tentativas: string[];
  criadoEm: string;
  terminadoEm?: string;
}

type ClienteDoPreparo = Pick<ClienteDoAgente, 'pedir' | 'interromper' | 'anotacoes' | 'desfecho' | 'acompanhar'>;

const PRAZOS = {
  filaMs: 10_000, // entre uma tentativa e outra de conseguir a vaga
  ociosoMs: 60_000, // sem nada na fila; quem pede acorda antes
  limpezaMs: 30_000, // de tentar apagar de novo a VM que ficou
  tentativaMs: 2000, // de falar com o agente de novo
  semLigacaoMs: 5 * 60_000,
  anotacoesMs: 15_000, // as últimas, antes de apagar a VM
  buscaMs: 60_000, // entre uma busca e outra com o agente trabalhando: numa queda, perde-se pouco
  recuperacaoMs: 60_000, // na subida, para alcançar o agente de uma VM que ficou ligada
  paradaMs: 2500,
};
export type Prazos = typeof PRAZOS;

export interface DependenciasDosPreparos {
  banco: Banco;
  projetos: Pick<Projetos, 'obter' | 'comSegredos' | 'receita' | 'tecnologias' | 'chaves'>;
  conhecimento: Pick<Conhecimento, 'receber'>;
  vm: Pick<VmDoPreparo, 'criar' | 'criarDaImagem' | 'ligar' | 'desligar' | 'remover' | 'listar'>;
  trocas: Pick<Trocas, 'naVez' | 'trocar' | 'emAndamento'>;
  provar: (projeto: Projeto, entrega: Entrega, desistir: AbortSignal, aoAvancar: (mensagem: string) => void) => Promise<ResultadoDaProva>;
  /** Uma vaga das de sala, com `gravar` sob a trava delas. Sem vaga, o que falta para haver uma. */
  reservarVaga: (projetoId: string, gravar: (banco: Banco) => Promise<boolean>) => Promise<boolean | FaltaDeVaga>;
  cliente: (id: string, host: string) => ClienteDoPreparo;
  portao: {
    manter: (id: string, host: string) => void;
    parar: (id: string) => void;
    fecharConta: (id: string) => Promise<SaldoDaSala | undefined>;
  };
  limites: { tetoUsd: number; horas: number };
  prazos?: Partial<Prazos>;
}

interface Linha {
  id: string;
  projetoId: string;
  tipo: TipoDePreparo;
  estado: EstadoDoPreparo;
  criadoEm: Date;
  terminadoEm: Date | null;
  repositorio: string;
  branch: string;
  commit: string;
  modelo: string;
  tetoUsd: string;                    // o `pg` devolve numeric e bigint como texto
  gastoUsd: string;
  trabalhadoMs: string;
  trabalhaDesde: Date | null;
  provas: number;
  pergunta: string | null;
  perguntadoEm: Date | null;
  resposta: string | null;
  motivo: string | null;
  aviso: string | null;
  simulado: string | null;            // o da receita em uso
  tentativas: string[];
  ultimoEvento: number;
  posicao: number | null;
}

type Espera = 'espera-a-vaga' | 'espera-a-propria-vm';
type Causa = 'cancelado' | 'tempo' | 'parada';
class Desistencia extends Error {
  constructor(readonly causa: Causa) {
    super(`O preparo parou: ${causa}.`);
  }
}

/** O preparo da vez. */
interface Trabalho {
  linha: Linha;
  projeto: Projeto;
  parada: AbortController;
  sinal: AbortSignal;
  cliente?: ClienteDoPreparo;         // só com a VM ligada
  desde: number;                      // `performance.now()` de quando começou, ou voltou da espera
  evento: number;
  provas: number;
  tentativas: string[];
  anotou: boolean;                    // a plataforma aceitou alguma anotação
  senhas: string[];                   // as de demonstração que o agente inventou
  buscas: Promise<void>;              // a última busca de anotações: é uma de cada vez
  recusada?: Omit<Recusada, 'n'>;     // por que a `como-rodar` não foi aceita
  semLugar?: string;                  // o projeto está no máximo de anotações, e alguma não coube
  avisouDaRecusa?: true;
  trocou?: true;                      // a receita nova já vale: nada mais tira o `pronto`
}

interface Lido { desfecho?: DesfechoDoPreparo; problema?: string } // `problema`: por que o que veio não serve
interface Turno { situacao: Situacao; custoUsd: number; semSaldo: boolean }
interface Fim { estado: 'pronto' | 'nao-conseguiu' | 'interrompido'; motivo?: string; aviso?: string; tentativas?: string[] }
type Proxima = Fim | { pergunta: string };

const EM_ANDAMENTO = `('explorando', 'provando', 'estudando')`;
const COM_VM = `('explorando', 'provando', 'estudando', 'aguardando')`;
const PRECISA_DA_VM = `(estado IN ${COM_VM} OR (estado = 'na-fila' AND pergunta IS NOT NULL))`;
const ATIVOS = `('na-fila', 'explorando', 'provando', 'estudando', 'aguardando')`;
const DIAS_DE_ESPERA = 7;
const MAXIMO_DE_PROVAS = 3;
const MENOR_SALDO_USD = 0.01; // o mesmo do serviço do agente
const TENTATIVAS_DE_FALAR = 3;
const PARTES_POR_BUSCA = 20; // a VM pode inventar anotações sem parar
// Ao sair de um estado em andamento. O tempo em que a plataforma ficou parada não se distingue do de trabalho: a soma vai só até `limiteMs`.
const fechar = (limiteMs: string) => `terminado_em = now(), trabalha_desde = NULL, pergunta = NULL, resposta = NULL, perguntado_em = NULL,
  trabalhado_ms = greatest(trabalhado_ms, least(${limiteMs}::bigint, trabalhado_ms + coalesce(extract(epoch FROM now() - trabalha_desde) * 1000, 0)::bigint))`;
const HORA_MS = 60 * 60_000;
const DIA_MS = 24 * HORA_MS;
// Em caracteres, depois de tirados os segredos.
const LIMITES = { pergunta: 2000, motivo: 4000, daProva: 8000, tentativa: 1000, andamento: 200, simulado: LIMITES_DO_DESFECHO.simulado };
const MAXIMO_DE_TENTATIVAS = 30;

const CANCELADO = 'O preparo foi cancelado.';
const PAROU = 'A plataforma parou enquanto o preparo estava em andamento.';
const NEM_COMECOU = 'A plataforma parou antes de o preparo começar.';
const FALHOU = 'Uma falha da plataforma interrompeu o preparo.';
const SEM_RESPOSTA = `Ninguém respondeu à pergunta do agente em ${DIAS_DE_ESPERA} dias.`;
const SIMULADO_COM_SEGREDO = '"simulado" tem uma chave, uma senha ou um segredo. Diga o que foi trocado sem citar o valor.';
const ILEGIVEL = 'O texto do agente não pôde ser conferido contra os segredos do projeto, e não é mostrado.';

const ATIVIDADES: Record<Atividade, string> = {
  pensando: 'lendo e pensando', alterando: 'mudando arquivos e rodando comandos', publicando: 'publicando', conferindo: 'conferindo a aplicação',
  desfazendo: 'desfazendo', voltando: 'voltando à versão anterior',
};

/**
 * A fila dos preparos. Um de cada vez, numa vaga das de sala, com conta própria. O estado fica no banco; o que está sendo
 * feito agora, só aqui. Depois de uma queda nada volta a gastar sozinho: quem pede de novo é o administrador.
 */
export class Preparos {
  private readonly prazos: Prazos;
  private readonly andamentos = new Map<string, string>(); // por id
  private atual?: { projetoId: string; id: string; parada: AbortController; comVaga?: boolean }; // sem vaga, ainda não mexe na VM
  private laco: Promise<void> = Promise.resolve();
  private acordar = () => {};
  private parou = false;
  private readonly parada = new AbortController(); // a da plataforma
  private haSobras = false; // pode haver VM para apagar
  private limpeza?: Promise<void>;
  private naSubida = true;
  private fechouAntigos = false;
  private readonly novos = new Set<string>(); // os pedidos e respostas que chegaram antes de fechar os de antes
  private readonly falhas = new Map<string, string>(); // a última de cada tipo, para não repetir no registro

  constructor(private readonly d: DependenciasDosPreparos) {
    this.prazos = { ...PRAZOS, ...d.prazos };
  }

  /** Para a tela. O teto é o de quem não tem o próprio. */
  get limites(): { tetoUsd: number; horas: number; provas: number } {
    const { tetoUsd, horas } = this.d.limites;
    return { tetoUsd, horas, provas: MAXIMO_DE_PROVAS };
  }

  /** O que ainda não terminou é o mesmo pedido: dois não se somam. Lança `ErroDePreparo` se o projeto não puder ser preparado. */
  async pedir(projetoId: string, tipo: TipoDePreparo): Promise<{ id: string }> {
    const projeto = await this.d.projetos.obter(projetoId);
    if (!projeto) throw new ErroDePreparo('Projeto não encontrado.', 404);
    if (!projeto.ativo) throw new ErroDePreparo('Este projeto está inativo. Ative-o para prepará-lo.', 409);
    await this.d.projetos.chaves(projetoId).catch((erro: unknown) => { throw new ErroDePreparo((erro as Error).message, 409); });
    // Para quem lê o token e a conta, só o id diz de quem é: não pode ser o de uma sala.
    const id = randomBytes(4).toString('hex');
    this.novos.add(id);
    await this.d.banco.consultar(
      `INSERT INTO preparos (id, projeto_id, tipo, repositorio, branch, modelo, teto_usd)
       SELECT $1, $2, $3, $4, $5, $6, $7 WHERE NOT EXISTS (SELECT 1 FROM salas WHERE id = $1) ON CONFLICT DO NOTHING`,
      [id, projetoId, tipo, projeto.repositorio, projeto.branch, projeto.modelo, projeto.tetoDoPreparoUsd ?? this.d.limites.tetoUsd],
    );
    const [ativo] = await this.lerLinhas(`projeto_id = $1 AND estado IN ${ATIVOS}`, [projetoId]);
    if (!ativo) throw new ErroDePreparo('O preparo não pôde ser pedido agora. Tente de novo.', 409);
    if (ativo.tipo !== tipo) throw new ErroDePreparo('Já há outro preparo deste projeto em andamento. Espere ele terminar ou cancele-o.', 409);
    this.acordar();
    return { id: ativo.id };
  }

  /**
   * Volta ao fim da fila, e a conversa continua de onde parou. `preparo` e `pergunta`: os que a pessoa tinha na tela, que podem já
   * não ser os de agora. A resposta recusada não é guardada nem registrada.
   */
  async responder(projetoId: string, { preparo, pergunta, texto }: Record<string, unknown>): Promise<void> {
    const [linha] = await this.lerLinhas(`projeto_id = $1 AND estado = 'aguardando'`, [projetoId]);
    const semPergunta = () => new ErroDePreparo('O preparo deste projeto não está esperando uma resposta.', 409);
    if (!linha) throw semPergunta();
    if (preparo === undefined || pergunta === undefined) {
      throw new ErroDePreparo('Esta página é de antes de uma atualização da plataforma. Copie a resposta, recarregue a página e envie de novo.', 409, 'texto');
    }
    if (preparo !== linha.id || pergunta !== linha.pergunta) {
      throw new ErroDePreparo('A pergunta do agente mudou, e nada foi enviado. Copie o que quiser aproveitar, feche e toque em "Responder" de novo.', 409, 'texto');
    }
    const { segredos } = await this.d.projetos.comSegredos(projetoId);
    const resposta = conferirResposta(texto, segredos);
    this.novos.add(linha.id);
    const [guardada] = await this.d.banco.consultar(
      `UPDATE preparos SET estado = 'na-fila', na_fila_desde = clock_timestamp(), resposta = $2
       WHERE id = $1 AND estado = 'aguardando' AND pergunta = $3 RETURNING id`,
      [linha.id, resposta, linha.pergunta],
    );
    if (!guardada) throw semPergunta();
    this.acordar();
  }

  /** O que está em andamento para de gastar já; a VM sai em seguida. */
  async cancelar(projetoId: string): Promise<void> {
    const [parado] = await this.d.banco.consultar(
      `UPDATE preparos SET estado = 'interrompido', motivo = $2, terminado_em = now(), pergunta = NULL, resposta = NULL, perguntado_em = NULL
       WHERE projeto_id = $1 AND estado IN ('na-fila', 'aguardando') RETURNING id`, [projetoId, CANCELADO],
    );
    if (parado) {
      this.limparEmSegundoPlano();
      this.acordar();
      return;
    }
    if (this.atual?.projetoId !== projetoId) throw new ErroDePreparo('Não há preparo em andamento neste projeto.', 409);
    const { id, parada } = this.atual;
    this.andamentos.set(id, 'cancelando');
    parada.abort(new Desistencia('cancelado'));
    this.d.portao.parar(id);
  }

  /** O último pedido. */
  async doProjeto(projetoId: string): Promise<SituacaoDoPreparo | undefined> {
    return (await this.situacoes(projetoId)).get(projetoId);
  }

  /** O último de cada projeto. */
  async situacoes(projetoId?: string): Promise<Map<string, SituacaoDoPreparo>> {
    const linhas = await this.lerLinhas(
      `id IN (SELECT DISTINCT ON (projeto_id) id FROM preparos WHERE $1::text IS NULL OR projeto_id = $1 ORDER BY projeto_id, criado_em DESC, id)`,
      [projetoId ?? null],
    );
    return new Map(linhas.map((linha) => [linha.projetoId, this.paraSituacao(linha)]));
  }

  /** De todos os preparos de cada projeto. */
  async gastoPorProjeto(): Promise<Map<string, number>> {
    const linhas = await this.d.banco.consultar<{ projetoId: string; gastoUsd: string }>(
      'SELECT projeto_id AS "projetoId", sum(gasto_usd) AS "gastoUsd" FROM preparos GROUP BY projeto_id',
    );
    return new Map(linhas.map(({ projetoId, gastoUsd }) => [projetoId, Number(gastoUsd)]));
  }

  /** Só com o agente trabalhando: na espera, na prova e depois do fim, uma VM que tenha ficado no ar não gasta. */
  async conta(id: string): Promise<Conta | undefined> {
    if (this.atual?.id !== id || this.atual.parada.signal.aborted) return undefined;
    const [linha] = await this.d.banco.consultar<{ projetoId: string; modelo: string; tetoUsd: string; gastoUsd: string }>(
      `SELECT projeto_id AS "projetoId", modelo, teto_usd AS "tetoUsd", gasto_usd AS "gastoUsd"
       FROM preparos WHERE id = $1 AND estado IN ('explorando', 'estudando')`, [id],
    );
    return linha && { ...linha, tetoUsd: Number(linha.tetoUsd), gastoUsd: Number(linha.gastoUsd) };
  }

  /** Se o id é de um preparo, e não de uma sala. */
  async existe(id: string): Promise<boolean> {
    return (await this.d.banco.consultar('SELECT 1 FROM preparos WHERE id = $1', [id])).length > 0;
  }

  /** Também depois do fim: a última chamada pode terminar depois dele. */
  async registrarGasto(id: string, usd: number): Promise<void> {
    const gravados = await this.d.banco.consultar('UPDATE preparos SET gasto_usd = greatest(0, gasto_usd + $2) WHERE id = $1 RETURNING id', [id, usd]);
    if (gravados.length === 0) console.error('Gasto de US$ %s num preparo que o banco não conhece: %s', usd.toFixed(6), id);
  }

  /**
   * Na subida, logo depois de ocupar a porta: encerra o que ficou de antes, e não o que já foi pedido a esta plataforma. Se o
   * banco falhar, a fila tenta de novo antes de começar qualquer um.
   */
  async fecharAntigos(): Promise<void> {
    if (this.fechouAntigos) return;
    await this.fecharParados(PAROU, true, [...this.novos]);
    this.fechouAntigos = true;
    this.novos.clear();
    this.limparEmSegundoPlano();
  }

  /** Volta logo: a fila e a limpeza das VMs seguem em segundo plano, e esperam o banco e o Incus. */
  async iniciar(): Promise<void> {
    await this.fecharAntigos().catch((erro: unknown) => this.registrarFalha('fila', 'O que ficou dos preparos de antes não pôde ser encerrado, e a plataforma vai insistir', erro));
    this.laco = this.trabalhar();
  }

  /** O que está em andamento fica como interrompido, e as VMs saem na próxima subida. */
  async parar(): Promise<void> {
    this.parou = true;
    this.parada.abort();
    this.atual?.parada.abort(new Desistencia('parada'));
    if (this.atual) this.d.portao.parar(this.atual.id);
    this.acordar();
    await comLimite(this.prazos.paradaMs, async () => void await Promise.all([this.laco, this.limpeza]), () => undefined);
    await this.fecharParados(PAROU, true);
  }

  /**
   * Encerra o que consta como em andamento e ninguém leva, e, com `aFila`, o que ainda esperava a vez, menos `novos`: nada
   * recomeça sozinho. A resposta que esperava a vez é pedida de novo, e a VM da conversa fica. Com a troca já feita, só o
   * estudo se perdeu.
   */
  private async fecharParados(porque: string, aFila: boolean, novos: string[] = []): Promise<number> {
    return this.d.banco.transacao(async (banco) => {
      if (aFila) await banco.consultar(`UPDATE preparos SET estado = 'aguardando', resposta = NULL WHERE estado = 'na-fila' AND pergunta IS NOT NULL AND id <> ALL($1)`, [novos]);
      const prontos = await banco.consultar(
        `UPDATE preparos SET estado = 'pronto', aviso = $1, ${fechar('$2')} WHERE tipo = 'completo' AND (estado = 'estudando'
           OR (estado = 'provando' AND imagem = (SELECT projetos.imagem FROM projetos WHERE projetos.id = projeto_id))) RETURNING id`,
        [`O estudo do produto não terminou. ${porque}`, this.limiteMs],
      );
      const interrompidos = await banco.consultar(
        `UPDATE preparos SET estado = 'interrompido', motivo = CASE WHEN estado = 'na-fila' THEN $5 ELSE $1 END, ${fechar('$4')}
         WHERE estado IN ${EM_ANDAMENTO} OR ($2 AND estado = 'na-fila' AND id <> ALL($3)) RETURNING id`,
        [porque, aFila, novos, this.limiteMs, NEM_COMECOU],
      );
      return prontos.length + interrompidos.length;
    });
  }

  private async trabalhar(): Promise<void> {
    while (!this.parou) {
      // Antes de olhar a fila: um pedido que chegue durante o passo não pode esperar o relógio.
      const acordado = Promise.withResolvers<void>();
      this.acordar = acordado.resolve;
      let esperaMs = this.prazos.filaMs;
      try {
        esperaMs = await this.darUmPasso();
        this.falhas.delete('fila');
      } catch (erro) {
        if (!this.parou) this.registrarFalha('fila', 'A fila dos preparos falhou, e vai tentar de novo', erro);
      }
      if (esperaMs > 0 && !this.parou) await comLimite(esperaMs, () => acordado.promise, () => undefined);
    }
  }

  /** Devolve quanto esperar até o próximo. */
  private async darUmPasso(): Promise<number> {
    await this.fecharAntigos();
    // Aqui ninguém trabalha: o que consta como em andamento ficou de uma falha.
    if (await this.fecharParados(FALHOU, false) > 0) this.limparEmSegundoPlano();
    await this.encerrarAsVencidas();
    if (this.parou) return 0;
    const fila = await this.lerLinhas(`estado = 'na-fila' ORDER BY na_fila_desde, id`, []);
    for (const linha of fila) {
      if (this.parou) return 0;
      const tentativa = await this.tentar(linha);
      if (tentativa === 'saiu-da-fila') return 0;
      // Quem espera uma vaga continua na frente. A VM que não sai segura só o projeto dela.
      if (tentativa === 'espera-a-vaga') break;
    }
    return fila.length > 0 ? this.prazos.filaMs : this.prazos.ociosoMs;
  }

  private async tentar(linha: Linha): Promise<'saiu-da-fila' | Espera> {
    if (!(await this.d.projetos.obter(linha.projetoId))?.ativo) {
      await this.cancelar(linha.projetoId);
      return 'saiu-da-fila';
    }

    const parada = new AbortController();
    this.atual = { projetoId: linha.projetoId, id: linha.id, parada };
    try {
      const daVez = await this.reservar(linha);
      if (typeof daVez === 'string') return daVez;
      this.andamentos.set(linha.id, 'começando');
      await this.levar(daVez.linha, daVez.projeto, parada);
    } finally {
      this.atual = undefined;
    }
    this.andamentos.delete(linha.id);
    this.limparEmSegundoPlano(); // a VM que não desligou, ou não saiu
    return 'saiu-da-fila';
  }

  /**
   * O preparo novo é do projeto de agora, que pode ter mudado na fila. A conversa que continua fica com o modelo em que começou.
   * Se não der, `andamento` diz o que se espera.
   */
  private async reservar(linha: Linha): Promise<{ linha: Linha; projeto: Projeto } | Espera> {
    const { id, projetoId, tipo } = linha;
    let ocupado: string | undefined;
    let daVez: { linha: Linha; projeto: Projeto } | undefined;
    try {
      const reservou = await this.d.reservarVaga(projetoId, async (banco) => {
        // Sob a trava das vagas: o comando que pegar a vez do projeto depois disto já encontra este preparo gravado.
        [ocupado] = await this.d.trocas.emAndamento(banco);
        const projeto = await this.d.projetos.obter(projetoId, banco);
        if (ocupado !== undefined || !projeto?.ativo) return false;
        const { repositorio, branch, modelo, tetoDoPreparoUsd = this.d.limites.tetoUsd } = projeto;
        daVez = linha.pergunta !== null ? { linha, projeto: { ...projeto, modelo: linha.modelo } }
          : { linha: { ...linha, repositorio, branch, modelo, tetoUsd: String(tetoDoPreparoUsd) }, projeto };
        this.atual!.comVaga = true;
        return (await banco.consultar(
          `UPDATE preparos SET estado = $2, trabalha_desde = now(), repositorio = $3, branch = $4, modelo = $5, teto_usd = $6
           WHERE id = $1 AND estado = 'na-fila' RETURNING id`,
          [id, tipo === 'estudo' ? 'estudando' : 'explorando', daVez.linha.repositorio, daVez.linha.branch, daVez.linha.modelo, daVez.linha.tetoUsd],
        )).length > 0;
      });
      if (reservou === true) return daVez!;
      this.atual!.comVaga = false;
      this.limparEmSegundoPlano(); // a VM anterior deste projeto pode ser o que falta sair, e a limpeza pula a de quem tem vaga
      [ocupado] = ocupado === undefined ? await this.d.trocas.emAndamento(this.d.banco) : [ocupado];
      this.andamentos.set(id, ocupado !== undefined ? `esperando terminar uma atualização de ${ocupado} feita pelo servidor`
        : reservou ? reservou.motivo : 'esperando uma vaga entre as salas ativas');
      return ocupado === undefined && reservou && reservou.soDesteProjeto ? 'espera-a-propria-vm' : 'espera-a-vaga';
    } catch (erro) {
      this.andamentos.set(id, erro instanceof ErroDeConsulta ? 'esperando o servidor das salas responder' : 'a vaga não pôde ser reservada, e a plataforma vai tentar de novo');
      throw erro;
    }
  }

  /** Do começo, ou da resposta, até o próximo estado em que ninguém trabalha. Com o banco fora do ar, espera por ele. */
  private async levar(linha: Linha, projeto: Projeto, parada: AbortController): Promise<void> {
    const restaMs = this.limiteMs - Number(linha.trabalhadoMs);
    const relogio = setTimeout(() => {
      parada.abort(new Desistencia('tempo'));
      this.d.portao.parar(linha.id);
    }, Math.max(0, restaMs));
    const t: Trabalho = {
      linha, projeto, parada, sinal: parada.signal, desde: performance.now(), evento: linha.ultimoEvento, provas: linha.provas,
      tentativas: [...linha.tentativas], anotou: false, buscas: Promise.resolve(), senhas: [],
    };
    try {
      let proxima: Proxima | undefined;
      try {
        proxima = await (linha.tipo === 'estudo' ? this.estudarAvulso(t) : this.preparar(t));
        if ('pergunta' in proxima) {
          if (await this.aguardar(t, proxima.pergunta)) return;
          t.sinal.throwIfAborted();
        }
      } catch (erro) {
        if (this.causaDe(t) !== 'parada') proxima = await this.fimDaFalha(t, erro);
      }
      if (!proxima || this.causaDe(t) === 'parada') return; // `parar` grava o estado, e a próxima subida apaga a VM
      await this.terminar(t, proxima as Fim);
    } finally {
      clearTimeout(relogio);
      this.d.portao.parar(linha.id);
    }
  }

  private async preparar(t: Trabalho): Promise<Proxima> {
    const { linha, projeto, sinal } = t;
    let pedido = PEDIDO_DE_PREPARO;
    if (linha.pergunta !== null) {
      if (!mesmoRepositorio(linha.repositorio, projeto.repositorio) || linha.branch !== projeto.branch) {
        return { estado: 'nao-conseguiu', motivo: 'O repositório ou a branch do projeto mudou durante a espera. Prepare-o de novo.' };
      }
      this.avancar(t, 'ligando a máquina de teste de novo');
      this.ligarAoAgente(t, await this.d.vm.ligar(projeto.id, linha.id, sinal, { projeto, commit: linha.commit }));
      pedido = pedidoComResposta(linha.pergunta, linha.resposta ?? '');
      await this.gravar(t, { pergunta: null, resposta: null, perguntado_em: null });
    } else {
      const { host, commit } = await this.d.vm.criar(projeto, linha.id, { desistir: sinal, aoAvancar: (mensagem) => this.avancar(t, mensagem) });
      await this.comecarACom(t, host, commit);
    }
    return this.explorar(t, pedido);
  }

  private async explorar(t: Trabalho, pedido: string): Promise<Proxima> {
    let insistiu = false;
    for (;;) {
      const turno = await this.fazerTurno(t, pedido);
      const { desfecho, problema } = await this.conferirSimulado(t, await this.lerDesfecho(t, turno));
      if (!desfecho) {
        if (turno.semSaldo) return this.semSaldo(t);
        if (insistiu) return { estado: 'nao-conseguiu', motivo: 'O agente parou duas vezes seguidas sem entregar uma receita. Tente de novo mais tarde.' };
        insistiu = true;
        // Sem custo, o modelo nem viu o pedido: um lembrete não diria o que fazer.
        if (turno.situacao !== 'falhou' || turno.custoUsd > 0) pedido = lembreteDoDesfecho(problema);
        continue;
      }
      insistiu = false;
      if (desfecho.tipo === 'desistencia') {
        const tentativas = await Promise.all(desfecho.tentativas.map((tentativa) => this.mascarar(t, tentativa, LIMITES.tentativa)));
        return { estado: 'nao-conseguiu', motivo: await this.mascarar(t, desfecho.motivo, LIMITES.motivo), tentativas: [...t.tentativas, ...tentativas] };
      }
      if (desfecho.tipo === 'pergunta') return turno.semSaldo ? this.semSaldo(t) : { pergunta: desfecho.pergunta };

      const { receita, mudanca, simulado } = desfecho;
      const prova = await this.provarETrocar(t, { receita, mudanca }, simulado);
      if (prova.passou) {
        await this.guardarTecnologias(t, receita);
        return this.estudar(t, PEDIDO_DE_ESTUDO);
      }
      const daProva = await this.mascarar(t, prova.motivo, LIMITES.daProva);
      const motivo = cortar(daProva, LIMITES.motivo);
      if (prova.etapa === ETAPA_DO_ESPACO) return { estado: 'nao-conseguiu', motivo };
      t.tentativas.push(cortar(`Prova ${t.provas}, etapa "${prova.etapa}": ${daProva}`, LIMITES.tentativa));
      await this.gravar(t, { tentativas: JSON.stringify(t.tentativas) });
      if (t.provas >= MAXIMO_DE_PROVAS) {
        return { estado: 'nao-conseguiu', motivo: cortar(`A receita não passou em ${MAXIMO_DE_PROVAS} provas. A última falhou assim: ${daProva}`, LIMITES.motivo) };
      }
      if (turno.semSaldo) return this.semSaldo(t);
      await this.gravar(t, { estado: 'explorando' });
      await this.religar(t);
      pedido = this.comORecado(t, pedidoDeCorrecao(prova.etapa, daProva));
    }
  }

  /** Como a receita, o que traz um segredo não é aceito, e volta ao agente antes de uma prova. */
  private async conferirSimulado(t: Trabalho, lido: Lido): Promise<Lido> {
    const { desfecho } = lido;
    if (desfecho?.tipo !== 'receita') return lido;
    t.senhas.push(...senhasDaDemonstracao(undefined, desfecho.receita.demonstracao));
    if (desfecho.simulado === undefined) return lido;
    const simulado = await this.mascarar(t, desfecho.simulado, LIMITES.simulado);
    if (simulado !== desfecho.simulado && simulado !== ILEGIVEL) return { problema: SIMULADO_COM_SEGREDO };
    return { desfecho: { ...desfecho, simulado } };
  }

  /** Com a VM do agente desligada: ela, a da imagem e a da prova usam a mesma vaga, uma de cada vez. */
  private async provarETrocar(t: Trabalho, entrega: Entrega, simulado: string | undefined): Promise<ResultadoDaProva> {
    const { linha, projeto, sinal } = t;
    this.avancar(t, 'desligando a máquina de teste do agente');
    await this.gravar(t, { estado: 'provando', provas: ++t.provas });
    await this.desligar(t);
    for (;;) {
      sinal.throwIfAborted();
      try {
        return await this.d.trocas.naVez(projeto.id, async () => {
          const prova = await this.d.provar(projeto, entrega, sinal, (mensagem) => this.avancar(t, mensagem));
          sinal.throwIfAborted();
          if (!prova.passou) return prova;
          this.avancar(t, 'colocando a versão nova em uso');
          await this.gravar(t, { imagem: prova.versao, simulado: simulado ?? null }); // se tudo parar logo depois da troca, é o que diz que ela valeu
          await this.d.trocas.trocar(projeto.id, entrega.receita, prova.versao);
          t.trocou = true;
          return prova;
        });
      } catch (erro) {
        if (!(erro instanceof ErroDePreparoEmAndamento)) throw erro;
        this.andamentos.set(linha.id, 'esperando terminar outra atualização deste projeto');
        await esperar(this.prazos.filaMs, undefined, { signal: sinal });
      }
    }
  }

  private async guardarTecnologias({ projeto }: Trabalho, { tecnologias }: Receita): Promise<void> {
    if (!tecnologias) return;
    await this.d.projetos.tecnologias(projeto.id, tecnologias).catch((erro: unknown) => {
      console.error('Projeto %s: as tecnologias não puderam ser guardadas: %s', projeto.id, resumirFalha(erro));
    });
  }

  private async estudarAvulso(t: Trabalho): Promise<Fim> {
    const { projeto, linha, sinal } = t;
    const { host, commit, receita } = await this.d.vm.criarDaImagem(projeto, linha.id, { desistir: sinal, aoAvancar: (mensagem) => this.avancar(t, mensagem) });
    const { demonstracao, ...semUsuarios } = receita;
    t.senhas.push(...senhasDaDemonstracao(undefined, demonstracao));
    await this.comecarACom(t, host, commit);
    return this.estudar(t, pedidoDeEstudoAvulso(semUsuarios));
  }

  /** Um pedido só e, se a `como-rodar` for recusada, mais um para ela. A falha aqui não desfaz a troca. */
  private async estudar(t: Trabalho, pedido: string): Promise<Fim> {
    await this.gravar(t, { estado: 'estudando' });
    if (!t.cliente) await this.religar(t);
    const turno = await this.fazerTurno(t, this.comORecado(t, pedido));
    if (turno.situacao === 'concluido' && t.recusada && !t.recusada.semLugar && !t.avisouDaRecusa && !turno.semSaldo) await this.fazerTurno(t, this.comORecado(t));
    if (turno.semSaldo && turno.situacao !== 'concluido') return this.estudoIncompleto(t, `O limite de gasto, de ${emDolares(t.linha.tetoUsd)}, foi atingido.`);
    if (turno.situacao !== 'concluido') return this.estudoIncompleto(t, 'O agente parou antes de terminar.');
    if (t.linha.tipo === 'estudo' && !t.anotou) return this.estudoIncompleto(t, t.semLugar ?? 'O agente não anotou nada.');
    return { estado: 'pronto' };
  }

  private estudoIncompleto(t: Trabalho, porque: string): Fim {
    const texto = `O estudo do produto não terminou. ${porque} O que já foi anotado continua valendo.`;
    return t.linha.tipo === 'estudo' ? { estado: 'nao-conseguiu', motivo: texto } : { estado: 'pronto', aviso: texto };
  }

  /** Junta ao pedido, uma vez, o aviso de que a `como-rodar` foi recusada, se escrevê-la de outro jeito resolver. */
  private comORecado(t: Trabalho, pedido?: string): string {
    if (!t.recusada || t.recusada.semLugar || t.avisouDaRecusa) return pedido ?? '';
    t.avisouDaRecusa = true;
    return [avisoDaAnotacaoRecusada(t.recusada.motivo), pedido].filter(Boolean).join('\n\n');
  }

  /** Faz um pedido ao agente, espera o fim dele e traz o que ele anotou. */
  private async fazerTurno(t: Trabalho, texto: string): Promise<Turno> {
    const { linha: { id }, sinal } = t;
    const antes = await this.exigirSaldo(t);
    const saldoUsd = antes.tetoUsd - antes.gastoUsd;
    if (saldoUsd < MENOR_SALDO_USD) return { situacao: 'teto', custoUsd: 0, semSaldo: true };
    const cliente = t.cliente!;
    const fim = Promise.withResolvers<Situacao>();
    fim.promise.catch(() => {}); // quem espera pode já ter desistido
    let pediu = false; // um `fim` de antes, que o serviço escreve ao subir, não é deste pedido
    let semLigacao: NodeJS.Timeout | undefined;
    const contarSemLigacao = () => {
      clearTimeout(semLigacao);
      semLigacao = setTimeout(() => fim.reject(new Error('A máquina de teste do agente parou de responder.')), this.prazos.semLigacaoMs);
    };
    contarSemLigacao();
    const pararDeOuvir = cliente.acompanhar({
      ultimo: () => t.evento,
      receber: (evento) => {
        if ('n' in evento && evento.n !== undefined) t.evento = Math.min(Math.max(t.evento, evento.n), 2 ** 31 - 1);
        if (evento.tipo === 'pedido') pediu = true;
        else if (evento.tipo === 'atividade') this.avancar(t, ATIVIDADES[evento.atividade]);
        else if (evento.tipo === 'fim' && pediu) fim.resolve(evento.situacao);
      },
      aoMudarConexao: (conectado) => (conectado ? clearTimeout(semLigacao) : contarSemLigacao()),
    });
    let buscando = false; // uma busca lenta não pode deixar outras à espera, à frente da do fim
    const busca = setInterval(() => {
      if (buscando) return;
      buscando = true;
      void this.trazerAnotacoes(t).then(() => (buscando = false));
    }, this.prazos.buscaMs);
    try {
      this.avancar(t, ATIVIDADES.pensando);
      if ((await this.enviar(t, texto, saldoUsd, () => pediu)) === 'teto') return { situacao: 'teto', custoUsd: 0, semSaldo: true };
      const situacao = await ateDesistir(sinal, () => fim.promise);
      const depois = (await this.insistir(() => this.d.portao.fecharConta(id), sinal)) ?? await this.exigirSaldo(t);
      await this.gravar(t, { ultimo_evento: t.evento });
      await this.trazerAnotacoes(t);
      const semSaldo = situacao === 'teto' || depois.tetoUsd - depois.gastoUsd < MENOR_SALDO_USD;
      return { situacao, custoUsd: depois.gastoUsd - antes.gastoUsd, semSaldo }; // o custo que a VM diz não vale
    } finally {
      pararDeOuvir();
      clearInterval(busca);
      clearTimeout(semLigacao);
    }
  }

  private async exigirSaldo(t: Trabalho): Promise<SaldoDaSala> {
    const conta = await this.insistir(() => this.conta(t.linha.id), t.sinal);
    t.sinal.throwIfAborted();
    if (!conta) throw new Error('O preparo não está mais em andamento.');
    return conta;
  }

  /** O pedido cuja confirmação se perdeu pode ter sido aceito: nesse caso, o serviço diz que está ocupado ou manda o evento dele. */
  private async enviar(t: Trabalho, texto: string, saldoUsd: number, chegou: () => boolean): Promise<'aceito' | 'teto'> {
    let perdeu = false;
    for (let tentativa = 1; ; tentativa++) {
      const resposta = await t.cliente!.pedir(texto, saldoUsd);
      t.sinal.throwIfAborted();
      if (resposta === 'aceito' || resposta === 'teto') return resposta;
      if (chegou() || (perdeu && resposta === 'ocupado')) return 'aceito';
      perdeu ||= resposta === 'indisponivel';
      if (tentativa === TENTATIVAS_DE_FALAR) throw new Error('O agente não recebeu o pedido.');
      await esperar(this.prazos.tentativaMs, undefined, { signal: t.sinal });
      if (chegou()) return 'aceito';
    }
  }

  /** A falha que não custou nada pode ter deixado o desfecho do pedido anterior: não é lida. */
  private async lerDesfecho(t: Trabalho, { situacao, custoUsd }: Turno): Promise<Lido> {
    if (custoUsd <= 0 && situacao !== 'concluido') return {};
    for (let tentativa = 1; ; tentativa++) {
      try {
        return { desfecho: (await t.cliente!.desfecho(t.sinal)) ?? undefined };
      } catch (erro) {
        t.sinal.throwIfAborted();
        if (erro instanceof RespostaInvalida) return { problema: erro.message };
        if (tentativa === TENTATIVAS_DE_FALAR) throw erro;
        await esperar(this.prazos.tentativaMs, undefined, { signal: t.sinal });
      }
    }
  }

  /** Quem diz o que é novo é o cursor do banco, que muda junto com as anotações. Nunca lança. */
  private trazerAnotacoes(t: Trabalho, desistir: AbortSignal = t.sinal): Promise<void> {
    const { cliente } = t;
    if (cliente) t.buscas = t.buscas.then(() => this.buscarAnotacoes(t, cliente, desistir));
    return t.buscas;
  }

  private async buscarAnotacoes(t: Trabalho, cliente: ClienteDoPreparo, desistir: AbortSignal): Promise<void> {
    const { linha: { id, projetoId, branch } } = t;
    try {
      for (let parte = 0; parte < PARTES_POR_BUSCA; parte++) {
        const [cursor] = await this.d.banco.consultar<{ ultima: number; commit: string }>('SELECT ultima_anotacao AS ultima, commit FROM preparos WHERE id = $1', [id]);
        const anotacoes = await cliente.anotacoes(cursor!.ultima, desistir);
        if (anotacoes.length === 0) return;
        const { recusadas } = await this.d.conhecimento.receber({ projetoId, preparoId: id, branch, commit: cursor!.commit }, anotacoes);
        const porque = new Map(recusadas.map(({ n, ...recusada }) => [n, recusada]));
        for (const anotacao of anotacoes) {
          const recusada = porque.get(anotacao.n);
          if (!recusada) t.anotou = true;
          if (recusada?.semLugar) t.semLugar = recusada.motivo;
          if (anotacao.sobre === 'tecnico' && anotacao.tipo === 'como-rodar') t.recusada = recusada;
        }
        if (recusadas.length > 0) console.error('Preparo %s: anotações recusadas: %d. %s', id, recusadas.length, [...new Set(recusadas.map(({ motivo }) => motivo))].join(' '));
      }
    } catch (erro) {
      if (!desistir.aborted) console.error('As anotações do preparo %s não puderam ser buscadas: %s', id, resumirFalha(erro));
    }
  }

  /** Desliga a VM e só então solta a vaga e a fila. Devolve `false` se o cancelamento chegou antes. */
  private async aguardar(t: Trabalho, pergunta: string): Promise<boolean> {
    const limpa = await this.mascarar(t, pergunta, LIMITES.pergunta);
    this.avancar(t, 'desligando a máquina de teste até a resposta chegar');
    await this.desligar(t);
    if (t.sinal.aborted) return false;
    await this.gravar(t, { estado: 'aguardando', pergunta: limpa, perguntado_em: new Date(), ...this.tempo(t) });
    if (!t.sinal.aborted) return true;
    // O cancelamento e a parada chegaram enquanto se gravava. A pergunta feita sobrevive à parada.
    return this.causaDe(t) === 'parada';
  }

  private async terminar(t: Trabalho, { estado, motivo, aviso, tentativas }: Fim): Promise<void> {
    const { linha: { id, projetoId } } = t;
    this.d.portao.parar(id);
    await this.insistir(() => this.d.banco.consultar('SELECT 1'), this.parada.signal); // sem ele, as últimas anotações se perderiam com a VM
    if (t.cliente) {
      this.andamentos.set(id, 'guardando o que foi anotado');
      if (t.sinal.aborted) await comLimite(this.prazos.tentativaMs, () => t.cliente!.interromper().catch(() => {}), () => undefined);
      const desistencia = new AbortController();
      await comLimite(this.prazos.anotacoesMs, () => this.trazerAnotacoes(t, desistencia.signal), () => {
        console.error('As últimas anotações do preparo %s não chegaram a tempo.', id);
      });
      desistencia.abort();
    }
    // O que foi aprendido fica, e é de onde um novo preparo parte.
    const todas = tentativas ?? [...t.tentativas, ...(estado === 'pronto' ? [] : await this.lerAnotados(id))];
    const avisos = [aviso, estado === 'pronto' ? await this.oQueNaoFoiAnotado(t) : undefined].filter(Boolean).join(' ');
    await this.gravar(t, {
      estado, motivo: motivo ?? null, aviso: avisos || null, tentativas: JSON.stringify(todas.slice(0, MAXIMO_DE_TENTATIVAS)),
      pergunta: null, resposta: null, perguntado_em: null, terminado_em: new Date(), ...this.tempo(t),
    }, this.parada.signal);
    this.andamentos.set(id, 'apagando a máquina de teste');
    await this.d.vm.remover(projetoId, id).catch((erro: unknown) => {
      console.error('A VM do preparo %s não pôde ser apagada, e a plataforma vai tentar de novo: %s', id, resumirFalha(erro));
    });
  }

  /** Os assuntos já passaram pelo filtro do conhecimento. */
  private async lerAnotados(id: string): Promise<string[]> {
    const linhas = await this.insistir(() => this.d.banco.consultar<{ assunto: string }>(
      `SELECT assunto FROM conhecimento_tecnico WHERE preparo_id = $1 UNION ALL SELECT assunto FROM conhecimento_do_produto WHERE preparo_id = $1`, [id],
    ), this.parada.signal);
    return linhas.map(({ assunto }) => `Anotou: ${assunto}`);
  }

  /** O projeto está pronto, mas quem trabalhar nele depois vai sentir falta. */
  private async oQueNaoFoiAnotado({ linha: { tipo, projetoId }, recusada, semLugar }: Trabalho): Promise<string | undefined> {
    if (recusada) return `A anotação de como rodar o projeto não foi guardada. ${recusada.motivo}`;
    if (semLugar) return `Parte das anotações não foi guardada. ${semLugar}`;
    if (tipo === 'estudo') return undefined;
    const [anotada] = await this.insistir(() => this.d.banco.consultar(
      `SELECT 1 FROM conhecimento_tecnico WHERE projeto_id = $1 AND tipo = 'como-rodar' LIMIT 1`, [projetoId],
    ), this.parada.signal);
    return anotada ? undefined : 'O agente não anotou como rodar o projeto.';
  }

  /** O trecho que termina agora entra na conta. */
  private tempo({ linha, desde }: Trabalho) {
    return { trabalhado_ms: Number(linha.trabalhadoMs) + Math.round(performance.now() - desde), trabalha_desde: null };
  }

  private semSaldo(t: Trabalho): Fim {
    return { estado: 'nao-conseguiu', motivo: `O preparo chegou ao limite de gasto, de ${emDolares(t.linha.tetoUsd)}. ${oQueFalta(t)}` };
  }

  private async fimDaFalha(t: Trabalho, erro: unknown): Promise<Fim> {
    const causa = this.causaDe(t);
    if (causa === 'cancelado') return t.trocou ? this.estudoIncompleto(t, CANCELADO) : { estado: 'interrompido', motivo: CANCELADO };
    if (causa === 'tempo') {
      const limite = `O limite de ${horasPorExtenso(this.d.limites.horas)} de trabalho acabou.`;
      return t.trocou || t.linha.tipo === 'estudo' ? this.estudoIncompleto(t, limite) : { estado: 'nao-conseguiu', motivo: `O preparo parou por tempo. ${limite} ${oQueFalta(t)}` };
    }
    const motivo = await this.mascarar(t, erro instanceof Error ? erro.message : String(erro), LIMITES.motivo);
    console.error('O preparo %s falhou: %s', t.linha.id, motivo);
    return t.trocou || t.linha.tipo === 'estudo' ? this.estudoIncompleto(t, motivo) : { estado: 'nao-conseguiu', motivo };
  }

  private causaDe({ sinal }: Trabalho): Causa | undefined {
    return sinal.reason instanceof Desistencia ? sinal.reason.causa : undefined;
  }

  private async comecarACom(t: Trabalho, host: string, commit: string): Promise<void> {
    await this.gravar(t, { commit });
    this.ligarAoAgente(t, host);
  }

  /** O endereço pode ser outro a cada vez que a VM liga. */
  private ligarAoAgente(t: Trabalho, host: string): void {
    t.sinal.throwIfAborted();
    t.cliente = this.d.cliente(t.linha.id, host);
    this.d.portao.manter(t.linha.id, host);
  }

  private async religar(t: Trabalho): Promise<void> {
    this.avancar(t, 'ligando a máquina de teste do agente de novo');
    this.ligarAoAgente(t, await this.d.vm.ligar(t.projeto.id, t.linha.id, t.sinal));
  }

  /** A que não desligar continua ocupando a vaga pelo Incus, e a limpeza tenta de novo no fim. Sem ligação com o portão, ela não gasta. */
  private async desligar(t: Trabalho): Promise<void> {
    const { linha: { id, projetoId } } = t;
    this.d.portao.parar(id);
    t.cliente = undefined;
    await this.d.vm.desligar(projetoId, id).catch((erro: unknown) => {
      console.error('A VM do preparo %s não desligou: %s', id, resumirFalha(erro));
    });
  }

  private async encerrarAsVencidas(): Promise<void> {
    const vencidas = await this.d.banco.consultar(
      `UPDATE preparos SET estado = 'nao-conseguiu', motivo = $1, terminado_em = now(), pergunta = NULL, perguntado_em = NULL
       WHERE estado = 'aguardando' AND perguntado_em < now() - $2 * interval '1 day' RETURNING id`, [SEM_RESPOSTA, DIAS_DE_ESPERA],
    );
    if (vencidas.length > 0) this.limparEmSegundoPlano();
  }

  /** Fora do caminho da fila: tirar uma VM presa leva minutos. O que falhar é tentado de novo até sair. */
  private limparEmSegundoPlano(): void {
    this.haSobras = true;
    if (this.limpeza || this.parou || !this.fechouAntigos) return; // antes de fechar os de antes, não se sabe quais ficam
    this.limpeza = (async () => {
      while (this.haSobras && !this.parou) {
        this.haSobras = false; // antes de listar: o que sobrar durante a limpeza pede outra
        try {
          await this.limpar();
          this.falhas.delete('limpeza');
        } catch (erro) {
          this.haSobras = true;
          this.registrarFalha('limpeza', 'As VMs dos preparos ainda não puderam ser conferidas ou apagadas, e a plataforma vai insistir', erro);
          await esperar(this.prazos.limpezaMs, undefined, { signal: this.parada.signal }).catch(() => {});
        }
      }
      this.limpeza = undefined;
    })();
  }

  /** Apaga as VMs de que ninguém mais precisa. Só ficam a de quem trabalha e as de quem espera uma resposta, desligadas, ou já a recebeu. */
  private async limpar(): Promise<void> {
    const vms = await this.d.vm.listar();
    const linhas = new Map((await this.lerLinhas(PRECISA_DA_VM, [])).map((linha) => [linha.id, linha]));
    const naSubida = this.naSubida;
    const feitas = await Promise.allSettled(vms.map(async ({ projetoId, id, ligada, emTransicao }) => {
      // Sem esperar nada entre conferir e pedir: quem começar a trabalhar depois liga a VM depois de ela desligar.
      if ((this.atual?.id === id && this.atual.comVaga) || this.parou) return;
      if (linhas.has(id)) {
        if (ligada && ['aguardando', 'na-fila'].includes(linhas.get(id)!.estado)) await this.d.vm.desligar(projetoId, id);
        return;
      }
      if (naSubida && ligada && !emTransicao) await this.recuperarAnotacoes(projetoId, id);
      await this.d.vm.remover(projetoId, id);
    }));
    this.naSubida = false;
    const falha = feitas.find((feita) => feita.status === 'rejected');
    if (falha) throw falha.reason;
  }

  /** O agente pode ter anotado algo entre a última busca e a queda. */
  private async recuperarAnotacoes(projetoId: string, id: string): Promise<void> {
    const [linha] = await this.lerLinhas('id = $1', [id]);
    const projeto = linha && await this.d.projetos.obter(projetoId);
    if (!linha || !projeto) return;
    const parada = new AbortController();
    const buscar = async () => {
      const cliente = this.d.cliente(id, await this.d.vm.ligar(projetoId, id, parada.signal));
      const t: Trabalho = { linha, projeto, parada, sinal: parada.signal, cliente, desde: 0, evento: 0, provas: 0, tentativas: [], anotou: false, buscas: Promise.resolve(), senhas: [] };
      await this.trazerAnotacoes(t, parada.signal);
    };
    await comLimite(this.prazos.recuperacaoMs, () => buscar().catch(() => {}), () => undefined);
    parada.abort();
  }

  /** Só enquanto ele está em andamento: o que outra parte já encerrou não muda. */
  private async gravar({ linha: { id }, sinal }: Trabalho, valores: Record<string, unknown>, desistir = sinal): Promise<void> {
    const colunas = Object.keys(valores);
    await this.insistir(() => this.d.banco.consultar(
      `UPDATE preparos SET ${colunas.map((coluna, i) => `${coluna} = $${i + 2}`).join(', ')} WHERE id = $1 AND estado IN ${COM_VM}`, [id, ...Object.values(valores)],
    ), desistir);
  }

  /** Uma falha curta do banco não pode custar o trabalho de horas, nem deixar um preparo sem fim. */
  private async insistir<T>(fazer: () => Promise<T>, desistir: AbortSignal): Promise<T> {
    for (;;) {
      try {
        const feito = await fazer();
        this.falhas.delete('banco');
        return feito;
      } catch (erro) {
        if (!(erro instanceof ErroDoBanco)) throw erro;
        this.registrarFalha('banco', 'O banco falhou durante um preparo, que espera por ele', erro);
        await esperar(this.prazos.tentativaMs, undefined, { signal: desistir });
      }
    }
  }

  /** A mesma, seguida, só uma vez. */
  private registrarFalha(tipo: string, oQue: string, erro: unknown): void {
    const motivo = resumirFalha(erro);
    if (this.falhas.get(tipo) !== motivo) console.error('%s: %s', oQue, motivo);
    this.falhas.set(tipo, motivo);
  }

  private avancar({ linha: { id }, sinal, senhas }: Trabalho, mensagem: string): void {
    // A mensagem pode citar a receita, que veio da VM.
    if (!sinal.aborted) this.andamentos.set(id, ocultarSegredos(mensagem, [], senhas).slice(0, LIMITES.andamento));
  }

  /** O que vem da VM não passa por filtro confiável lá. Os segredos saem antes do corte, que poderia deixar só um pedaço de um. */
  private async mascarar({ projeto, senhas }: Trabalho, texto: string, limite: number): Promise<string> {
    try {
      const [{ segredos }, receita] = await Promise.all([this.insistir(() => this.d.projetos.comSegredos(projeto.id), this.parada.signal), this.d.projetos.receita(projeto.id).catch(() => undefined)]);
      const limpo = ocultarSegredos(texto, segredos, [...senhas, ...senhasDaDemonstracao(projeto.demonstracao), ...senhasDaDemonstracao(undefined, receita?.demonstracao)]);
      return cortar(limpo.replaceAll('\0', ''), limite); // o banco recusa esse caractere
    } catch (erro) {
      console.error('Projeto %s: %s', projeto.id, resumirFalha(erro));
      return ILEGIVEL;
    }
  }

  private get limiteMs(): number {
    return Math.round(this.d.limites.horas * HORA_MS);
  }

  private lerLinhas(condicaoEOrdem: string, parametros: unknown[]): Promise<Linha[]> {
    return this.d.banco.consultar<Linha>(
      `SELECT id, projeto_id AS "projetoId", tipo, estado, criado_em AS "criadoEm", terminado_em AS "terminadoEm", repositorio, branch, commit, modelo,
         teto_usd AS "tetoUsd", gasto_usd AS "gastoUsd", trabalhado_ms AS "trabalhadoMs", trabalha_desde AS "trabalhaDesde", provas, pergunta,
         perguntado_em AS "perguntadoEm", resposta, motivo, aviso, tentativas, ultimo_evento AS "ultimoEvento",
         (SELECT usado.simulado FROM preparos AS usado JOIN projetos ON projetos.id = usado.projeto_id AND projetos.imagem = usado.imagem
          WHERE usado.projeto_id = preparos.projeto_id ORDER BY usado.criado_em DESC LIMIT 1) AS simulado,
         CASE WHEN estado = 'na-fila' THEN (
           SELECT count(*)::int FROM preparos AS outro WHERE outro.estado = 'na-fila' AND (outro.na_fila_desde, outro.id) <= (preparos.na_fila_desde, preparos.id)
         ) END AS posicao
       FROM preparos WHERE ${condicaoEOrdem}`, parametros,
    );
  }

  private paraSituacao(linha: Linha): SituacaoDoPreparo {
    const { id, projetoId, tipo, estado, posicao, provas, pergunta, perguntadoEm, motivo, aviso, simulado, tentativas, criadoEm, terminadoEm, trabalhaDesde } = linha;
    const andamento = this.andamentos.get(id);
    const trabalhadoMs = Number(linha.trabalhadoMs);
    const comOAtual = trabalhadoMs + (trabalhaDesde ? Math.max(0, Date.now() - trabalhaDesde.getTime()) : 0);
    const ativo = ['na-fila', 'explorando', 'provando', 'estudando'].includes(estado);
    return {
      id, projetoId, tipo, estado, provas, tentativas, criadoEm: criadoEm.toISOString(),
      tetoUsd: Number(linha.tetoUsd), gastoUsd: Number(linha.gastoUsd),
      trabalhadoMs: Math.max(trabalhadoMs, Math.min(this.limiteMs, comOAtual)), // como em `fechar`
      limiteMs: this.limiteMs,
      ...(posicao !== null && { posicaoNaFila: posicao }),
      ...(ativo && andamento !== undefined && { andamento }),
      ...(estado === 'aguardando' && pergunta !== null && { pergunta, venceEm: new Date(perguntadoEm!.getTime() + DIAS_DE_ESPERA * DIA_MS).toISOString() }),
      ...(motivo !== null && { motivo }), ...(aviso !== null && { aviso }), ...(simulado !== null && { simulado }),
      ...(terminadoEm && { terminadoEm: terminadoEm.toISOString() }),
    };
  }
}

function cortar(texto: string, limite: number): string {
  return texto.length <= limite ? texto : `${texto.slice(0, limite - 1).toWellFormed()}…`;
}

function oQueFalta({ provas, linha }: Trabalho): string {
  if (linha.tipo === 'estudo') return '';
  if (provas === 0) return 'O agente ainda não tinha entregado uma receita.';
  return `Falta uma receita que passe na prova: ${provas === 1 ? 'a única entregue não passou' : `nenhuma das ${provas} entregues passou`}.`;
}

const emDolares = (usd: string) => `US$ ${Number(usd).toFixed(2).replace('.', ',')}`;
const horasPorExtenso = (horas: number) => (horas === 1 ? '1 hora' : `${horas} horas`);
