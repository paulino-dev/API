import { ErroDoBanco, type Banco } from '../banco/banco.js';
import { ateDesistir } from '../com-limite.js';
import type { Permissao } from '../github/acesso.js';
import { ErroDeIssue, TENTA_DE_NOVO, type conferirIssues, type criarIssue, type NomeDaImagem, type procurarIssue } from '../github/issues.js';
import { ErroDeProjeto, mesmoRepositorio, type Projeto, type Projetos } from '../projetos/projetos.js';
import { resumirFalha } from '../salas/configuracao-da-sala.js';
import type { Espelho } from '../salas/espelho.js';
import { problemaDosTextos, type TelaGuardada } from './filtro.js';
import { arquivoDaImagem, type QualImagem } from './imagens.js';
import { imagensDe, VOLTAR_A_RASCUNHO } from './pontos.js';
import { marcaDoPonto, montarIssue, type PontoParaIssue } from './texto-da-issue.js';

export interface DependenciasDaFila {
  banco: Banco;
  projetos: Pick<Projetos, 'acessoAoGithub' | 'comSegredos' | 'conferirIssues' | 'listar'>;
  github: {
    criar: typeof criarIssue;
    procurar: typeof procurarIssue;
    conferir: typeof conferirIssues;
    anexar(repositorio: string, chave: string, issue: number, imagens: { arquivo: string; nome: NomeDaImagem }[]): Promise<void>;
  };
  esperarBranch: Espelho['esperarEnvio'];
  avisar: (salaId: string) => void; // a lista de pontos da sala mudou
  pastaDeDados: string;
}

const MINUTO_MS = 60_000;
const ESPERAS_MS = [1, 5, 15, 60].map((minutos) => minutos * MINUTO_MS); // a última se repete
const MAIOR_ESPERA_MS = 24 * 60 * MINUTO_MS;
const ENTRE_ISSUES_MS = 1000; // o que o GitHub pede a quem cria várias
const ATE_APARECER_MS = 60_000; // a lista do GitHub demora a mostrar uma issue nova: antes disso, não a achar não quer dizer nada
const PRAZO_DA_BRANCH_MS = 15_000;
const PARADO_MS = 60 * MINUTO_MS; // alguém pode ter agido no GitHub sem mexer no cadastro
const TENTATIVAS_DAS_IMAGENS = 3;

const PROBLEMA = 'A plataforma teve um problema ao preparar esta issue. Ela tenta de novo.';
const CHAVE_ILEGIVEL = 'A chave do GitHub do projeto não pôde ser lida. Cadastre-a de novo no projeto.';
const OUTRO_REPOSITORIO = 'O repositório do projeto mudou depois que a sala abriu, ou não se sabe de qual ela é. O ponto não é enviado a outro.';
const TALVEZ_NO_ANTERIOR = `${OUTRO_REPOSITORIO} A issue pode ter sido criada no anterior: confira lá.`;
const TIRE_O_SEGREDO = 'Tire o ponto da fila e peça que ele seja enviado de novo sem isso.';
const PROBLEMA_NAS_IMAGENS = 'A plataforma teve um problema ao anexar as imagens.';
const IMAGENS_INTERROMPIDAS = 'A plataforma foi interrompida enquanto anexava as imagens.';
const IMAGENS_PERDIDAS = 'As imagens não estão mais na plataforma.';
const IMAGENS_DE_OUTRO = 'O repositório do projeto mudou antes de as imagens serem anexadas.';

interface Ponto {
  id: string;
  salaId: string;
  numero: number;
  projetoId: string;
  repositorio: string | null; // o da sala
  estado: 'na-fila' | 'criando' | 'enviado' | 'impossivel';
  enviadoEm: Date;
  tentadoEm: Date | null;
  tentativas: number;
  atraso: string | null;
  issue: number | null;
  imagensDaIssue: ImagemDaIssue[] | null;
  reve: number | null;
  esperaOutro: boolean; // o que ele revê ainda não tem issue
}
type ImagemDaIssue = Pick<QualImagem, 'mudanca' | 'tela'> & { nome: NomeDaImagem };
interface Acesso { repositorio: string; chave: string; segredos: string[] }
interface NaBranch { commit?: string; pendente: boolean }
interface Conteudo extends Pick<PontoParaIssue, 'titulo' | 'descricao' | 'frase' | 'quemAbriu'> {
  fraseDe: string | null;
  tela: string | null;
  simulado: string | null;
  mudancas: number[];
  enviadoEm: Date;
  permissao: Permissao | null;
  reveIssue: number | null;
}
interface Mudanca { numero: number; commit: string; telas: TelaGuardada[]; desfeita: boolean }

