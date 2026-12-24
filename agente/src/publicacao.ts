import { setTimeout as esperar } from 'node:timers/promises';

export interface AmbienteDaPublicacao {
  projeto: string; // /srv/projeto, de onde a aplicação roda
  rascunho: string; // /srv/rascunho, worktree do mesmo repositório em que o agente trabalha
  receita: { compilar: string; reiniciarQuando: string; desfazerBanco: string };
  executar(
    comando: string,
    opcoes: { pasta: string; ambiente?: Record<string, string>; limiteMs: number },
  ): Promise<{ codigo: number; saida: string }>;
  responde(): Promise<boolean>; // a aplicação deu o status de prontidão
}

export type ResultadoDaPublicacao =
  | { situacao: 'publicada' }
  | { situacao: 'sem-mudanca' }
  | { situacao: 'nao-compila'; erros: string }
  // `voltou`: o código anterior foi restaurado e a aplicação voltou a responder.
  | { situacao: 'nao-subiu'; registro: string; voltou: boolean };

export interface PrazosDaPublicacao {
  semReinicioMs: number; // quanto o `dotnet watch` tem para aplicar a mudança sozinho
  comReinicioMs: number; // quanto a aplicação tem para responder depois de reiniciada
  acomodacaoMs: number; // sem reinício, por quanto tempo ela precisa responder sem falhar
  intervaloMs: number; // entre uma consulta e outra
  consultaMs: number; // limite de cada consulta
}

const PRAZOS: PrazosDaPublicacao = {
  semReinicioMs: 15_000,
  comReinicioMs: 120_000,
  acomodacaoMs: 3000,
  intervaloMs: 1000,
  consultaMs: 10_000,
};

const REINICIAR = 'sudo systemctl restart api-app';
const LER_REGISTRO = 'journalctl -u api-app -n 40 --no-pager -o cat';
const INICIO_DA_SALA = 'refs/sala/inicio';
const COMO_SALA = '-c user.name=sala -c user.email=sala@sala.invalid';

const LIMITE_DO_GIT_MS = 60_000;
const LIMITE_DA_COMPILACAO_MS = 180_000;
const LIMITE_DO_BANCO_MS = 180_000; // também compila
const LIMITE_DO_REINICIO_MS = 120_000;
const LIMITE_DO_REGISTRO_MS = 15_000;
const LINHAS_DE_ERRO = 20;
const TAMANHO_DO_RESUMO = 200;

/** `falhou`: tudo está como antes, e a aplicação responde. `fora-do-ar`: ela não responde. */
export type ResultadoDeDesfazer = 'desfeita' | 'nada-a-desfazer' | 'falhou' | 'fora-do-ar';

type Volta = { voltou: true } | { voltou: false; motivo: string; mexeuNoBanco: boolean };

/** Leva o rascunho do agente à aplicação e sabe voltar atrás. Cada publicação é um commit na branch do projeto. */
export class Publicador {
  private readonly ambiente: AmbienteDaPublicacao;
  private readonly prazos: PrazosDaPublicacao;
  private readonly reiniciarQuando: RegExp;
  private fila: Promise<unknown> = Promise.resolve();

  constructor(ambiente: AmbienteDaPublicacao, prazos: Partial<PrazosDaPublicacao> = {}) {
    this.ambiente = ambiente;
    this.prazos = { ...PRAZOS, ...prazos };
    this.reiniciarQuando = new RegExp(ambiente.receita.reiniciarQuando);
  }

  /**
   * Lança, com a aplicação como estava, se a mudança não puder ser levada ao projeto: falha do git, mudança local no
   * projeto ou repositório dentro do rascunho.
   */
  publicar(resumo: string): Promise<ResultadoDaPublicacao> {
    return this.emFila(async () => {
      const { projeto, rascunho, receita } = this.ambiente;
      await this.exigirProjetoLimpo();
      const anterior = await this.publicado();
      const arvore = await this.arvoreDoRascunho();
      if (arvore === (await this.arvoreDe(anterior))) return { situacao: 'sem-mudanca' };

      const compilacao = await this.ambiente.executar(receita.compilar, {
        pasta: rascunho,
        limiteMs: LIMITE_DA_COMPILACAO_MS,
      });
      if (compilacao.codigo !== 0) return { situacao: 'nao-compila', erros: resumirErros(compilacao) };

      // Criado a partir da árvore compilada, o commit junta num só os que o agente tenha feito por conta própria.
      const commit = await this.git(rascunho, `${COMO_SALA} commit-tree ${arvore} -p ${anterior} -m "$RESUMO"`, {
        RESUMO: emUmaLinha(resumo),
      });
      const reiniciar = await this.pedeReinicio(anterior, commit);
      // Só a branch e o índice: o que mudou durante a compilação continua no rascunho, como não publicado.
      await this.git(rascunho, `reset -q ${commit}`);
      await this.git(projeto, `merge -q --ff-only ${commit}`);

      if (await this.conferir(reiniciar)) return { situacao: 'publicada' };
      return { situacao: 'nao-subiu', ...(await this.voltarDaFalha(commit, anterior, reiniciar)) };
    });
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

  private emFila<T>(tarefa: () => Promise<T>): Promise<T> {
    const resultado = this.fila.then(tarefa);
    this.fila = resultado.catch(() => {});
    return resultado;
  }

  private async git(pasta: string, argumentos: string, ambiente?: Record<string, string>): Promise<string> {
    const { codigo, saida } = await this.ambiente.executar(`git ${argumentos}`, {
      pasta,
      ambiente,
      limiteMs: LIMITE_DO_GIT_MS,
    });
    if (codigo !== 0) throw new Error(`Falha em "git ${argumentos}", em ${pasta}: ${saida.trim()}`);
    return saida.trim();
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
    // `-z` não escapa acentos; sem `--no-renames`, a origem de um arquivo movido não apareceria.
    const caminhos = await this.git(this.ambiente.projeto, `diff --name-only --no-renames -z ${de} ${ate}`);
    return caminhos.split('\0').some((caminho) => caminho && this.reiniciarQuando.test(caminho));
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
      if (await this.conferir(reiniciar)) return 'desfeita';
      console.error('A versão anterior não subiu; voltando à publicada.');
      try {
        await this.git(projeto, `merge -q --ff-only ${commit}`);
      } catch (erro) {
        console.error('A versão publicada não pôde ser refeita:', erro);
        return 'fora-do-ar';
      }
    } else {
      console.error('A publicação não pôde ser desfeita:', volta.motivo);
    }
    // Ao subir, a aplicação reaplica as migrations revertidas.
    return (await this.conferir(volta.voltou ? reiniciar : volta.mexeuNoBanco)) ? 'falhou' : 'fora-do-ar';
  }

