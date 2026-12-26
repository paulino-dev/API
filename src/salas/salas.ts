import { randomBytes } from 'node:crypto';
import { join } from 'node:path';
import { ErroDoBanco, type Banco } from '../banco/banco.js';
import { ateDesistir, comLimite } from '../com-limite.js';
import type { Projeto, Projetos } from '../projetos/projetos.js';
import { eTetoValido, TETO_INVALIDO } from '../teto.js';
import type { Usuario } from '../usuarios/usuarios.js';
import { eIdDeSala, eVagaDePreparo, resumirFalha, temAlteracoes, vagaDoPreparo } from './configuracao-da-sala.js';
import { Destinos } from './destinos.js';
import type { Endereco, GerenteDeSalas, Panorama, Sala, SalaPronta } from './gerente.js';

/** Uso interno: o que cada papel pode ver é a rota que escolhe. */
export interface SalaDoUsuario extends Sala {
  projetoNome: string;
  donoId?: string;                    // falta na instância que o banco não conhece
  donoNome: string;
  usadaEm: string;                    // ISO 8601
  tetoUsd: number;
  gastoUsd: number;
  comDadosFicticios: boolean;
  comDemonstracao: boolean;           // os usuários vêm do arquivo do projeto, ou do preparo dele
  branchNoGithub?: string;            // o endereço da branch da sala; falta se ela não foi criada
  atrasoDaBranch?: string;            // por que ela não tem o que está na sala
  pontos?: ContagemDePontos;          // falta se não há nenhum
}
/** `pendentes`: não enviados. `atrasados`: enviados, e ainda sem issue por algum motivo. */
export interface ContagemDePontos { total: number; pendentes: number; atrasados: number }

/** Para o administrador. Sem `estado`, o Incus não pôde ser consultado, ou está criando ou removendo a instância. */
export type SalaAberta = Omit<SalaDoUsuario, 'estado'> & { estado?: Sala['estado'] };
export type SalaEncerrada = Pick<SalaDoUsuario, 'id' | 'projetoNome' | 'donoNome' | 'branch' | 'commit' | 'criadaEm' | 'tetoUsd' | 'gastoUsd' | 'branchNoGithub' | 'atrasoDaBranch' | 'pontos'> &
  { encerradaEm: string; semCopia?: boolean }; // sem cópia: as alterações do código não puderam ser guardadas

/** O que foi feito das alterações do código da sala encerrada. */
export interface Encerramento { alteracoes: 'guardadas' | 'nao-guardadas' | 'nenhuma' }

export interface Limites {
  ativas: number;                     // em criação, prontas ou sendo retomadas
  total: number;                      // tudo o que ocupa a máquina: a pausada mantém a memória
}

/** Por que um preparo não teve vaga. `soDesteProjeto`: o de outro projeto poderia ter. */
export interface FaltaDeVaga { motivo: string; soDesteProjeto?: boolean }

export interface Conta { projetoId: string; modelo: string; tetoUsd: number; gastoUsd: number }

export const SALA_NAO_ENCONTRADA = 'Sala não encontrada.';

/** A mensagem de cada um pode ir para a tela. */
export class ErroDeAcesso extends Error {}
export class ErroDeCapacidade extends Error {
  constructor() {
    super('Não há capacidade para outra sala agora. Tente de novo mais tarde.');
  }
}
export class ErroDeImagemBase extends Error {
  constructor() {
    super('Este projeto ainda não está pronto para abrir salas. Fale com a equipe.');
  }
}
export class ErroDeEstado extends Error {
  constructor() {
    super('Esta sala não está pausada.');
  }
}
export const SALA_DESLIGADA = 'Esta sala não pode mais ser retomada. Encerre-a para abrir outra.';
export class ErroDeSalaDesligada extends Error {
  constructor() {
    super(SALA_DESLIGADA);
  }
}
export class ErroDeRetomada extends Error {
  constructor() {
    super('Não foi possível retomar a sala agora. Tente de novo em instantes.');
  }
}
export class ErroDeEncerramento extends Error {
  constructor() {
    super('Não foi possível encerrar a sala agora. Tente de novo em instantes.');
  }
}
/** Não vai para a tela do cliente: a mensagem é a da causa. */
export class ErroAoGuardar extends Error {
  constructor(causa: unknown) {
    super(causa instanceof Error ? causa.message : String(causa), { cause: causa });
  }
}
/** Outra operação está mexendo na sala, ou chegou querendo mexer. */
export class ErroDeSalaOcupada extends Error {
  constructor() {
    super('A sala está ocupada com outra operação.');
  }
}
/** A mensagem pode ir para a tela, ao lado do campo. */
export class ErroDeTeto extends Error {}
export class ErroDeConsulta extends Error {
  constructor(causa: unknown) {
    super('Não foi possível consultar as salas agora. Tente de novo em instantes.', { cause: causa });
  }
}

export interface DependenciasDasSalas {
  banco: Banco;
  projetos: Pick<Projetos, 'doUsuario'>;
  gerente: GerenteDeSalas;
  limites: Limites;
  pastaDeDados: string;
  prazoDaConsultaMs?: number;         // ao Incus
  terminarAnotacoes?: (id: string, prazoMs: number) => Promise<void>; // busca as últimas do agente; também nunca rejeita
  terminarPontos?: (id: string, prazoMs: number) => Promise<void>; // o mesmo, das mudanças e dos pontos
  terminarEspelho?: (id: string, prazoMs: number) => Promise<void>; // o último envio da branch; nunca rejeita nem passa do prazo
}