/**
 * Faz de cada ponto enviado uma issue, e uma só. `criando` é gravado antes de o GitHub ser chamado: um ponto que ficou nele pode já
 * ter issue, e é procurado pela marca antes de qualquer nova criação. A fila está no banco; aqui, só o que se espera.
 */
export class FilaDeIssues {
  private iniciada = false;
  private parado = false;
  private deNovo = false;
  private rodando?: Promise<void>;
  private relogio?: NodeJS.Timeout;
  private readonly desistencia = new AbortController();
  /**
   * Quando cada um pode ser tentado; `Infinity`, só depois de alguém agir. `parado`: o projeto depende de alguém, e não de uma espera
   * que o GitHub pediu. O do ponto só vale para aquele envio dele.
   */
  private readonly projetos = new Map<string, { ate: number; motivo: string; parado: boolean }>();
  private readonly pontos = new Map<string, { ate: number; projetoId: string; envio: number }>();
  private readonly criadas = new Map<string, number>(); // as issues cujo número ainda não foi gravado
  private readonly aReviver = new Set<string>(); // os projetos em que alguém mexeu: o repositório pode ter voltado a ser o das salas
  private faltaReviver = false; // na subida, os projetos não puderam ser lidos
  private retomadas = 0;

  constructor(private readonly d: DependenciasDaFila) {}

  /** Na subida, com a porta já ocupada: outra plataforma também poderia estar enviando. Nunca rejeita. */
  async iniciar(): Promise<void> {
    if (this.parado) return;
    try {
      await Promise.all((await this.d.projetos.listar()).map(({ id }) => this.conferirPermissao(id)));
    } catch (erro) {
      console.error('As permissões de criar issues não puderam ser conferidas: %s', resumirFalha(erro));
      this.faltaReviver = true;
    }
    this.iniciada = true;
    this.acordar();
  }

  /** A fila pode ter mudado. */
  chegou(): void {
    this.acordar();
  }

  /** Alguém mexeu no projeto: o que dependia disso volta a andar. A espera que o GitHub pediu continua valendo. */
  retomar(projetoId: string): void {
    this.retomadas++;
    this.aReviver.add(projetoId);
    if (this.projetos.get(projetoId)?.parado) this.projetos.delete(projetoId);
    for (const [id, espera] of this.pontos) if (espera.projetoId === projetoId) this.pontos.delete(id);
    this.acordar();
  }

  /** Pergunta ao GitHub se a chave do projeto cria issues, e retoma os pontos dele. Nunca rejeita. */
  async conferirPermissao(projetoId: string): Promise<void> {
    await this.conferir(projetoId);
    this.retomar(projetoId);
  }

  private async conferir(projetoId: string): Promise<void> {
    try {
      await this.d.projetos.conferirIssues(projetoId, this.d.github.conferir);
    } catch (erro) {
      if (!this.parado) console.error('A permissão de criar issues no projeto %s não pôde ser conferida: %s', projetoId, resumirFalha(erro));
    }
  }

  /** Espera a chamada em andamento, e não começa outra. */
  async parar(): Promise<void> {
    this.parado = true;
    this.desistencia.abort();
    clearTimeout(this.relogio);
    this.relogio = undefined;
    await this.rodando;
  }

  private acordar(): void {
    this.deNovo = true;
    if (this.iniciada && !this.parado) this.rodando ??= this.trabalhar();
  }

  /** Um trabalho só: quem chega durante ele faz com que olhe a fila de novo. Nunca rejeita. */
  private async trabalhar(): Promise<void> {
    clearTimeout(this.relogio);
    this.relogio = undefined;
    const esperadas = new Set<string>(); // as salas cuja branch já foi esperada
    let esperaMs = Infinity;
    do {
      this.deNovo = false;
      try {
        if (this.faltaReviver) await this.refazerSubida();
        await this.reviver();
        const proximo = await this.escolher(esperadas);
        if ('ponto' in proximo) {
          this.deNovo = true;
          if (this.parado) break;
          await this.tratar(proximo.ponto, esperadas);
          await this.pausar();
        } else esperaMs = proximo.esperaMs;
      } catch (erro) {
        console.error('A fila de issues não pôde ser lida: %s', resumirFalha(erro));
        esperaMs = ESPERAS_MS[0]!;
      }
    } while (this.deNovo && !this.parado);
    this.rodando = undefined;
    if (!this.parado && esperaMs !== Infinity) {
      this.relogio = setTimeout(() => this.acordar(), Math.min(Math.max(esperaMs, 1), MAIOR_ESPERA_MS));
    }
  }

