import { Acompanhamento, type PrazosDoAcompanhamento, type Relogio } from './acompanhamento.ts';
import { CODIGO_DO_PRAZO, comandoDoRegistro } from './aplicacao.ts';
import { noPrazo } from './prazo.ts';
import { criarFiltro, protegidos } from './segredos.ts';

export interface AmbienteDaPublicacao {
  projeto: string; // /srv/projeto, de onde a aplicação roda
  rascunho: string; // /srv/rascunho, worktree do mesmo repositório em que o agente trabalha
  receita: {
    compilar?: string;
    desfazerBanco?: string;
    // Sem estes dois, toda publicação reinicia a aplicação.
    reiniciarQuando?: string;
    sinais?: { percebida: string; aplicada: string; caiu: string }; // expressões sobre as linhas do registro
    prontidao?: { limiteSegundos?: number }; // quanto a aplicação pode levar para subir
    apoio?: { nome: string }[]; // os outros processos, que reiniciam com a aplicação
  };
  segredos?: Record<string, string>; // os de teste, por nome: chegam só aos comandos da receita
  executar(
    comando: string,
    opcoes: { pasta: string; ambiente?: Record<string, string>; limiteMs: number; desistir?: AbortSignal }, // desistir o encerra
  ): Promise<{ codigo: number; saida: string }>;
  responde(): Promise<boolean>; // a aplicação deu o status de prontidão
}

export type ResultadoDaPublicacao =
  | { situacao: 'publicada'; commit: string }
  | { situacao: 'sem-mudanca' }
  | { situacao: 'nao-compila'; erros: string }
  // `voltou`: o código anterior foi restaurado e a aplicação voltou a responder.
  | { situacao: 'nao-subiu'; registro: string; voltou: boolean }
  // Quem pediu a mudança desistiu dela. `nao-voltou`: ela pode ter ficado, e o registro diz como.
  | { situacao: 'interrompida'; volta: 'nada-mudou' | 'voltou' }
  | { situacao: 'interrompida'; volta: 'nao-voltou'; registro: string };

export interface EtapasDaPublicacao {
  aoVoltar?: () => void; // a mudança não serviu, e a volta à versão anterior vai começar
  // Já compilou, e a aplicação ainda está na versão anterior. Nem uma falha nem a demora dele impedem a publicação; `desistir`
  // avisa que ela não espera mais.
  antesDeTrocar?: (desistir: AbortSignal) => Promise<void>;
}

const INICIO_DA_SALA = 'refs/sala/inicio';
// O git diz onde fica: o de uma worktree não está no .git dela.
const DESTRAVAR = 'trava=$(git rev-parse --git-path index.lock) && rm -f -- "$trava"';
const COMO_SALA = '-c user.name=sala -c user.email=sala@sala.invalid';

const LIMITE_DO_GIT_MS = 60_000;
const LIMITE_DA_COMPILACAO_MS = 180_000;
const LIMITE_DO_ANTES_MS = 45_000;
const LIMITE_DO_BANCO_MS = 180_000; // também compila
const LIMITE_DO_REGISTRO_MS = 15_000;
const LINHAS_DE_ERRO = 20;
const LIMITE_DO_CAMINHO = 2000; // do que a expressão da receita lê
const TAMANHO_DO_RESUMO = 200;

/** `falhou`: tudo está como antes, e a aplicação responde. `fora-do-ar`: ela não responde. */
export type ResultadoDeDesfazer = 'desfeita' | 'nada-a-desfazer' | 'falhou' | 'fora-do-ar';

type Volta = { voltou: true; desde: number } | { voltou: false; motivo: string; mexeuNoBanco: boolean };

/** Leva o rascunho do agente à aplicação e sabe voltar atrás. Cada publicação é um commit na branch do projeto. */
export class Publicador {
  private readonly ambiente: AmbienteDaPublicacao;
  private readonly aplicacao: Acompanhamento;
  private readonly reiniciarQuando?: RegExp;
  private readonly limpar: (texto: string) => string;
  private fila: Promise<unknown> = Promise.resolve();
  private readonly publicacoes = new Set<AbortController>(); // a em andamento e as que esperam a vez