  /**
   * Volta o banco e depois o código, com o do projeto por último: se algo falhar, a aplicação continua com o código
   * publicado, e cabe a quem chama reiniciá-la, se o banco foi tocado, e realinhar o rascunho.
   */
  private async voltar(anterior: string, comBanco: boolean): Promise<Volta> {
    const { projeto, rascunho, receita } = this.ambiente;
    let mexeuNoBanco = false;
    try {
      await this.exigirProjetoLimpo();
      // Desfazer o banco compila o rascunho, que precisa ser igual ao publicado.
      await this.descartar();
      if (comBanco) {
        mexeuNoBanco = true;
        const { codigo, saida } = await this.ambiente.executar(receita.desfazerBanco, {
          pasta: rascunho,
          ambiente: { COMMIT_ANTERIOR: anterior },
          limiteMs: LIMITE_DO_BANCO_MS,
        });
        if (codigo !== 0) throw new Error(`O banco não pôde ser desfeito.\n${ultimasLinhas(saida)}`);
      }
      await this.git(rascunho, `reset -q --hard ${anterior}`);
      // Ao contrário de `--hard`, `--keep` se recusa a perder mudança local.
      await this.git(projeto, `reset -q --keep ${anterior}`);
      return { voltou: true };
    } catch (erro) {
      return { voltou: false, motivo: erro instanceof Error ? erro.message : String(erro), mexeuNoBanco };
    }
  }

  /** O registro é o da versão que não subiu, com o que o agente precisa saber da volta. */
  private async voltarDaFalha(
    commit: string,
    anterior: string,
    reiniciar: boolean,
  ): Promise<{ registro: string; voltou: boolean }> {
    const { projeto, rascunho } = this.ambiente;
    const { saida } = await this.ambiente.executar(LER_REGISTRO, { pasta: projeto, limiteMs: LIMITE_DO_REGISTRO_MS });
    const registro = saida.trim();
    const volta = await this.voltar(anterior, reiniciar);
    if (volta.voltou) {
      if (await this.conferir(reiniciar)) return { registro, voltou: true };
      const aviso = 'O código voltou à versão anterior, mas a aplicação está fora do ar.';
      return { registro: `${registro}\n\n${aviso}`.trim(), voltou: false };
    }

    let { motivo } = volta;
    try {
      await this.git(rascunho, `reset -q --hard ${commit}`);
    } catch (erro) {
      motivo += `\n${erro instanceof Error ? erro.message : String(erro)}`;
    }
    // Ao subir, a aplicação reaplica as migrations revertidas.
    const situacao = (await this.conferir(volta.mexeuNoBanco)) ? 'está respondendo' : 'está fora do ar';
    const aviso = `O código NÃO voltou à versão anterior: a mudança continua publicada. A aplicação ${situacao}.`;
    return { registro: `${registro}\n\n${aviso}\nMotivo: ${motivo}`.trim(), voltou: false };
  }

  private async conferir(reiniciar: boolean): Promise<boolean> {
    const { semReinicioMs, comReinicioMs, acomodacaoMs } = this.prazos;
    if (!reiniciar && (await this.aguardarResposta(semReinicioMs, acomodacaoMs))) return true;
    const { codigo } = await this.ambiente.executar(REINICIAR, {
      pasta: this.ambiente.projeto,
      limiteMs: LIMITE_DO_REINICIO_MS,
    });
    // Se o reinício falhou, quem responde pode ser a versão velha.
    return codigo === 0 && this.aguardarResposta(comReinicioMs, 0);
  }

  /** Logo depois da mudança, quem responde ainda pode ser a versão velha: por isso a acomodação. */
  private async aguardarResposta(limiteMs: number, acomodacaoMs: number): Promise<boolean> {
    const fim = performance.now() + limiteMs;
    let respondeDesde: number | undefined;
    for (;;) {
      const respondeu = await this.consultar();
      const agora = performance.now();
      if (respondeu) respondeDesde ??= agora;
      else respondeDesde = undefined;
      if (respondeDesde !== undefined && agora - respondeDesde >= acomodacaoMs) return true;
      if (agora >= fim) return false;
      await esperar(Math.min(this.prazos.intervaloMs, fim - agora));
    }
  }

  private consultar(): Promise<boolean> {
    return Promise.race([
      this.ambiente.responde().catch(() => false),
      esperar(this.prazos.consultaMs, false, { ref: false }),
    ]);
  }
}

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