  /** Sem esperar o GitHub, que pode demorar: `parar` espera este trabalho. */
  private async refazerSubida(): Promise<void> {
    const projetos = await this.d.projetos.listar();
    this.faltaReviver = false;
    for (const { id } of projetos) {
      this.aReviver.add(id);
      void this.conferir(id);
    }
  }

  /** Devolve ao envio o que não pôde ir, se o repositório do projeto voltou a ser o da sala. O que talvez tenha issue é procurado antes. */
  private async reviver(): Promise<void> {
    for (const projetoId of this.aReviver) {
      this.aReviver.delete(projetoId); // antes: alguém pode mexer de novo enquanto isto anda
      try {
        const parados = await this.d.banco.consultar<Ponto & { atual: string }>(
          `SELECT ponto.id, ponto.sala_id AS "salaId", ponto.estado, salas.repositorio, projetos.repositorio AS atual
           FROM pontos AS ponto JOIN salas ON salas.id = ponto.sala_id JOIN projetos ON projetos.id = salas.projeto_id
           WHERE ponto.estado = 'impossivel' AND salas.projeto_id = $1 AND salas.repositorio IS NOT NULL`, [projetoId],
        );
        for (const ponto of parados.filter(({ repositorio, atual }) => mesmoRepositorio(repositorio!, atual))) {
          if (await this.mudar(ponto, VOLTAR_A_RASCUNHO, [], 'desfeito_no_envio AND tentado_em IS NULL')) continue;
          await this.mudar(ponto, `estado = CASE WHEN tentado_em IS NULL THEN 'na-fila' ELSE 'criando' END, atraso = NULL`);
        }
      } catch (erro) {
        this.aReviver.add(projetoId);
        throw erro;
      }
    }
  }

  /** O próximo que já pode ser tentado ou, sem nenhum, quanto falta para o primeiro. Os `criando` vêm antes, e as imagens, no fim. */
  private async escolher(esperadas: Set<string>): Promise<{ ponto: Ponto } | { esperaMs: number }> {
    const fila = await this.d.banco.consultar<Ponto>(
      `SELECT ponto.id, ponto.sala_id AS "salaId", ponto.numero, projeto_id AS "projetoId", repositorio, ponto.estado,
         ponto.enviado_em AS "enviadoEm", ponto.tentado_em AS "tentadoEm", ponto.tentativas, ponto.atraso, ponto.issue, ponto.reve,
         ponto.imagens_da_issue AS "imagensDaIssue", coalesce(revisto.estado IN ('na-fila', 'criando'), false) AS "esperaOutro"
       FROM pontos AS ponto JOIN salas ON salas.id = ponto.sala_id
         LEFT JOIN pontos AS revisto ON revisto.sala_id = ponto.sala_id AND revisto.numero = ponto.reve
       WHERE ponto.estado IN ('na-fila', 'criando') OR (ponto.estado = 'enviado' AND ponto.imagens = 'pendentes')
       ORDER BY array_position(ARRAY['criando', 'na-fila', 'enviado'], ponto.estado), ponto.enviado_em, ponto.sala_id, ponto.numero`,
    );
    const naFila = new Set(fila.map(({ id }) => id));
    for (const id of this.pontos.keys()) if (!naFila.has(id)) this.pontos.delete(id);
    const comPontos = new Set(fila.flatMap(({ estado, salaId }) => (estado === 'enviado' ? [] : [salaId])));
    for (const salaId of esperadas) if (!comPontos.has(salaId)) esperadas.delete(salaId);
    const agora = Date.now();
    let primeiro = Infinity;
    for (const ponto of fila) {
      const doProjeto = this.projetos.get(ponto.projetoId);
      if (doProjeto && doProjeto.ate > agora) {
        primeiro = Math.min(primeiro, doProjeto.ate);
        await this.anotarAtraso(ponto, doProjeto.motivo);
        continue;
      }
      if (ponto.estado === 'criando' && ponto.tentadoEm && ponto.tentadoEm.getTime() > agora) { // o relógio da máquina voltou
        ponto.tentadoEm = new Date(agora);
        await this.d.banco.consultar(`UPDATE pontos SET tentado_em = $2 WHERE id = $1 AND estado = 'criando'`, [ponto.id, ponto.tentadoEm]);
      }
      const dele = this.pontos.get(ponto.id);
      const pode = Math.max(dele?.envio === Number(ponto.enviadoEm) ? dele.ate : 0, this.podeProcurar(ponto));
      if (pode > agora) primeiro = Math.min(primeiro, pode);
      else if (ponto.estado === 'na-fila' && ponto.esperaOutro) await this.anotarAtraso(ponto, `Espera a issue do ponto ${ponto.reve}.`);
      else return { ponto };
    }
    return { esperaMs: primeiro - agora };
  }