interface Linha {
  id: string;
  projetoId: string;
  projetoNome: string;
  comDadosFicticios: boolean;
  comDemonstracao: boolean;
  donoId: string;
  donoNome: string;
  branch: string;
  commit: string;
  criadaEm: Date;
  usadaEm: Date;
  encerradaEm: Date | null;
  guardou: Guardou;
  repositorio: string | null;
  branchCommit: string | null;
  branchErro: string | null;
  pontos: ContagemDePontos;
  tetoUsd: string;                    // o `pg` devolve numeric como texto
  gastoUsd: string;
}

/** Se havia alterações e foram guardadas; `false` se não puderam ser, e `null` se não havia o que guardar. Vai para o banco. */
type Guardou = boolean | null;

interface Consulta { panorama: Promise<Panorama>; inicio: number; venceEm: number }

interface Operacao { fim: Promise<void>; desistir(): void }

const PRAZO_DA_CONSULTA_MS = 10_000;
// A tela espera 120 s pelo encerramento. O que sobra fica para a resposta chegar.
const PRAZO_PARA_ENCERRAR_MS = 115_000;
const PRAZO_PARA_GUARDAR_MS = 75_000;
const MINIMO_PARA_GUARDAR_MS = 60_000; // com menos que isso não se tenta, porque a sala é destruída mesmo se não der certo
const RESERVA_PARA_REMOVER_MS = 25_000; // a VM que estava ligando pode recusar a remoção por até 15 s
const PRAZO_DO_ULTIMO_ENVIO_MS = 15_000; // da branch, dentro do que sobrar dos outros
const PRAZO_DAS_ANOTACOES_MS = 5000; // e dos pontos; ao mesmo tempo que o envio
const VALIDADE_DO_INICIO_MS = 2000;
const SEM_DONO = 'sem dono';
const ENCERRADAS_POR_VEZ = 20;

/** De quem é cada sala. O Incus diz o estado e as etapas; o banco, o dono, o projeto, o teto, o gasto e o último uso. */
export class Salas {
  private readonly destinos = new Destinos((id) => this.consultarDestino(id));
  private readonly avisos: ((salaId: string) => void)[] = [];
  private readonly avisosDaPausa: ((salaId: string) => void)[] = [];
  private readonly avisosDaRetomada: ((pronta: SalaPronta) => void)[] = [];
  private readonly avisadas = new Set<string>(); // os ids não se repetem
  // Com a linha gravada, ou sendo gravada, e ainda desconhecidas do gerente: não ter instância não quer dizer que acabaram.
  private readonly reservando = new Set<string>();

  private readonly operacoes = new Map<string, Operacao>(); // a última de cada sala, entre pausar, retomar e encerrar
  private readonly retomadas = new Map<string, Promise<void>>(); // as em andamento
  private readonly paradas = new Map<string, 'pausada' | 'desligada'>(); // segundo a última consulta
  // As que estão mudando entre pausada e pronta ocupam uma vaga, qualquer que seja o estado que uma consulta tenha visto.
  // O valor é quando a mudança terminou, em `relogio`, que conta também o começo das consultas.
  private readonly mudancas = new Map<string, number | undefined>();
  private falhaDaConsulta?: string; // a última: com o Incus fora, a mesma se repetiria a cada consulta
  private relogio = 0;
  private recente?: Consulta; // a que as páginas de início dividem

  constructor(private readonly d: DependenciasDasSalas) {}

  async abrir(usuario: Usuario, projetoId: string): Promise<SalaDoUsuario> {
    const projeto = (await this.d.projetos.doUsuario(usuario)).find(({ id }) => id === projetoId);
    if (!projeto) throw new ErroDeAcesso('Projeto não encontrado.');
    const id = randomBytes(4).toString('hex');
    this.reservando.add(id);
    let sala: Sala;
    try {
      const inicio = ++this.relogio;
      const panorama = await this.consultar();
      if (!panorama.imagens.includes(projetoId)) throw new ErroDeImagemBase();
      // Antes da instância: se a plataforma cair entre as duas, sobra uma linha a encerrar, e não uma VM sem dono.
      await this.reservar(id, projeto, usuario, panorama, inicio);
      try {
        sala = await this.d.gerente.criar(projeto, id);
      } catch (erro) {
        await this.fechar([id]);
        throw erro;
      }
    } finally {
      this.reservando.delete(id);
      this.recente = undefined;
    }
    const [linha] = await this.lerAbertas('salas.id = $1', [id]);
    if (!linha) throw new ErroDeAcesso(SALA_NAO_ENCONTRADA); // encerrada enquanto abria
    return juntar(sala, linha);
  }

  /** `undefined` também quando a sala é de outra pessoa. */
  async obter(usuario: Usuario, id: string): Promise<SalaDoUsuario | undefined> {
    // O administrador vê também as que não têm linha; os outros nem fazem o Incus ser consultado.
    if (usuario.papel !== 'administrador' && !(await this.podeAcessar(usuario, id))) return undefined;
    return (await this.listar(usuario)).find((sala) => sala.id === id);
  }

  /** As do usuário, da usada por último à mais antiga; o administrador vê todas, com as sem dono no fim. */
  async listar(usuario: Usuario): Promise<SalaDoUsuario[]> {
    return this.asDoUsuario(usuario, await this.consultar());
  }

  /** O que a página de início mostra. Ela fica aberta e se atualiza sozinha: uma consulta ao Incus serve a todas por 2 s. */
  async inicio(usuario: Usuario): Promise<{ salas: SalaDoUsuario[]; semVaga: boolean }> {
    const consulta = this.consultaRecente();
    const panorama = await consulta.panorama;
    const [salas, haVaga] = await Promise.all([
      this.asDoUsuario(usuario, panorama), this.haVaga(this.d.banco, panorama, consulta.inicio),
    ]);
    return { salas, semVaga: !haVaga };
  }