  constructor(ambiente: AmbienteDaPublicacao, prazos?: Partial<PrazosDoAcompanhamento>, relogio?: Relogio) {
    this.ambiente = ambiente;
    this.aplicacao = new Acompanhamento(ambiente, prazos, relogio);
    const { sinais, reiniciarQuando } = ambiente.receita;
    if (sinais && reiniciarQuando) this.reiniciarQuando = new RegExp(reiniciarQuando);
    this.limpar = criarFiltro(protegidos(ambiente.segredos ?? {}));
  }

  /**
   * Lança, com a aplicação como estava, se a mudança não puder ser levada ao projeto: falha do git, mudança local no
   * projeto ou repositório dentro do rascunho.
   */
  publicar(resumo: string, etapas: EtapasDaPublicacao = {}): Promise<ResultadoDaPublicacao> {
    const parada = new AbortController();
    this.publicacoes.add(parada);
    return this.emFila(() => this.levar(resumo, parada.signal, etapas)).finally(() => this.publicacoes.delete(parada));
  }

  /**
   * Desiste das publicações pedidas até aqui. A que está compilando para na hora, sem mudar nada. A que já está na aplicação deixa de ser esperada, e a versão anterior volta na
   * hora. A volta e o desfazer não são cortados: pela metade, o código, o banco e a aplicação ficariam em versões diferentes.
   */
  interromper(): void {
    for (const parada of this.publicacoes) parada.abort();
  }

  private async levar(resumo: string, desistir: AbortSignal, { aoVoltar, antesDeTrocar }: EtapasDaPublicacao): Promise<ResultadoDaPublicacao> {
    if (desistir.aborted) return { situacao: 'interrompida', volta: 'nada-mudou' };
    const { projeto, rascunho, receita } = this.ambiente;
    await this.exigirProjetoLimpo();
    const anterior = await this.publicado();
    const arvore = await this.arvoreDoRascunho();
    if (arvore === (await this.arvoreDe(anterior))) return { situacao: 'sem-mudanca' };

    if (receita.compilar) {
      const compilacao = await this.executarDaReceita(receita.compilar, LIMITE_DA_COMPILACAO_MS, {}, desistir);
      if (desistir.aborted) return { situacao: 'interrompida', volta: 'nada-mudou' };
      if (compilacao.codigo !== 0) return { situacao: 'nao-compila', erros: resumirErros(compilacao) };
    }
    if (antesDeTrocar) {
      await noPrazo(antesDeTrocar, LIMITE_DO_ANTES_MS, desistir)
        .catch((erro: unknown) => console.error('Falha antes de trocar a versão:', this.limpar(mensagemDe(erro))));
      if (desistir.aborted) return { situacao: 'interrompida', volta: 'nada-mudou' };
    }

    // Criado a partir da árvore compilada, o commit junta num só os que o agente tenha feito por conta própria.
    const commit = await this.git(rascunho, `${COMO_SALA} commit-tree ${arvore} -p ${anterior} -m "$RESUMO"`, {
      RESUMO: emUmaLinha(resumo),
    });
    const reiniciar = await this.pedeReinicio(anterior, commit);
    // Só a branch e o índice: o que mudou durante a compilação continua no rascunho, como não publicado.
    // Se a versão não subir, porém, a volta automática descarta também isso.
    await this.git(rascunho, `reset -q ${commit}`);
    const desde = this.aplicacao.agora();
    await this.git(projeto, `merge -q --ff-only ${commit}`);

    if (await this.conferir(reiniciar, desde, anterior, desistir)) return { situacao: 'publicada', commit };
    aoVoltar?.();
    const interrompida = desistir.aborted;
    const { voltou, registro } = await this.voltarDaFalha(commit, anterior, reiniciar, interrompida);
    if (!interrompida) return { situacao: 'nao-subiu', registro, voltou };
    return voltou ? { situacao: 'interrompida', volta: 'voltou' } : { situacao: 'interrompida', volta: 'nao-voltou', registro };
  }