  private podeProcurar({ id, estado, tentadoEm }: Ponto): number {
    return estado === 'criando' && tentadoEm && !this.criadas.has(id) ? tentadoEm.getTime() + ATE_APARECER_MS : 0;
  }

  private async anotarAtraso({ id, estado, atraso }: Ponto, motivo: string): Promise<void> {
    if (estado === 'enviado' || atraso === motivo) return;
    await this.d.banco.consultar('UPDATE pontos SET atraso = $3 WHERE id = $1 AND estado = $2', [id, estado, motivo]);
  }

  /** Nunca rejeita: um ponto com defeito não para os outros. */
  private async tratar(ponto: Ponto, esperadas: Set<string>): Promise<void> {
    const { retomadas } = this;
    if (ponto.estado === 'enviado') return this.tratarImagens(ponto);
    let talvezExista = ponto.estado === 'criando';
    let pedida = false;
    try {
      const conhecida = this.criadas.get(ponto.id);
      if (conhecida !== undefined) return await this.concluir(ponto, conhecida);
      const acesso = await this.acessoDo(ponto);
      // `tentado_em` fica: é o que diz que a issue pode existir.
      if (!acesso) return void await this.mudar(ponto, `estado = 'impossivel', atraso = $3`, [talvezExista ? TALVEZ_NO_ANTERIOR : OUTRO_REPOSITORIO]);
      const { repositorio, chave } = acesso;
      if (talvezExista) {
        const achada = await this.d.github.procurar(repositorio, chave, marcaDoPonto(ponto.id), ponto.enviadoEm);
        if (achada !== undefined) return await this.concluir(ponto, achada);
        talvezExista = false;
        if (await this.tirarDesfeito(ponto)) return;
      }
      const naBranch = await this.esperarBranch(ponto.salaId, esperadas);
      if (this.parado || !(await this.marcar(ponto))) return;
      const { issue, imagens } = await this.montar(ponto, acesso, naBranch);
      if (this.parado) return;
      // De novo, porque montar pode ter demorado: os 60 s contam de quando o pedido sai.
      const [vai] = await this.d.banco.consultar(
        `UPDATE pontos SET tentado_em = $2, imagens_da_issue = $3 WHERE id = $1 AND estado = 'criando' AND NOT desfeito_no_envio RETURNING id`,
        [ponto.id, new Date(), JSON.stringify(imagens)],
      );
      if (!vai) return void await this.tirarDesfeito(ponto);
      talvezExista = pedida = true;
      const numero = await this.d.github.criar(repositorio, chave, issue);
      this.criadas.set(ponto.id, numero);
      await this.concluir(ponto, numero);
      if (this.projetos.get(ponto.projetoId)?.parado) { // alguém resolveu no GitHub: o cadastro ainda diz o contrário
        this.projetos.delete(ponto.projetoId);
        void this.conferir(ponto.projetoId);
      }
    } catch (erro) {
      if (pedida && erro instanceof ErroDeIssue && erro.tipo !== 'incerto') talvezExista = false;
      await this.falhou(ponto, erro, talvezExista, pedida, this.retomadas !== retomadas);
    }
  }

  /** O que o cliente desfez durante o envio não vira issue nem volta para a fila. Só com a certeza de que ela não existe. */
  private tirarDesfeito(ponto: Ponto): Promise<boolean> {
    return this.mudar(ponto, VOLTAR_A_RASCUNHO, [], 'desfeito_no_envio');
  }