  /** Todas as abertas, com as sem dono no fim. Com o Incus fora do ar, as do banco, sem o estado. */
  async abertas(): Promise<{ salas: SalaAberta[]; semIncus: boolean }> {
    const panorama = await this.panoramaSePuder();
    const linhas = await this.lerAbertas('true', []);
    const semEstado = (linha: Linha): SalaAberta => (
      { ...juntar({ id: linha.id, commit: '', criadaEm: '', temposMs: {} }, linha), estado: undefined }
    );
    if (!panorama) return { salas: linhas.map(semEstado), semIncus: true };
    const ocupantes = new Set(panorama.ocupantes);
    const { comLinha, semLinha: outras } = cruzar(linhas, panorama);
    const delas = comLinha.flatMap(({ linha, sala }) => {
      if (sala) return [juntar(sala, linha)];
      return ocupantes.has(linha.id) ? [semEstado(linha)] : []; // fora do Incus, foi reservada há pouco
    });
    // A consulta ao Incus vale por 2 s, e pode ser de antes do encerramento. Passado mais que isso, a instância ficou para
    // trás: ocupa uma vaga, e só encerrando-a de novo ela sai.
    const encerradas = new Set((await this.d.banco.consultar<{ id: string }>(
      `SELECT id FROM salas WHERE id = ANY($1) AND encerrada_em > now() - interval '1 minute'`, [outras.map(({ id }) => id)],
    )).map(({ id }) => id));
    return { salas: [...delas, ...outras.filter(({ id }) => !encerradas.has(id)).map(semLinha)], semIncus: false };
  }

  /** Da última encerrada à primeira, em partes: `antes` é o id da última da parte anterior. */
  async encerradas(antes?: string): Promise<{ salas: SalaEncerrada[]; haMais: boolean }> {
    const linhas = await this.lerLinhas(
      `encerrada_em IS NOT NULL
       AND ($1::text IS NULL OR (encerrada_em, salas.id) < (SELECT encerrada_em, id FROM salas WHERE id = $1))
       ORDER BY encerrada_em DESC, salas.id DESC LIMIT ${ENCERRADAS_POR_VEZ + 1}`, [antes ?? null],
    );
    const salas = linhas.slice(0, ENCERRADAS_POR_VEZ).map((linha) => {
      const { id, projetoNome, donoNome, branch, commit, criadaEm, encerradaEm, guardou, tetoUsd, gastoUsd } = linha;
      return {
        id, projetoNome, donoNome, branch, commit, criadaEm: criadaEm.toISOString(), encerradaEm: encerradaEm!.toISOString(),
        tetoUsd: Number(tetoUsd), gastoUsd: Number(gastoUsd), ...(guardou === false && { semCopia: true }), ...daBranch(linha), ...dosPontos(linha),
      };
    });
    return { salas, haMais: linhas.length > ENCERRADAS_POR_VEZ };
  }

  /** Os projetos com imagem base pronta; `undefined` se não foi possível consultar o Incus. */
  async imagensProntas(): Promise<string[] | undefined> {
    return (await this.panoramaSePuder())?.imagens;
  }

  /** De todas as salas, abertas e encerradas. A soma é do banco, exata; só o total vira número. */
  async gastoPorProjeto(): Promise<Map<string, number>> {
    const linhas = await this.d.banco.consultar<{ projetoId: string; gastoUsd: string }>(
      'SELECT projeto_id AS "projetoId", sum(gasto_usd) AS "gastoUsd" FROM salas GROUP BY projeto_id',
    );
    return new Map(linhas.map(({ projetoId, gastoUsd }) => [projetoId, Number(gastoUsd)]));
  }

  /** Vale no próximo pedido. O gasto pode estar mudando: quem compara é o banco, ao gravar. */
  async mudarTeto(id: string, tetoUsd: unknown): Promise<void> {
    if (!eTetoValido(tetoUsd)) throw new ErroDeTeto(TETO_INVALIDO);
    if (!eIdDeSala(id)) throw new ErroDeAcesso(SALA_NAO_ENCONTRADA);
    const mudadas = await this.d.banco.consultar(
      'UPDATE salas SET teto_usd = $2 WHERE id = $1 AND encerrada_em IS NULL AND gasto_usd < $2::numeric RETURNING id', [id, tetoUsd],
    );
    if (mudadas.length > 0) return;
    const conta = await this.conta(id);
    if (!conta) throw new ErroDeAcesso(SALA_NAO_ENCONTRADA);
    const gasto = (Math.ceil(conta.gastoUsd * 100) / 100).toFixed(2).replace('.', ','); // para cima: este valor não serve
    throw new ErroDeTeto(`O teto precisa ser maior que o gasto da sala, que já é de US$ ${gasto}.`);
  }

  /** Aberta ou encerrada. */
  async existe(id: string): Promise<boolean> {
    return eIdDeSala(id) && (await this.d.banco.consultar('SELECT 1 FROM salas WHERE id = $1', [id])).length > 0;
  }

  private async panoramaSePuder(): Promise<Panorama | undefined> {
    try {
      return await this.consultaRecente().panorama;
    } catch (erro) {
      if (erro instanceof ErroDeConsulta) return undefined; // já está no log
      throw erro;
    }
  }

  private consultaRecente(): Consulta {
    if (!this.recente || performance.now() >= this.recente.venceEm) {
      const nova: Consulta = { inicio: this.relogio, panorama: this.consultar(), venceEm: Infinity };
      this.recente = nova;
      nova.panorama.then(
        () => (nova.venceEm = performance.now() + VALIDADE_DO_INICIO_MS),
        () => { if (this.recente === nova) this.recente = undefined; },
      );
    }
    return this.recente;
  }