  /** Desfaz a última publicação. O que não foi publicado só se perde com `desfeita`. */
  desfazer(): Promise<ResultadoDeDesfazer> {
    return this.emFila(async () => {
      const { projeto } = this.ambiente;
      await this.exigirProjetoLimpo();
      if (!(await this.git(projeto, `rev-list ${INICIO_DA_SALA}..HEAD`))) return 'nada-a-desfazer';

      const commit = await this.publicado();
      const naoPublicado = await this.arvoreDoRascunho();
      let resultado: ResultadoDeDesfazer | undefined;
      try {
        resultado = await this.desfazerPublicacao(commit);
      } finally {
        if (resultado !== 'desfeita') await this.restaurarRascunho(commit, naoPublicado);
      }
      return resultado;
    });
  }

  /** O que `desfazer` tiraria da aplicação, se for desta sala. */
  commitPublicado(): Promise<string> {
    return this.emFila(() => this.publicado());
  }

  descartarRascunho(): Promise<void> {
    return this.emFila(() => this.descartar());
  }

  /** Espera a vez: no meio de uma publicação, a resposta não valeria. */
  haMudancaNaoPublicada(): Promise<boolean> {
    return this.emFila(async () => {
      if ((await this.repositoriosNoRascunho()).length > 0) return true;
      return (await this.arvoreDoRascunho()) !== (await this.arvoreDe(await this.publicado()));
    });
  }

  /** Para quando o serviço abre: o anterior pode ter sido encerrado no meio de um git. */
  destravar(): Promise<void> {
    return this.emFila(() => this.removerTravas());
  }

  private emFila<T>(tarefa: () => Promise<T>): Promise<T> {
    const resultado = this.fila.then(tarefa);
    this.fila = resultado.catch(() => {});
    return resultado;
  }

  /** No rascunho, com os segredos de teste, que não voltam na saída. */
  private async executarDaReceita(
    comando: string, limiteMs: number, ambiente: Record<string, string> = {}, desistir?: AbortSignal,
  ): Promise<{ codigo: number; saida: string }> {
    const { rascunho, segredos } = this.ambiente;
    const { codigo, saida } = await this.ambiente.executar(comando, {
      pasta: rascunho, ambiente: { ...segredos, ...ambiente }, limiteMs, ...(desistir && { desistir }),
    });
    return { codigo, saida: this.limpar(saida) };
  }

  private async git(pasta: string, argumentos: string, ambiente?: Record<string, string>): Promise<string> {
    const { codigo, saida } = await this.ambiente.executar(`git ${argumentos}`, {
      pasta,
      ambiente,
      limiteMs: LIMITE_DO_GIT_MS,
    });
    if (codigo === CODIGO_DO_PRAZO) await this.removerTravas();
    if (codigo !== 0) throw new Error(`Falha em "git ${argumentos}", em ${pasta}: ${saida.trim()}`);
    return saida.trim();
  }

  /** Um git encerrado à força deixa o index.lock, e todos os seguintes se recusam a trabalhar. */
  private async removerTravas(): Promise<void> {
    for (const pasta of [this.ambiente.projeto, this.ambiente.rascunho]) {
      const { codigo, saida } = await this.ambiente.executar(DESTRAVAR, { pasta, limiteMs: LIMITE_DO_GIT_MS });
      if (codigo !== 0) console.error(`O index.lock de ${pasta} não pôde ser removido:`, saida.trim());
    }
  }

  private publicado(): Promise<string> {
    return this.git(this.ambiente.projeto, 'rev-parse HEAD');
  }

  private async exigirProjetoLimpo(): Promise<void> {
    const { projeto } = this.ambiente;
    // Arquivo que o git não conhece não impede: pode ser da aplicação, e o merge se recusa a sobrescrevê-lo.
    const mudancas = await this.git(projeto, 'status --porcelain --untracked-files=no');
    if (mudancas) throw new Error(`Há mudança local em ${projeto}, que só a publicação deveria alterar:\n${mudancas}`);
  }

  private arvoreDe(commit: string): Promise<string> {
    return this.git(this.ambiente.projeto, `rev-parse ${commit}^{tree}`);
  }

  /** Repositórios git que o agente tenha criado dentro do rascunho: o git não leria os arquivos deles. */
  private async repositoriosNoRascunho(): Promise<string[]> {
    const { rascunho } = this.ambiente;
    // O índice parte do publicado: um repositório que o agente já tenha incluído volta a aparecer como novo.
    await this.git(rascunho, `read-tree --reset ${await this.publicado()}`);
    const novos = await this.git(rascunho, 'ls-files --others --exclude-standard -z');
    // O git lista cada arquivo novo; pasta, só a que é outro repositório.
    return novos.split('\0').filter((caminho) => caminho.endsWith('/'));
  }