  /** A chave de agora, e tudo do projeto que não pode sair numa issue. `undefined` se o repositório já não é o da sala. */
  private async acessoDo({ projetoId, repositorio }: Ponto): Promise<Acesso | undefined> {
    let acesso: { projeto: Projeto; chave: string };
    let segredos: string[];
    try {
      acesso = await this.d.projetos.acessoAoGithub(projetoId);
      ({ segredos } = await this.d.projetos.comSegredos(projetoId)); // com as chaves dele, que a outra leitura não traz
    } catch (erro) {
      if (erro instanceof ErroDoBanco) throw erro;
      throw new ErroDeIssue(erro instanceof ErroDeProjeto ? erro.message : CHAVE_ILEGIVEL, 'depende-de-alguem');
    }
    const atual = acesso.projeto.repositorio;
    return repositorio !== null && mesmoRepositorio(repositorio, atual) ? { chave: acesso.chave, segredos, repositorio: atual } : undefined;
  }

  /** Só na primeira vez da sala: os outros pontos dela não esperam de novo pelo mesmo. */
  private async esperarBranch(salaId: string, esperadas: Set<string>): Promise<NaBranch> {
    const prazoMs = esperadas.has(salaId) ? 0 : PRAZO_DA_BRANCH_MS;
    esperadas.add(salaId);
    try {
      return await ateDesistir(this.desistencia.signal, () => this.d.esperarBranch(salaId, prazoMs));
    } catch (erro) {
      if (!this.parado) throw erro;
      return { pendente: true };
    }
  }

  /** Numa só instrução: ou o ponto sai da fila pela mão de alguém, ou a criação começa. */
  private async marcar(ponto: Ponto): Promise<boolean> {
    if (ponto.estado === 'criando') return true;
    const [marcado] = await this.d.banco.consultar<{ enviadoEm: Date }>(
      `UPDATE pontos SET estado = 'criando', tentado_em = $2 WHERE id = $1 AND estado = 'na-fila' RETURNING enviado_em AS "enviadoEm"`, [ponto.id, new Date()],
    );
    if (!marcado) return false;
    ponto.estado = 'criando';
    ponto.enviadoEm = marcado.enviadoEm; // pode ter sido cancelado e enviado de novo
    return true;
  }

  /** Lido só depois de marcado, quando ninguém mais muda o ponto. */
  private async montar({ id, salaId, numero }: Ponto, { repositorio, segredos }: Acesso, naBranch: NaBranch) {
    const [conteudo] = await this.d.banco.consultar<Conteudo>(
      `SELECT ponto.titulo, ponto.descricao, ponto.frase, ponto.frase_de AS "fraseDe", ponto.tela, ponto.simulado, ponto.mudancas,
         ponto.enviado_em AS "enviadoEm", usuarios.nome AS "quemAbriu", permissao_do_github AS permissao, revisto.issue AS "reveIssue"
       FROM pontos AS ponto JOIN salas ON salas.id = ponto.sala_id JOIN usuarios ON usuarios.id = salas.usuario_id
         JOIN projetos ON projetos.id = salas.projeto_id
         LEFT JOIN pontos AS revisto ON revisto.sala_id = ponto.sala_id AND revisto.numero = ponto.reve
       WHERE ponto.id = $1`, [id],
    );
    const mudancas = await this.d.banco.consultar<Mudanca>(
      'SELECT numero, commit, telas, desfeita FROM mudancas WHERE sala_id = $1 ORDER BY numero', [salaId],
    );
    const { fraseDe, tela, simulado, reveIssue, enviadoEm: data, permissao, mudancas: ligadas, ...resto } = conteudo!;
    const problema = problemaDosTextos([resto.titulo, resto.descricao, resto.frase, fraseDe, tela, simulado], segredos);
    if (problema) throw new ErroDeIssue(`${problema} ${TIRE_O_SEGREDO}`, 'depende-de-alguem', undefined, true);
    const { antes, depois } = imagensDe(tela, mudancas.filter((mudanca) => ligadas.includes(mudanca.numero) && !mudanca.desfeita));
    const imagens: ImagemDaIssue[] = [...(antes ? [{ nome: 'Antes' as const, ...antes }] : []), ...(depois ? [{ nome: 'Depois' as const, ...depois }] : [])];
    const issue = montarIssue({
      ...resto, id, salaId, numero, repositorio, data, imagens: imagens.map(({ nome }) => nome),
      codigo: codigoDe(ligadas, mudancas, naBranch, salaId, permissao),
      ...(fraseDe !== null && { fraseDe }), ...(tela !== null && { tela }), ...(simulado !== null && { simulado }), ...(reveIssue !== null && { reveIssue }),
    });
    return { issue, imagens };
  }