  private async asDoUsuario(usuario: Usuario, panorama: Panorama): Promise<SalaDoUsuario[]> {
    const administrador = usuario.papel === 'administrador';
    const linhas = await this.lerAbertas('($1 OR salas.usuario_id = $2)', [administrador, usuario.id]);
    const { comLinha, semLinha: outras } = cruzar(linhas, panorama);
    const delas = comLinha.flatMap(({ linha, sala }) => (sala ? [juntar(sala, linha)] : []));
    return administrador ? [...delas, ...outras.map(semLinha)] : delas;
  }

  /** Todas as etapas cabem num prazo só, contado do pedido. Se não couberem, a sala fica, e pode-se tentar de novo. */
  async encerrar(usuario: Usuario, id: string): Promise<Encerramento> {
    const inicio = performance.now();
    const restaMs = () => PRAZO_PARA_ENCERRAR_MS - (performance.now() - inicio);
    let estavaAberta = false;
    let guardou: Guardou | undefined;
    const tarefa = async () => {
      estavaAberta = await this.podeAcessar(usuario, id);
      if (!estavaAberta && !(await this.obter(usuario, id))) throw new ErroDeAcesso(SALA_NAO_ENCONTRADA);
      this.operacoes.get(id)?.desistir();
      guardou = await this.naVezDa(id, () => this.encerrarNoPrazo(id, restaMs));
    };
    try {
      await comLimite(PRAZO_PARA_ENCERRAR_MS, tarefa, () => {
        console.error('A sala %s não foi encerrada em %d s.', id, PRAZO_PARA_ENCERRAR_MS / 1000);
        throw new ErroDeEncerramento();
      });
    } catch (erro) {
      // Outro pedido, ou o prazo dela, pode tê-la encerrado enquanto este esperava.
      if (erro instanceof ErroDeEncerramento && estavaAberta && !(await this.podeAcessar(usuario, id).catch(() => true))) guardou = undefined;
      else throw erro;
    }
    if (guardou === undefined) guardou = await this.lerGuardou(id); // a sala já tinha acabado: vale o que quem a encerrou gravou
    return { alteracoes: guardou === null ? 'nenhuma' : guardou ? 'guardadas' : 'nao-guardadas' };
  }

  /** Nunca rejeita: a sala já foi encerrada, e o administrador ainda vê o que foi gravado. */
  private async lerGuardou(id: string): Promise<Guardou> {
    const lidas = this.d.banco.consultar<{ guardou: Guardou }>('SELECT alteracoes_guardadas AS guardou FROM salas WHERE id = $1', [id]);
    const [linha] = await lidas.catch((erro: unknown) => {
      console.error('Não foi possível ler se as alterações da sala %s foram guardadas: %s', id, resumirFalha(erro));
      return [];
    });
    return linha?.guardou ?? null;
  }

  /** `undefined` se não havia mais instância, ou se ela nunca ficou pronta. */
  private async encerrarNoPrazo(id: string, restaMs: () => number): Promise<Guardou | undefined> {
    let guardou: Guardou | undefined;
    await this.d.gerente.aguardarParada(id);
    const guardarMs = Math.min(PRAZO_PARA_GUARDAR_MS, restaMs() - RESERVA_PARA_REMOVER_MS);
    if (guardarMs >= MINIMO_PARA_GUARDAR_MS) {
      guardou = await this.tentarGuardar(id, guardarMs);
      if (guardou !== undefined) await this.enviarPorUltimo(id, restaMs() - RESERVA_PARA_REMOVER_MS);
    } else {
      const naoConsultou = (erro: unknown) => this.naoEncerrou(id, erro);
      const sala = await this.d.gerente.obter(id).catch(naoConsultou);
      if (!sala) {
        // Enquanto cria ou remove a instância, o Incus não mostra a configuração dela, e ela não é vista como sala.
        const { ocupantes } = await this.d.gerente.consultar().catch(naoConsultou);
        if (ocupantes.includes(id)) this.naoEncerrou(id, 'o Incus ainda está criando ou removendo a instância');
        return undefined; // o pedido anterior já a encerrou
      }
      if (temAlteracoes(sala) || restaMs() <= 0) this.naoEncerrou(id, 'a espera pela VM gastou o tempo de guardar as alterações');
    }
    try {
      await this.destruir(id, restaMs());
    } catch (erro) {
      if (erro instanceof ErroDoBanco) throw erro;
      this.naoEncerrou(id, erro);
    }
    return guardou;
  }

  /**
   * O que só existe na VM. Nada disto segura o encerramento: o envio da branch que não couber no prazo continua depois, com o
   * que já tiver sido copiado.
   */
  private async enviarPorUltimo(id: string, sobraMs = Infinity): Promise<void> {
    if (sobraMs <= 0) return;
    await Promise.all([
      this.d.terminarEspelho?.(id, Math.min(PRAZO_DO_ULTIMO_ENVIO_MS, sobraMs)),
      this.d.terminarAnotacoes?.(id, Math.min(PRAZO_DAS_ANOTACOES_MS, sobraMs)),
      this.d.terminarPontos?.(id, Math.min(PRAZO_DAS_ANOTACOES_MS, sobraMs)),
    ]);
  }

  private naoEncerrou(id: string, motivo: unknown): never {
    console.error('A sala %s não pôde ser encerrada: %s', id, resumirFalha(motivo));
    throw new ErroDeEncerramento();
  }