  /** O conteúdo do rascunho, com o que é novo e sem o que o git ignora, com ou sem commit. */
  private async arvoreDoRascunho(): Promise<string> {
    const { rascunho } = this.ambiente;
    const repositorios = await this.repositoriosNoRascunho();
    if (repositorios.length > 0) {
      throw new Error(
        `Há um repositório git dentro do rascunho: ${repositorios.join(', ')}. ` +
          'Remova a pasta, ou só o .git dela, para os arquivos poderem ser publicados.',
      );
    }
    // Separados: os avisos do `add` se misturariam à resposta.
    await this.git(rascunho, 'add -A');
    return this.git(rascunho, 'write-tree');
  }

  private async pedeReinicio(de: string, ate: string): Promise<boolean> {
    const { reiniciarQuando } = this;
    if (!reiniciarQuando) return true;
    // `-z` não escapa acentos; sem `--no-renames`, a origem de um arquivo movido não apareceria.
    const caminhos = await this.git(this.ambiente.projeto, `diff --name-only --no-renames -z ${de} ${ate}`);
    return caminhos.split('\0').some((caminho) => caminho.length > LIMITE_DO_CAMINHO || (caminho && reiniciarQuando.test(caminho)));
  }

  private async descartar(): Promise<void> {
    const { rascunho } = this.ambiente;
    await this.git(rascunho, `reset -q --hard ${await this.publicado()}`);
    // Sem `-x`, para manter o que o git ignora, como `bin` e `obj`; o segundo `f` remove até outro repositório.
    await this.git(rascunho, 'clean -qffd');
  }

  private async restaurarRascunho(commit: string, arvore: string): Promise<void> {
    const { rascunho } = this.ambiente;
    await this.git(rascunho, `reset -q --hard ${commit}`);
    await this.git(rascunho, `read-tree --reset -u ${arvore}`);
    await this.git(rascunho, 'reset -q');
  }

  private async desfazerPublicacao(commit: string): Promise<'desfeita' | 'falhou' | 'fora-do-ar'> {
    const { projeto } = this.ambiente;
    const anterior = await this.git(projeto, `rev-parse ${commit}^`);
    const reiniciar = await this.pedeReinicio(anterior, commit);
    const volta = await this.voltar(anterior, reiniciar);
    if (volta.voltou) {
      if (await this.conferir(reiniciar, volta.desde, commit)) return 'desfeita';
      console.error('A versão anterior não subiu; voltando à publicada.');
      try {
        await this.git(projeto, `merge -q --ff-only ${commit}`);
      } catch (erro) {
        console.error('A versão publicada não pôde ser refeita:', erro);
        return 'fora-do-ar';
      }
    } else {
      console.error('A publicação não pôde ser desfeita:', volta.motivo);
      // Nada mudou para a aplicação: basta ela responder.
      if (!volta.mexeuNoBanco && (await this.aplicacao.responde())) return 'falhou';
    }
    // Ao subir, a aplicação reaplica as migrations revertidas.
    return (await this.aplicacao.reiniciar(anterior)) ? 'falhou' : 'fora-do-ar';
  }

