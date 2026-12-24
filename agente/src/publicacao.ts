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

  /** Lança se o git falhar ou se houver mudança local no projeto; a aplicação fica como estava. */
  publicar(resumo: string): Promise<ResultadoDaPublicacao> {
    return this.emFila(async () => {
      const { projeto, rascunho, receita } = this.ambiente;
      await this.exigirProjetoLimpo();
      const anterior = await this.publicado();
      if (!(await this.mudou(anterior))) return { situacao: 'sem-mudanca' };

      const compilacao = await this.ambiente.executar(receita.compilar, {
        pasta: rascunho,
        limiteMs: LIMITE_DA_COMPILACAO_MS,
      });
      if (compilacao.codigo !== 0) return { situacao: 'nao-compila', erros: resumirErros(compilacao) };

      // Criado a partir da árvore, o commit junta num só os que o agente tenha feito por conta própria.
      const commit = await this.git(
        rascunho,
        `${COMO_SALA} commit-tree ${await this.arvoreDoRascunho()} -p ${anterior} -m "$RESUMO"`,
        { RESUMO: emUmaLinha(resumo) },
      );
      await this.git(rascunho, `reset -q ${commit}`); // só a branch e o índice: os arquivos já são esses
      await this.git(projeto, `merge -q --ff-only ${commit}`);

      if (await this.conferir(await this.pedeReinicio(anterior, commit))) return { situacao: 'publicada' };
      return { situacao: 'nao-subiu', ...(await this.voltarDaFalha(commit, anterior)) };
    });
  }

  /** Desfaz a última publicação. Com `falhou`, a versão publicada e o rascunho continuam os mesmos. */
  desfazer(): Promise<'desfeita' | 'nada-a-desfazer' | 'falhou'> {
    return this.emFila(async () => {
      const { projeto } = this.ambiente;
      await this.exigirProjetoLimpo();
      if (!(await this.git(projeto, `rev-list ${INICIO_DA_SALA}..HEAD`))) return 'nada-a-desfazer';

      const commit = await this.publicado();
      const anterior = await this.git(projeto, 'rev-parse HEAD^');
      const naoPublicado = await this.arvoreDoRascunho();
      const { voltou } = await this.voltar(commit, anterior);
      if (voltou) {
        const reiniciar = await this.pedeReinicio(anterior, commit);
        if (await this.conferir(reiniciar)) return 'desfeita';
        // A anterior não subiu: fica a que estava no ar.
        await this.git(projeto, `merge -q --ff-only ${commit}`);
        await this.conferir(reiniciar);
      }
      await this.restaurarRascunho(commit, naoPublicado);
      return 'falhou';
    });
  }

  descartarRascunho(): Promise<void> {
    return this.emFila(() => this.descartar());
  }

  /** Espera a vez: no meio de uma publicação, a resposta não valeria. */
  haMudancaNaoPublicada(): Promise<boolean> {
    return this.emFila(async () => this.mudou(await this.publicado()));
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

  /** O conteúdo do rascunho, com o que é novo e sem o que o git ignora, com ou sem commit. */
  private async arvoreDoRascunho(): Promise<string> {
    // Separados: os avisos do `add` se misturariam à resposta.
    await this.git(this.ambiente.rascunho, 'add -A');
    return this.git(this.ambiente.rascunho, 'write-tree');
  }

  private async mudou(publicado: string): Promise<boolean> {
    const arvore = await this.arvoreDoRascunho();
    return arvore !== (await this.git(this.ambiente.rascunho, `rev-parse ${publicado}^{tree}`));
  }

  private async pedeReinicio(de: string, ate: string): Promise<boolean> {
    // `-z` não escapa acentos; sem `--no-renames`, a origem de um arquivo movido não apareceria.
    const caminhos = await this.git(this.ambiente.projeto, `diff --name-only --no-renames -z ${de} ${ate}`);
    return caminhos.split('\0').some((caminho) => caminho && this.reiniciarQuando.test(caminho));
  }

  private async descartar(): Promise<void> {
    const { rascunho } = this.ambiente;
    await this.git(rascunho, `reset -q --hard ${await this.publicado()}`);
    // Sem `-x`, para manter o que o git ignora, como `bin` e `obj`.
    await this.git(rascunho, 'clean -qfd');
  }

  private async restaurarRascunho(commit: string, arvore: string): Promise<void> {
    const { rascunho } = this.ambiente;
    await this.git(rascunho, `reset -q --hard ${commit}`);
    await this.git(rascunho, `read-tree --reset -u ${arvore}`);
    await this.git(rascunho, 'reset -q');
  }

  /** Volta o banco e depois o código. Se o banco falhar, o código fica: a versão anterior não serviria para ele. */
  private async voltar(commit: string, anterior: string): Promise<{ voltou: boolean; saida: string }> {
    const { projeto, rascunho, receita } = this.ambiente;
    // Desfazer o banco compila o rascunho, que precisa ser igual ao publicado.
    await this.descartar();
    if (await this.pedeReinicio(anterior, commit)) {
      const { codigo, saida } = await this.ambiente.executar(receita.desfazerBanco, {
        pasta: rascunho,
        ambiente: { COMMIT_ANTERIOR: anterior },
        limiteMs: LIMITE_DO_BANCO_MS,
      });
      if (codigo !== 0) return { voltou: false, saida };
    }
    // Ao contrário de `--hard`, `--keep` se recusa a perder mudança local.
    await this.git(projeto, `reset -q --keep ${anterior}`);
    await this.git(rascunho, `reset -q --hard ${anterior}`);
    return { voltou: true, saida: '' };
  }

  /** Devolve o registro da versão que não subiu, com o que o agente precisa saber da volta. */
  private async voltarDaFalha(commit: string, anterior: string): Promise<{ registro: string; voltou: boolean }> {
    const { saida } = await this.ambiente.executar(LER_REGISTRO, {
      pasta: this.ambiente.projeto,
      limiteMs: LIMITE_DO_REGISTRO_MS,
    });
    const registro = saida.trim();
    const volta = await this.voltar(commit, anterior);
    if (!volta.voltou) {
      const aviso =
        'O banco não pôde ser desfeito, e por isso o código NÃO voltou à versão anterior: ' +
        'a mudança continua publicada e no rascunho.';
      return { registro: `${registro}\n\n${aviso}\n${ultimasLinhas(volta.saida)}`.trim(), voltou: false };
    }
    if (await this.conferir(await this.pedeReinicio(anterior, commit))) return { registro, voltou: true };
    const aviso = 'O código voltou à versão anterior, mas a aplicação ainda não respondeu.';
    return { registro: `${registro}\n\n${aviso}`.trim(), voltou: false };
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
      if (agora >= fim) return respondeu;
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