  /** A falha não impede de encerrar pelo botão: quem encerra é avisado, e o motivo fica no log. */
  private async tentarGuardar(id: string, guardarMs: number): Promise<Guardou | undefined> {
    let guardou: Guardou | undefined = false;
    const desistencia = new AbortController();
    const prazo = setTimeout(() => desistencia.abort(new Error(`Não terminou em ${Math.round(guardarMs / 1000)} s.`)), guardarMs);
    try {
      guardou = await this.guardarAlteracoes(id, desistencia.signal);
    } catch (erro) {
      console.error('As alterações da sala %s não puderam ser guardadas antes de encerrá-la: %s', id, resumirFalha(erro));
    } finally {
      clearTimeout(prazo);
    }
    await this.registrarGuardou(id, guardou);
    return guardou;
  }

  /**
   * Antes de destruir: sem a instância, qualquer consulta ao Incus pode encerrar a linha. A já encerrada só muda se agora
   * houver uma cópia que faltava.
   */
  private async registrarGuardou(id: string, guardou: Guardou | undefined): Promise<void> {
    if (guardou === undefined) return;
    await this.d.banco.consultar(
      'UPDATE salas SET alteracoes_guardadas = $2 WHERE id = $1 AND (encerrada_em IS NULL OR $2)', [id, guardou],
    );
  }

  /** Lança, sem destruir, se não conseguir guardar as alterações. `aindaVencida` é conferido depois de guardá-las. */
  async encerrarPorPrazo(id: string, aindaVencida: () => Promise<boolean>): Promise<void> {
    if (this.operacoes.has(id)) return; // fica para a próxima conferência
    await this.naVezDa(id, async (desistir) => {
      const guardou = await this.guardarAlteracoes(id, desistir).catch((erro: unknown) => { throw new ErroAoGuardar(erro); });
      if (guardou !== undefined) await this.enviarPorUltimo(id);
      // Quem pediu a retomada enquanto isso está na fila, e quer a sala.
      if (!(await aindaVencida()) || this.retomadas.has(id)) return;
      await this.registrarGuardou(id, guardou);
      await this.destruir(id);
    });
  }

  /**
   * Congela a sala pronta. As ligações com a VM são fechadas antes. Se `usadaNoMeio` disser que alguém a usou enquanto
   * isso, ela volta na mesma hora.
   */
  async pausar(id: string, usadaNoMeio: () => boolean = () => false): Promise<void> {
    if (this.operacoes.has(id)) return; // fica para a próxima conferência
    await this.naVezDa(id, async (desistir) => {
      this.mudancas.set(id, undefined);
      try {
        const antes = await this.consultarDestino(id);
        if (!antes || usadaNoMeio()) return;
        this.destinos.suspender(id);
        for (const avisar of this.avisosDaPausa) protegido(id, () => avisar(id));
        try {
          await this.d.gerente.pausar(id);
        } catch (erro) {
          this.reativar(antes);
          throw erro;
        }
        if (!usadaNoMeio() || desistir.aborted) return;
        this.reativar(await this.d.gerente.retomar(id, desistir));
      } finally {
        this.mudancas.set(id, ++this.relogio);
      }
    });
  }

  /**
   * O que foi publicado na sala, num bundle em `destino`. Lança `ErroDeSalaOcupada` se outra operação já estiver mexendo
   * nela, ou se alguém a encerrar nesse meio-tempo.
   */
  async guardarCommits(id: string, destino: string): Promise<'commits' | 'nada' | undefined> {
    if (this.operacoes.has(id)) throw new ErroDeSalaOcupada();
    return this.naVezDa(id, (desistir) => (
      ateDesistir(desistir, () => this.d.gerente.guardarCommits(id, destino, desistir)).catch((erro: unknown) => {
        throw desistir.aborted ? new ErroDeSalaOcupada() : erro;
      })
    ));
  }

  /** Termina com a aplicação respondendo. Os pedidos simultâneos esperam a mesma retomada; a que já está pronta, nada. */
  async retomar(usuario: Usuario, id: string): Promise<void> {
    if (!(await this.podeAcessar(usuario, id))) throw new ErroDeAcesso(SALA_NAO_ENCONTRADA);
    let retomada = this.retomadas.get(id);
    if (!retomada) {
      retomada = this.naVezDa(id, (desistir) => this.fazerRetomada(id, desistir)).finally(() => this.retomadas.delete(id));
      this.retomadas.set(id, retomada);
    }
    await retomada;
  }

  /** Só no banco, para ser conferido a cada pedido: é do dono, mesmo desvinculado do projeto, e do administrador. */
  async podeAcessar(usuario: Usuario, id: string): Promise<boolean> {
    if (!eIdDeSala(id)) return false;
    const achadas = await this.d.banco.consultar(
      'SELECT 1 FROM salas WHERE id = $1 AND encerrada_em IS NULL AND ($2 OR usuario_id = $3)',
      [id, usuario.papel === 'administrador', usuario.id],
    );
    return achadas.length > 0;
  }

  /** Se foi esta pessoa que abriu a sala. O administrador também acessa as dos outros. */
  async eDeQuemAbriu({ id: usuarioId }: Usuario, id: string): Promise<boolean> {
    return (await this.d.banco.consultar('SELECT 1 FROM salas WHERE id = $1 AND usuario_id = $2', [id, usuarioId])).length > 0;
  }

  /** Onde a aplicação da sala responde, se ela estiver pronta. Pode vir da memória. Não confere o acesso. */
  destino(id: string): Promise<SalaPronta | undefined> {
    return this.destinos.obter(id);
  }

  /** O destino e, sem ele, se é por a sala estar pausada ou desligada. Não confere o acesso. */
  async situacao(id: string): Promise<{ pronta?: SalaPronta; pausada: boolean; desligada?: true }> {
    const pronta = await this.destinos.obter(id);
    if (pronta) return { pronta, pausada: false };
    const parada = this.paradas.get(id);
    if (parada === 'desligada') return { pausada: false, desligada: true };
    return { pausada: parada === 'pausada' || this.destinos.suspensa(id) };
  }