  private async concluir(ponto: Ponto, issue: number): Promise<void> {
    await this.mudar(
      ponto, `estado = 'enviado', issue = $3, atraso = NULL, tentativas = 0,
        imagens = CASE WHEN jsonb_array_length(coalesce(imagens_da_issue, '[]'::jsonb)) = 0 THEN 'sem' ELSE 'pendentes' END`, [issue],
    );
    this.criadas.delete(ponto.id);
  }

  /**
   * Muda a situação do ponto, se ela ainda for a que se conhece. Trava a sala antes dele, como quem muda a lista. `visivel`: o
   * cliente vê a diferença.
   */
  private async mudar({ id, salaId, estado }: Ponto, colunas: string, valores: unknown[] = [], condicao = 'true', visivel = true): Promise<boolean> {
    const mudou = await this.d.banco.transacao(async (banco) => {
      await banco.consultar('SELECT 1 FROM salas WHERE id = $1 FOR NO KEY UPDATE', [salaId]);
      const mudados = await banco.consultar(
        `UPDATE pontos SET ${colunas} WHERE id = $1 AND estado = $2 AND ${condicao} RETURNING id`, [id, estado, ...valores],
      );
      if (mudados.length === 0) return false;
      if (visivel) await banco.consultar('UPDATE salas SET revisao_dos_pontos = revisao_dos_pontos + 1 WHERE id = $1', [salaId]);
      return true;
    });
    if (mudou && visivel) this.d.avisar(salaId);
    return mudou;
  }

  /**
   * `talvezExista`: a issue. `pedida`: agora, ao GitHub. `retomado`: alguém salvou um projeto nesse meio-tempo, e a recusa pode ser
   * da chave anterior. Nunca rejeita.
   */
  private async falhou(ponto: Ponto, erro: unknown, talvezExista: boolean, pedida: boolean, retomado: boolean): Promise<void> {
    const { id, salaId, numero, projetoId, estado, tentativas } = ponto;
    const conhecido = erro instanceof ErroDeIssue ? erro : undefined;
    const atraso = conhecido?.message ?? PROBLEMA;
    console.error('O ponto %d da sala %s ainda não virou issue: %s', numero, salaId, resumirFalha(erro));
    if (conhecido?.tipo === 'depende-de-alguem' && !conhecido.doConteudo) {
      if (!retomado) this.projetos.set(projetoId, { ate: Date.now() + PARADO_MS, motivo: atraso, parado: true });
      void this.conferir(projetoId); // o que o cadastro diz pode ter deixado de valer
    } else if (conhecido?.tipo === 'depende-de-alguem') this.segurar(ponto, Infinity);
    else this.esperarDepoisDe(ponto, tentativas, conhecido);
    try {
      if (estado === 'criando' && !talvezExista) {
        // A issue não existe: o que o cliente desfez nesse meio-tempo não volta para a fila.
        if (await this.tirarDesfeito(ponto)) return;
        await this.mudar(
          ponto, `estado = 'na-fila', tentativas = tentativas + 1, tentado_em = NULL, atraso = $3`, [atraso], 'NOT desfeito_no_envio', false,
        );
      } else {
        await this.d.banco.consultar(
          'UPDATE pontos SET tentativas = tentativas + 1, atraso = $3, tentado_em = coalesce($4, tentado_em) WHERE id = $1 AND estado = $2',
          [id, estado, atraso, pedida ? new Date() : null],
        );
      }
    } catch (falha) {
      console.error('O atraso do ponto %d da sala %s não pôde ser gravado: %s', numero, salaId, resumirFalha(falha));
    }
  }

  private segurar({ id, projetoId, enviadoEm }: Ponto, ate: number): void {
    this.pontos.set(id, { ate, projetoId, envio: Number(enviadoEm) });
  }

  /** O que o GitHub pediu para esperar vale para o projeto todo, porque é da chave. */
  private esperarDepoisDe(ponto: Ponto, falhas: number, erro?: ErroDeIssue): void {
    const pedido = Math.min(erro?.esperarMs ?? 0, MAIOR_ESPERA_MS);
    this.segurar(ponto, Date.now() + Math.max(ESPERAS_MS[Math.min(falhas, ESPERAS_MS.length - 1)]!, pedido));
    if (erro && pedido > 0) this.projetos.set(ponto.projetoId, { ate: Date.now() + pedido, motivo: erro.message, parado: false });
  }