  /**
   * Volta o banco e depois o código, com o do projeto por último: se algo falhar, a aplicação continua com o código
   * publicado, e cabe a quem chama reiniciá-la, se o banco foi tocado, e realinhar o rascunho. `subindo`: a publicada ainda
   * está subindo, e poderia mudar o banco depois de ele ser desfeito; ela sai do ar antes.
   */
  private async voltar(anterior: string, comBanco: boolean, subindo = false): Promise<Volta> {
    const { projeto, rascunho, receita } = this.ambiente;
    let mexeuNoBanco = false;
    let adiantado: string | undefined; // o commit de que o código do projeto saiu antes do banco
    try {
      await this.exigirProjetoLimpo();
      // Desfazer o banco compila o rascunho, que precisa ser igual ao publicado.
      await this.descartar();
      if (comBanco && receita.desfazerBanco) {
        mexeuNoBanco = true;
        if (subindo) {
          adiantado = await this.publicado();
          await this.git(projeto, `reset -q --keep ${anterior}`);
          if ((await this.aplicacao.trocarProcesso(adiantado)) === undefined) throw new Error('A aplicação não pôde ser reiniciada.');
        }
        const { codigo, saida } = await this.executarDaReceita(receita.desfazerBanco, LIMITE_DO_BANCO_MS, { COMMIT_ANTERIOR: anterior });
        if (codigo !== 0) throw new Error(`O banco não pôde ser desfeito.\n${ultimasLinhas(saida)}`);
      }
      await this.git(rascunho, `reset -q --hard ${anterior}`);
      // Ao contrário de `--hard`, `--keep` se recusa a perder mudança local.
      const desde = this.aplicacao.agora();
      await this.git(projeto, `reset -q --keep ${anterior}`);
      return { voltou: true, desde };
    } catch (erro) {
      let motivo = mensagemDe(erro);
      if (adiantado) await this.git(projeto, `merge -q --ff-only ${adiantado}`).catch((falha: unknown) => (motivo += `\n${mensagemDe(falha)}`));
      return { voltou: false, motivo, mexeuNoBanco };
    }
  }

  /**
   * O registro é o da versão que não subiu, com o que o agente precisa saber da volta. Sempre reinicia, porque pode
   * haver uma compilação dela em andamento.
   */
  private async voltarDaFalha(
    commit: string,
    anterior: string,
    comBanco: boolean,
    subindo: boolean,
  ): Promise<{ registro: string; voltou: boolean }> {
    const { projeto, rascunho, receita } = this.ambiente;
    const lerRegistro = `${comandoDoRegistro(receita.apoio)} -n 40 --no-pager -o cat`;
    const { saida } = await this.ambiente.executar(lerRegistro, { pasta: projeto, limiteMs: LIMITE_DO_REGISTRO_MS });
    const registro = this.limpar(saida).trim();
    const volta = await this.voltar(anterior, comBanco, subindo);
    if (volta.voltou) {
      if (await this.aplicacao.reiniciar(commit)) return { registro, voltou: true };
      const aviso = 'O código voltou à versão anterior, mas a aplicação está fora do ar.';
      return { registro: `${registro}\n\n${aviso}`.trim(), voltou: false };
    }

    let { motivo } = volta;
    try {
      await this.git(rascunho, `reset -q --hard ${commit}`);
    } catch (erro) {
      motivo += `\n${mensagemDe(erro)}`;
    }
    // Ao subir, a aplicação reaplica as migrations revertidas.
    const situacao = (await this.aplicacao.reiniciar(anterior)) ? 'está respondendo' : 'está fora do ar';
    const aviso = `O código NÃO voltou à versão anterior: a mudança continua publicada. A aplicação ${situacao}.`;
    return { registro: `${registro}\n\n${aviso}\nMotivo: ${motivo}`.trim(), voltou: false };
  }

  private conferir(reiniciar: boolean, desde: number, outraVersao: string, desistir?: AbortSignal): Promise<boolean> {
    return reiniciar ? this.aplicacao.reiniciar(outraVersao, desistir) : this.aplicacao.mudancaChegou(desde, outraVersao, desistir);
  }
}

const mensagemDe = (erro: unknown) => (erro instanceof Error ? erro.message : String(erro));

function emUmaLinha(resumo: string): string {
  const linha = resumo.replace(/[\s\p{Cc}]+/gu, ' ').trim();
  return [...linha].slice(0, TAMANHO_DO_RESUMO).join('') || 'Alteração sem resumo';
}

function resumirErros({ codigo, saida }: { codigo: number; saida: string }): string {
  const linhas = saida.split('\n').map((linha) => linha.trim());
  // Com a inicial minúscula, para deixar de fora o total ("25 Error(s)").
  const erros = [...new Set(linhas.filter((linha) => /\berror\b/.test(linha)))].slice(0, LINHAS_DE_ERRO);
  return erros.join('\n') || ultimasLinhas(saida) || `A compilação falhou sem mensagem (código ${codigo}).`;
}

function ultimasLinhas(texto: string): string {
  return texto.trim().split('\n').slice(-LINHAS_DE_ERRO).join('\n');
}