  /** O mesmo que `destino`, sempre com uma consulta nova. */
  renovarDestino(id: string): Promise<SalaPronta | undefined> {
    return this.destinos.renovar(id);
  }

  ocuparEndereco(id: string, endereco: Endereco): void {
    this.destinos.ocupar(id, endereco);
  }

  /** As que têm dono, para retomar a conversa delas na subida da plataforma. */
  async prontas(): Promise<SalaPronta[]> {
    const { salas } = await this.consultar();
    const comDono = new Set(await this.lerIdsAbertos(this.d.banco));
    return salas.flatMap(({ sala, endereco, prontidao }) =>
      endereco && prontidao && comDono.has(sala.id) ? [{ sala, endereco, prontidao }] : []);
  }

  async registrarCommit(id: string, commit: string): Promise<void> {
    await this.d.banco.consultar('UPDATE salas SET commit = $2 WHERE id = $1', [id, commit]);
  }

  /** O que o portão precisa saber para atender o agente da sala; `undefined` se ela já foi encerrada. */
  async conta(id: string): Promise<Conta | undefined> {
    const [linha] = await this.d.banco.consultar<Omit<Conta, 'tetoUsd' | 'gastoUsd'> & { tetoUsd: string; gastoUsd: string }>(
      `SELECT projeto_id AS "projetoId", coalesce(salas.modelo, projetos.modelo) AS modelo, teto_usd AS "tetoUsd", gasto_usd AS "gastoUsd"
       FROM salas JOIN projetos ON projetos.id = projeto_id WHERE salas.id = $1 AND encerrada_em IS NULL`, [id],
    );
    return linha && { ...linha, tetoUsd: Number(linha.tetoUsd), gastoUsd: Number(linha.gastoUsd) };
  }

  /** Também depois do fim da sala: a última chamada pode terminar depois dela. */
  async registrarGasto(id: string, usd: number): Promise<void> {
    const gravadas = await this.d.banco.consultar('UPDATE salas SET gasto_usd = greatest(0, gasto_usd + $2) WHERE id = $1 RETURNING id', [id, usd]);
    if (gravadas.length === 0) console.error('Gasto de US$ %s numa sala que o banco não conhece: %s', usd.toFixed(6), id);
  }

  /** Avisa de cada sala que acabou, também das apagadas por fora da plataforma. */
  aoEncerrar(avisar: (salaId: string) => void): void {
    this.avisos.push(avisar);
  }

  /** Avisa antes de a VM ser congelada, para que ninguém fique ligado a ela. */
  aoPausar(avisar: (salaId: string) => void): void {
    this.avisosDaPausa.push(avisar);
  }

  aoRetomar(avisar: (pronta: SalaPronta) => void): void {
    this.avisosDaRetomada.push(avisar);
  }

  private async fazerRetomada(id: string, desistir: AbortSignal): Promise<void> {
    const inicio = ++this.relogio;
    const panorama = await this.consultar();
    const { sala, endereco, prontidao } = panorama.salas.find((item) => item.sala.id === id) ?? {};
    const estado = sala?.estado;
    if (!sala || desistir.aborted) throw new ErroDeAcesso(SALA_NAO_ENCONTRADA); // encerrada enquanto isso
    if (estado === 'pronta') {
      // Uma pausa que não se soube se deu certo pode ter deixado no ar a sala que aqui consta como pausada.
      if (this.destinos.suspensa(id) && endereco && prontidao) this.reativar({ sala, endereco, prontidao });
      return;
    }
    if (estado === 'desligada') throw new ErroDeSalaDesligada();
    if (estado !== 'pausada') throw new ErroDeEstado();
    try {
      await this.comTrava(async (banco) => {
        if (!(await this.haVaga(banco, panorama, inicio, id))) throw new ErroDeCapacidade();
        this.mudancas.set(id, undefined);
      });
      desistir.throwIfAborted();
      this.reativar(await this.d.gerente.retomar(id, desistir));
    } catch (erro) {
      if (erro instanceof ErroDeCapacidade) throw erro;
      if (desistir.aborted) throw new ErroDeAcesso(SALA_NAO_ENCONTRADA);
      console.error('A sala %s não pôde ser retomada: %s', id, resumirFalha(erro));
      throw new ErroDeRetomada();
    } finally {
      if (this.mudancas.has(id)) this.mudancas.set(id, ++this.relogio);
    }
  }

  private reativar(pronta: SalaPronta): void {
    this.paradas.delete(pronta.sala.id);
    this.destinos.reativar(pronta);
    for (const avisar of this.avisosDaRetomada) protegido(pronta.sala.id, () => avisar(pronta));
  }

  private async guardarAlteracoes(id: string, desistir: AbortSignal): Promise<Guardou | undefined> {
    const destino = join(this.d.pastaDeDados, 'salas', id, 'alteracoes.patch');
    const guardou = await ateDesistir(desistir, () => this.d.gerente.guardarAlteracoes(id, destino, desistir));
    return guardou === false ? null : guardou;
  }

  private async destruir(id: string, ...limiteMs: [number?]): Promise<void> {
    await this.d.gerente.destruir(id, ...limiteMs);
    await this.fechar([id]);
    this.avisar(id); // a sem dono não tem linha que se feche
  }