  /** Cada tentativa é contada antes de começar, para uma queda no meio dela também contar. Nunca rejeita. */
  private async tratarImagens(ponto: Ponto): Promise<void> {
    const { id, salaId, numero, issue } = ponto;
    const gravar = (imagens: 'pendentes' | 'anexadas' | 'sem', motivo: string | null) => this.d.banco.consultar(
      `UPDATE pontos SET imagens = $2, motivo_das_imagens = $3 WHERE id = $1 AND estado = 'enviado'`, [id, imagens, motivo],
    );
    let { tentativas } = ponto;
    try {
      if (tentativas >= TENTATIVAS_DAS_IMAGENS) return void await gravar('sem', IMAGENS_INTERROMPIDAS);
      await this.d.banco.consultar(`UPDATE pontos SET tentativas = tentativas + 1 WHERE id = $1 AND estado = 'enviado'`, [id]);
      tentativas++;
      const imagens = await this.arquivosDe(ponto);
      if (imagens.length === 0) return void await gravar('sem', IMAGENS_PERDIDAS);
      const acesso = await this.acessoDo(ponto);
      if (!acesso) return void await gravar('sem', IMAGENS_DE_OUTRO);
      if (this.parado) return;
      await this.d.github.anexar(acesso.repositorio, acesso.chave, issue!, imagens);
      await gravar('anexadas', null);
    } catch (erro) {
      const conhecido = erro instanceof ErroDeIssue ? erro : undefined;
      const motivo = conhecido?.message ?? PROBLEMA_NAS_IMAGENS;
      console.error('As imagens do ponto %d da sala %s não foram anexadas à issue: %s', numero, salaId, resumirFalha(erro));
      this.esperarDepoisDe(ponto, Math.max(0, tentativas - 1), conhecido);
      const acabou = tentativas >= TENTATIVAS_DAS_IMAGENS;
      await gravar(acabou ? 'sem' : 'pendentes', acabou ? motivo.replace(` ${TENTA_DE_NOVO}`, '') : motivo).catch((falha: unknown) => {
        console.error('O motivo das imagens do ponto %d da sala %s não pôde ser gravado: %s', numero, salaId, resumirFalha(falha));
      });
    }
  }

  private async arquivosDe({ salaId, imagensDaIssue }: Ponto): Promise<{ arquivo: string; nome: NomeDaImagem }[]> {
    const achadas: { arquivo: string; nome: NomeDaImagem }[] = [];
    for (const { nome, mudanca, tela } of imagensDaIssue ?? []) {
      const arquivo = await arquivoDaImagem(this.d.pastaDeDados, salaId, { mudanca, tela, momento: nome === 'Antes' ? 'antes' : 'depois' });
      if (arquivo) achadas.push({ arquivo, nome });
    }
    return achadas;
  }

  /** `parar` a interrompe. */
  private async pausar(): Promise<void> {
    if (this.parado) return;
    let relogio: NodeJS.Timeout | undefined;
    await ateDesistir(this.desistencia.signal, () => new Promise<void>((resolver) => {
      relogio = setTimeout(resolver, ENTRE_ISSUES_MS);
    })).catch(() => {});
    clearTimeout(relogio);
  }
}

/** O histórico da sala é uma linha só: até a mudança que está na ponta da branch, todas as que valem já foram enviadas. */
function codigoDe(ligadas: number[], mudancas: Mudanca[], { commit, pendente }: NaBranch, salaId: string, permissao: Permissao | null): PontoParaIssue['codigo'] {
  if (ligadas.length === 0) return 'sem-mudanca';
  const conhecidas = mudancas.filter(({ numero }) => ligadas.includes(numero));
  // A que não se conhece pode valer: sem saber, não se diz que tudo foi desfeito.
  if (conhecidas.length === ligadas.length && conhecidas.every(({ desfeita }) => desfeita)) return 'desfeito';
  if (!commit) return permissao === 'so-le' ? 'so-le' : { commits: [] };
  const ponta = mudancas.find((mudanca) => mudanca.commit === commit)?.numero ?? (pendente ? 0 : Infinity);
  return { commits: conhecidas.filter(({ numero, desfeita }) => !desfeita && numero <= ponta).map((mudanca) => mudanca.commit), branch: `sala/${salaId}` };
}