  /** Pausar, retomar e encerrar a mesma sala não se cruzam. Desistir vale também para as que ainda esperam a vez. */
  private async naVezDa<T>(id: string, acao: (desistir: AbortSignal) => Promise<T>): Promise<T> {
    const anterior = this.operacoes.get(id);
    const desistencia = new AbortController();
    const vez = (async () => {
      await anterior?.fim;
      return acao(desistencia.signal);
    })();
    const operacao: Operacao = {
      fim: vez.then(() => {}, () => {}),
      desistir: () => {
        desistencia.abort();
        anterior?.desistir();
      },
    };
    this.operacoes.set(id, operacao);
    try {
      return await vez;
    } finally {
      if (this.operacoes.get(id) === operacao) this.operacoes.delete(id);
      this.recente = undefined;
    }
  }

  /** Toda consulta que dá certo encerra as linhas cuja instância não existe mais. */
  private async consultar(): Promise<Panorama> {
    const antes = await this.lerIdsAbertos(this.d.banco);
    // Logo antes de o gerente ser chamado: as que deixarem de ser reserva daqui em diante ele já conhece.
    const candidatas = antes.filter((id) => !this.reservando.has(id));
    const prazoMs = this.d.prazoDaConsultaMs ?? PRAZO_DA_CONSULTA_MS;
    let panorama: Panorama;
    try {
      panorama = await comLimite(prazoMs, () => this.d.gerente.consultar(), () => {
        throw new Error(`a consulta não terminou em ${prazoMs} ms`);
      });
    } catch (erro) {
      const mensagem = erro instanceof Error ? erro.message : String(erro);
      if (mensagem !== this.falhaDaConsulta) console.error('Falha ao consultar as salas no Incus: %s', mensagem.replace(/\s+/g, ' '));
      this.falhaDaConsulta = mensagem;
      throw new ErroDeConsulta(erro);
    }
    this.falhaDaConsulta = undefined;
    const existentes = idsDe(panorama);
    const sumidas = candidatas.filter((id) => !existentes.has(id));
    if (sumidas.length > 0) await this.fechar(sumidas);
    for (const { sala: { id, estado } } of panorama.salas) {
      if (estado === 'pausada' || estado === 'desligada') this.paradas.set(id, estado);
      else this.paradas.delete(id);
    }
    return panorama;
  }

  private async consultarDestino(id: string): Promise<SalaPronta | undefined> {
    const { sala, endereco, prontidao } = (await this.consultar()).salas.find((item) => item.sala.id === id) ?? {};
    return sala && endereco && prontidao && { sala, endereco, prontidao };
  }

  private async reservar(id: string, projeto: Projeto, usuario: Usuario, panorama: Panorama, inicio: number): Promise<void> {
    await this.comTrava(async (banco) => {
      if (!(await this.haVaga(banco, panorama, inicio))) throw new ErroDeCapacidade();
      // Quem lê o token e a conta só tem o id. Sorteado de novo na próxima tentativa.
      if ((await banco.consultar('SELECT 1 FROM preparos WHERE id = $1', [id])).length > 0) throw new ErroDeCapacidade();
      await banco.consultar(
        'INSERT INTO salas (id, projeto_id, usuario_id, branch, teto_usd, modelo, repositorio) VALUES ($1, $2, $3, $4, $5, $6, $7)',
        [id, projeto.id, usuario.id, projeto.branch, projeto.tetoPorSalaUsd, projeto.modelo, projeto.repositorio],
      );
    });
  }

  /**
   * A vaga do preparo sai das mesmas das salas. `gravar` a ocupa no banco, sob a mesma trava, e diz se ocupou: ela é dele
   * enquanto constar como em andamento, mesmo sem VM. Sem vaga, devolve o que falta para haver uma. O que sobrou do preparo de
   * outro projeto ocupa a dele até sair, e só isso. O que sobrou do próprio ficaria na mesma vaga que a VM nova: sai antes.
   */
  async reservarPreparo(projetoId: string, gravar: (banco: Banco) => Promise<boolean>): Promise<boolean | FaltaDeVaga> {
    const inicio = ++this.relogio;
    const panorama = await this.consultar();
    if (panorama.ocupantes.includes(vagaDoPreparo(projetoId))) {
      return { motivo: 'esperando a plataforma apagar a máquina de teste do preparo anterior deste projeto', soDesteProjeto: true };
    }
    const sobras = panorama.ocupantes.filter(eVagaDePreparo).map((ocupante) => ocupante.slice(vagaDoPreparo('').length));
    let reservou: boolean | FaltaDeVaga = {
      motivo: 'esperando uma vaga entre as salas ativas' +
        (sobras.length > 0 ? `: sobrou a máquina de teste de um preparo de ${sobras.join(', ')}, que a plataforma está tentando apagar` : ''),
    };
    await this.comTrava(async (banco) => {
      if (await this.haVaga(banco, panorama, inicio)) reservou = await gravar(banco);
    });
    this.recente = undefined;
    return reservou;
  }

  /** A trava faz as aberturas e as retomadas simultâneas contarem uma de cada vez, já com a vaga da anterior. */
  private comTrava(acao: (banco: Banco) => Promise<void>): Promise<void> {
    return this.d.banco.transacao(async (banco) => {
      await banco.consultar('LOCK TABLE salas IN SHARE ROW EXCLUSIVE MODE');
      await acao(banco);
    });
  }

  /** `inicio`: antes de consultar o panorama. `retomada`: a sala que quer a vaga, e que já conta no total. */
  private async haVaga(banco: Banco, panorama: Panorama, inicio: number, retomada?: string): Promise<boolean> {
    const { ativas, total } = this.d.limites;
    const comEstado = new Map(panorama.salas.map(({ sala }) => [sala.id, sala.estado]));
    const existentes = idsDe(panorama);
    const reservadas = (await this.lerIdsAbertos(banco)).filter((aberta) => !existentes.has(aberta));
    const preparos = await banco.consultar<{ projetoId: string }>(
      `SELECT projeto_id AS "projetoId" FROM preparos WHERE estado IN ('explorando', 'provando', 'estudando')`,
    );
    const ocupam = [...new Set([...panorama.ocupantes, ...reservadas, ...preparos.map(({ projetoId }) => vagaDoPreparo(projetoId))])];
    const mudou = (id: string) => this.mudancas.has(id) && (this.mudancas.get(id) ?? Infinity) > inicio;
    // Sem estado: reservada, ou sendo criada ou removida no Incus.
    const emUso = ocupam.filter((id) => id !== retomada && (['criando', 'pronta', undefined].includes(comEstado.get(id)) || mudou(id)));
    return emUso.length < ativas && (retomada !== undefined || ocupam.length < total);
  }

  private async fechar(ids: string[]): Promise<void> {
    const fechadas = await this.d.banco.consultar<{ id: string }>(
      'UPDATE salas SET encerrada_em = now() WHERE id = ANY($1) AND encerrada_em IS NULL RETURNING id', [ids],
    );
    for (const { id } of fechadas) this.avisar(id);
  }

  private avisar(id: string): void {
    if (this.avisadas.has(id)) return;
    this.avisadas.add(id);
    this.destinos.esquecer(id);
    this.paradas.delete(id);
    this.mudancas.delete(id);
    for (const avisar of this.avisos) protegido(id, () => avisar(id));
  }

  private async lerIdsAbertos(banco: Banco): Promise<string[]> {
    return (await banco.consultar<{ id: string }>('SELECT id FROM salas WHERE encerrada_em IS NULL')).map(({ id }) => id);
  }

  private lerAbertas(condicao: string, parametros: unknown[]): Promise<Linha[]> {
    return this.lerLinhas(`encerrada_em IS NULL AND ${condicao} ORDER BY usada_em DESC, salas.id`, parametros);
  }

  private lerLinhas(condicaoEOrdem: string, parametros: unknown[]): Promise<Linha[]> {
    return this.d.banco.consultar<Linha>(
      `SELECT salas.id, projeto_id AS "projetoId", projetos.nome AS "projetoNome",
         coalesce(projetos.demonstracao, projetos.demonstracao_aprendida) IS NOT NULL AS "comDemonstracao",
         projetos.dados_ficticios IS NOT NULL AS "comDadosFicticios", usuario_id AS "donoId", usuarios.nome AS "donoNome",
         salas.branch, salas.commit, criada_em AS "criadaEm", usada_em AS "usadaEm", encerrada_em AS "encerradaEm",
         teto_usd AS "tetoUsd", gasto_usd AS "gastoUsd", alteracoes_guardadas AS guardou,
         salas.repositorio, branch_commit AS "branchCommit", branch_erro AS "branchErro",
         (SELECT json_build_object('total', count(*), 'pendentes', count(*) FILTER (WHERE estado = 'rascunho'),
            'atrasados', count(*) FILTER (WHERE estado IN ('na-fila', 'criando', 'impossivel') AND atraso IS NOT NULL))
          FROM pontos WHERE sala_id = salas.id AND estado <> 'removido') AS pontos
       FROM salas JOIN projetos ON projetos.id = projeto_id JOIN usuarios ON usuarios.id = usuario_id
       WHERE ${condicaoEOrdem}`,
      parametros,
    );
  }
}

/** Um aviso que falha não impede os outros. */
function protegido(id: string, avisar: () => void): void {
  try {
    avisar();
  } catch (erro) {
    console.error('Falha ao avisar da mudança da sala %s:', id, erro);
  }
}

function idsDe({ salas, ocupantes }: Panorama): Set<string> {
  return new Set([...salas.map(({ sala }) => sala.id), ...ocupantes]);
}

/** O que o banco e o Incus dizem de cada sala, na ordem das linhas, e as que só o Incus conhece. */
function cruzar(linhas: Linha[], { salas }: Panorama): { comLinha: { linha: Linha; sala?: Sala }[]; semLinha: Sala[] } {
  const porId = new Map(salas.map(({ sala }) => [sala.id, sala]));
  const comLinha = linhas.map((linha) => ({ linha, sala: porId.get(linha.id) }));
  for (const { id } of linhas) porId.delete(id);
  return { comLinha, semLinha: [...porId.values()] };
}

function juntar<T extends Pick<Sala, 'id' | 'commit' | 'criadaEm' | 'temposMs'>>(sala: T, linha: Linha) {
  const { projetoId, projetoNome, comDadosFicticios, comDemonstracao, donoId, donoNome, branch, commit } = linha;
  return {
    ...sala, projetoId, projetoNome, comDadosFicticios, comDemonstracao, donoId, donoNome, branch,
    commit: commit || sala.commit,
    criadaEm: sala.criadaEm || linha.criadaEm.toISOString(),
    usadaEm: linha.usadaEm.toISOString(),
    tetoUsd: Number(linha.tetoUsd),
    gastoUsd: Number(linha.gastoUsd),
    ...daBranch(linha),
    ...dosPontos(linha),
  };
}

const dosPontos = ({ pontos }: Linha) => (pontos.total > 0 ? { pontos } : {});

function daBranch({ id, repositorio, branchCommit, branchErro }: Linha) {
  return {
    ...(repositorio && branchCommit && { branchNoGithub: `${repositorio.replace(/\.git$/, '')}/tree/sala/${id}` }),
    ...(branchErro !== null && { atrasoDaBranch: branchErro }),
  };
}

function semLinha(sala: Sala): SalaDoUsuario {
  return {
    ...sala, projetoNome: sala.projetoId || 'projeto desconhecido', donoNome: SEM_DONO, usadaEm: sala.criadaEm,
    tetoUsd: 0, gastoUsd: 0, comDadosFicticios: false, comDemonstracao: false,
  };
}
