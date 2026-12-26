import { existsSync, renameSync } from 'node:fs';
import { link, open, readdir, rm, stat } from 'node:fs/promises';
import { join } from 'node:path';
import type { Banco } from '../banco/banco.js';
import { comLimite } from '../com-limite.js';
import type { AcessoConferido, Permissao } from '../github/acesso.js';
import { ErroDeEnvio, limparEnvios, type Envio } from '../github/branch-da-sala.js';
import { ErroDeProjeto, mesmoRepositorio, type Projeto, type Projetos } from '../projetos/projetos.js';
import { resumirFalha } from './configuracao-da-sala.js';
import type { GerenteDeSalas } from './gerente.js';
import { ErroDeSalaOcupada, type Salas } from './salas.js';

export interface DependenciasDoEspelho {
  banco: Banco;
  projetos: Pick<Projetos, 'acessoAoGithub' | 'conferirPermissao' | 'listar'>;
  salas: Pick<Salas, 'guardarCommits' | 'situacao'>;
  gerente: Pick<GerenteDeSalas, 'guardarCommits'>;
  github: {
    enviar(envio: Envio, chave: string): Promise<{ commit: string }>;
    branchExiste(projeto: Projeto, salaId: string, chave: string): Promise<boolean>;
    conferirAcesso(repositorio: string, chave: string): Promise<Permissao>;
  };
  pastaDeDados: string;
}

const MINUTO_MS = 60_000;
const ESPERAS_MS = [1, 5, 15, 60].map((minutos) => minutos * MINUTO_MS); // a última se repete
const ENVIOS_AO_MESMO_TEMPO = 2; // cada um pode ocupar bastante memória
const DIAS_DEPOIS_DE_ENCERRAR = 7;
const FOLGA_DO_VENCIMENTO_MS = 1000;
const INICIO_DO_BUNDLE_EM_BYTES = 64 * 1024;

const SO_LE = 'A chave do GitHub só lê, e a branch parou no que já tinha sido enviado.';
const OUTRO_REPOSITORIO =
  'O repositório do projeto mudou depois que a sala abriu, ou não se sabe de qual ela é. As alterações dela não são enviadas a outro.';
const SEM_COPIA = 'A sala acabou antes de a plataforma copiar as últimas alterações.';
const DESISTENCIA = `A plataforma parou de tentar, porque a sala foi encerrada há mais de ${DIAS_DEPOIS_DE_ENCERRAR} dias.`;

interface Andamento {
  versao: number; // das mudanças de que se soube desde que a plataforma subiu
  copiada: number; // a versão que está no arquivo, se ele existir
  copias: number; // muda no começo e no fim de cada cópia
  marcando: Promise<void>;
  rodando?: Promise<void>;
  deNovo: boolean;
  enviar: boolean; // há o que enviar, ou chegou a hora de tentar de novo
  conferir: boolean; // o código pode ter mudado sem aviso
  terminando: boolean;
  falhas: number; // seguidas
  relogio?: NodeJS.Timeout;
}

interface Linha {
  projetoId: string;
  origem: string;
  repositorio: string | null;
  branchCommit: string | null;
  branchErro: string | null;
  pendente: boolean;
  encerrada: boolean;
  passouDoPrazo: boolean;
  venceEmMs: number | null; // falta na aberta
  permissao: Permissao | null;
}

// Em `dados/salas/<id>`. `COPIA` só existe enquanto vale: uma mudança a apaga, e vazia quer dizer que tudo foi desfeito.
const COPIA = 'commits.bundle';
const NOVA = 'commits.nova'; // a que está chegando da VM
const ENVIANDO = 'commits.enviando';
const RESTO_DE_BUSCA = /^commits\.(nova|bundle)\.[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}\.tmp$/; // de uma queda

/**
 * Mantém a branch de cada sala igual ao que está publicado nela. Os commits são copiados da VM logo depois da mudança, e
 * as novas tentativas saem da cópia.
 */
export class Espelho {
  private readonly andamentos = new Map<string, Andamento>();
  private vagas = ENVIOS_AO_MESMO_TEMPO;
  private readonly espera: (() => void)[] = [];
  private parado = false;
  private limpeza?: Promise<void>;

  constructor(private readonly d: DependenciasDoEspelho) {}

  /** Na subida. Nunca rejeita. */
  async iniciar(): Promise<void> {
    try {
      await this.limpar();
      await Promise.all((await this.d.projetos.listar()).map(({ id }) => this.conferirPermissao(id)));
      await this.retomar();
    } catch (erro) {
      console.error('Os envios pendentes ao GitHub não puderam ser retomados: %s', resumirFalha(erro));
    }
  }

  /** O código publicado na sala mudou. */
  mudou(salaId: string): void {
    const a = this.andamento(salaId);
    a.versao++;
    a.falhas = 0;
    a.marcando = a.marcando.then(() => this.marcar(salaId)).catch((erro: unknown) => {
      console.error('A mudança da sala %s não pôde ser anotada para o envio: %s', salaId, resumirFalha(erro));
    });
    void this.rodar(salaId);
  }

  /** O código pode ter mudado sem aviso, como na publicação que não subiu: compara a sala com a branch, e só envia se diferir. */
  conferir(salaId: string): void {
    this.andamento(salaId).conferir = true;
    void this.trabalharNa(salaId);
  }

  /** O último envio, com a VM ainda de pé. Nunca rejeita, e volta no prazo: o que faltar continua a ser tentado depois. */
  async terminar(salaId: string, prazoMs: number): Promise<void> {
    const a = this.andamento(salaId);
    const desistencia = new AbortController();
    a.terminando = true;
    try {
      await comLimite(prazoMs, () => this.enviarPorUltimo(salaId, a, desistencia.signal), () => {
        console.error('O último envio da sala %s não terminou em %d s, e continua depois.', salaId, Math.round(prazoMs / 1000));
      });
    } catch (erro) {
      console.error('O último envio da sala %s falhou: %s', salaId, resumirFalha(erro));
    } finally {
      desistencia.abort();
      a.terminando = false;
      if (!a.rodando && !a.relogio) this.agendar(salaId, a, ESPERAS_MS[0]!); // resolve o que tiver ficado pela metade
    }
  }

  async situacao(salaId: string): Promise<{ commit?: string; erro?: string; pendente: boolean }> {
    const linha = await this.ler(salaId);
    return {
      ...(linha?.branchCommit && { commit: linha.branchCommit }),
      ...(linha?.branchErro && { erro: linha.branchErro }),
      pendente: linha?.pendente ?? false,
    };
  }

  /** Espera o envio em andamento, se houver, e diz o que está na branch. Outra tentativa levaria minutos: não é esperada. */
  async esperarEnvio(salaId: string, prazoMs: number): Promise<{ commit?: string; pendente: boolean }> {
    const a = this.andamentos.get(salaId);
    if (a && prazoMs > 0) {
      await comLimite(prazoMs, async () => {
        await a.marcando;
        await a.rodando;
      }, () => {});
    }
    const { commit, pendente } = await this.situacao(salaId);
    return { ...(commit && { commit }), pendente };
  }

  /**
   * Pergunta ao GitHub o que a chave do projeto pode fazer, a não ser que ele já tenha respondido, em `conferido`. Se ela
   * passou a gravar, o que estava pendente vai. Nunca rejeita.
   */
  async conferirPermissao(projetoId: string, conferido?: AcessoConferido): Promise<Permissao | undefined> {
    const perguntar = async (repositorio: string, chave: string) => ( // nesse meio-tempo, podem ter salvado outra chave
      conferido?.chave === chave && conferido.repositorio === repositorio ? conferido.permissao : this.d.github.conferirAcesso(repositorio, chave)
    );
    try {
      const { antes, agora } = await this.d.projetos.conferirPermissao(projetoId, perguntar);
      if (agora === 'grava' && antes !== 'grava') await this.retomar(projetoId);
      return agora;
    } catch (erro) {
      console.error('A chave do GitHub do projeto %s não pôde ser conferida: %s', projetoId, resumirFalha(erro));
      return undefined;
    }
  }

  /** Espera o que está em andamento. A pendência fica gravada, e a próxima subida a retoma. */
  async parar(): Promise<void> {
    this.parado = true;
    const andamentos = [...this.andamentos.values()];
    for (const { relogio } of andamentos) clearTimeout(relogio);
    await Promise.allSettled(andamentos.flatMap(({ rodando, marcando }) => [rodando, marcando]));
  }

  /**
   * O que uma queda deixou, uma vez só e antes do primeiro envio: depois, poderia ser de um em andamento. Só com a porta
   * já ocupada, porque outra plataforma também poderia estar enviando.
   */
  private limpar(): Promise<void> {
    this.limpeza ??= limparEnvios(this.d.pastaDeDados).catch((erro: unknown) => {
      console.error('Os restos de envios anteriores não puderam ser apagados: %s', resumirFalha(erro));
    });
    return this.limpeza;
  }

  private async retomar(projetoId?: string): Promise<void> {
    const pendentes = await this.d.banco.consultar<{ id: string }>(
      'SELECT id FROM salas WHERE branch_pendente AND ($1::text IS NULL OR projeto_id = $1)', [projetoId ?? null],
    );
    for (const { id } of pendentes) {
      this.andamento(id).falhas = 0;
      void this.rodar(id);
    }
  }

  private andamento(id: string): Andamento {
    let a = this.andamentos.get(id);
    if (!a) {
      a = { versao: 0, copiada: 0, copias: 0, marcando: Promise.resolve(), deNovo: false, enviar: false, conferir: false, terminando: false, falhas: 0 };
      this.andamentos.set(id, a);
    }
    return a;
  }

  private rodar(id: string): Promise<void> {
    this.andamento(id).enviar = true;
    return this.trabalharNa(id);
  }

  /** Um trabalho por sala: quem chega durante ele faz com que se repita. Nunca rejeita. */
  private trabalharNa(id: string): Promise<void> {
    const a = this.andamento(id);
    a.deNovo = true;
    if (this.parado) return Promise.resolve();
    a.rodando ??= this.trabalhar(id, a);
    return a.rodando;
  }

  private async trabalhar(id: string, a: Andamento): Promise<void> {
    while (a.deNovo && !this.parado) {
      a.deNovo = false;
      try {
        await this.sincronizar(id, a);
      } catch (erro) {
        // A cópia sumiu porque a sala mudou de novo, e quem avisou já pediu para repetir.
        if (!(a.deNovo && (erro as NodeJS.ErrnoException).code === 'ENOENT')) await this.registrarFalha(id, a, erro);
      }
      if (!a.deNovo && !a.relogio && !a.terminando) await this.agendarVencimento(id, a);
    }
    a.rodando = undefined;
    if (!a.relogio && !a.terminando) this.andamentos.delete(id);
  }

  private async sincronizar(id: string, a: Andamento): Promise<void> {
    const { enviar } = a;
    a.enviar = false;
    await a.marcando;
    await rm(this.arquivo(id, ENVIANDO), { force: true }); // de uma queda
    const linha = await this.ler(id);
    const mudou = linha?.pendente || a.copiada !== a.versao;
    if (!linha || linha.encerrada || (linha.permissao === 'so-le' && !(enviar && mudou))) a.conferir = false;
    if (!linha || (!mudou && !a.conferir)) return;
    if (linha.passouDoPrazo) return this.abandonar(id, `${DESISTENCIA} O último motivo: ${linha.branchErro ?? 'nenhum.'}`);
    if (linha.permissao === 'so-le') {
      if (!enviar) return;
      if (await this.soLe(linha)) return this.gravar(id, linha.branchCommit ? SO_LE : null, !linha.encerrada || this.temCopia(id, a));
    }
    if (!mudou || a.conferir || !this.temCopia(id, a)) {
      if (a.terminando) return; // quem encerra está copiando
      if (!(await this.renovarCopia(id, a, linha, enviar, mudou))) return;
    }
    clearTimeout(a.relogio);
    a.relogio = undefined;
    await this.comVaga(() => this.enviar(id, a, linha));
  }

  /** Copia de novo o que está na sala. Devolve se há o que enviar agora. */
  private async renovarCopia(id: string, a: Andamento, linha: Linha, enviar: boolean, mudou: boolean): Promise<boolean> {
    const tinha = mudou && this.temCopia(id, a);
    const conhecido = tinha ? await this.headDaCopia(id) : headDaBranch(linha);
    a.conferir = false;
    let copia: 'commits' | 'nada' | undefined;
    try {
      copia = linha.encerrada ? undefined : await this.copiar(id, a, (destino) => this.d.salas.guardarCommits(id, destino));
    } catch (erro) {
      if (erro instanceof ErroDeEnvio && erro.definitivo) {
        await rm(this.arquivo(id, COPIA), { force: true }); // a que havia já não é a da sala
        throw erro;
      }
      a.conferir = !a.terminando;
      if (mudou) throw erro;
      if (erro instanceof ErroDeSalaOcupada) this.agendar(id, a, ESPERAS_MS[0]!);
      else {
        // Não se sabe se algo mudou: nada é dito na tela.
        console.error('A sala %s não pôde ser comparada com a branch: %s', id, descrever(erro));
        this.agendarTentativa(id, a);
      }
      return false;
    }
    if (!copia) {
      if (mudou) await this.abandonar(id, SEM_COPIA);
      return false;
    }
    if (a.copiada !== a.versao) return false; // mudou de novo, e quem avisou já pediu para repetir
    const igual = (await this.headDaCopia(id)) === conhecido;
    if (!mudou) {
      a.falhas = 0;
      if (igual) await rm(this.arquivo(id, COPIA), { force: true });
      else await this.gravar(id, linha.branchErro, true); // antes do envio, que pode não terminar
      return !igual;
    }
    // A mesma cópia continua esperando a hora dela, ou a próxima alteração.
    return enviar || !tinha || !igual;
  }

  private async enviar(id: string, a: Andamento, linha: Linha): Promise<void> {
    await this.limpar();
    if (this.parado) return;
    const { projeto, chave, segredos } = await this.d.projetos.acessoAoGithub(linha.projetoId);
    const { origem, repositorio, branchCommit, permissao, projetoId } = linha;
    if (repositorio === null || !mesmoRepositorio(repositorio, projeto.repositorio)) throw new ErroDeEnvio(OUTRO_REPOSITORIO, true);
    const daSala = { ...projeto, repositorio };
    // Outro nome para o mesmo arquivo: uma cópia nova pode tomar o lugar dele durante o envio, que confere e lê em separado.
    const { copias } = a;
    const enviando = this.arquivo(id, ENVIANDO);
    await rm(enviando, { force: true });
    await link(this.arquivo(id, COPIA), enviando);
    let commit: string | undefined;
    try {
      const comCommits = (await stat(enviando)).size > 0;
      if (comCommits || branchCommit || (await this.d.github.branchExiste(daSala, id, chave))) {
        const envio = { projeto: daSala, salaId: id, origem, segredos, ...(comCommits && { bundle: enviando }) };
        commit = (await this.d.github.enviar(envio, chave)).commit;
      }
    } catch (erro) {
      if (erro instanceof ErroDeEnvio && erro.definitivo) void this.conferirPermissao(projetoId); // pode ter sido a chave
      throw erro;
    } finally {
      await rm(enviando, { force: true });
    }
    const emDia = () => a.copias === copias && a.copiada === a.versao;
    await this.d.banco.consultar(
      'UPDATE salas SET branch_commit = coalesce($2, branch_commit), branch_erro = NULL, branch_pendente = $3 WHERE id = $1',
      [id, commit ?? null, !emDia()],
    );
    a.falhas = 0;
    if (emDia()) {
      if (linha.encerrada || a.terminando) await this.apagarCopias(id);
      else await rm(this.arquivo(id, COPIA), { force: true });
    }
    if (commit && permissao !== 'grava') void this.conferirPermissao(projetoId);
  }

  private async enviarPorUltimo(id: string, a: Andamento, sinal: AbortSignal): Promise<void> {
    await a.marcando;
    const { conferir } = a;
    a.conferir = false; // é o que se faz aqui
    const linha = await this.ler(id);
    if (!linha) return;
    if (await this.soLe(linha)) {
      if (!this.temCopia(id, a)) await this.gravar(id, linha.branchErro, false); // sem a VM, não haverá o que enviar
      return;
    }
    // Pode haver uma mudança de que não se soube. Ligar uma VM desligada demora: só pelo que falta copiar.
    const desligada = await this.d.salas.situacao(id).then((situacao) => situacao.desligada === true, () => false);
    if (desligada && !linha.pendente && !conferir) return this.apagarCopias(id);
    if (!desligada || conferir || !this.temCopia(id, a)) {
      const { versao } = a;
      try {
        let copia: 'commits' | 'nada' | undefined;
        do {
          copia = await this.copiar(id, a, (destino) => this.d.gerente.guardarCommits(id, destino, sinal));
        } while (copia && a.copiada !== a.versao && !sinal.aborted);
        const nadaMudou = !linha.pendente && a.versao === versao;
        if (nadaMudou && (!copia || (await this.headDaCopia(id)) === headDaBranch(linha))) {
          return await this.apagarCopias(id);
        }
      } catch (erro) {
        console.error('Os commits da sala %s não puderam ser copiados antes de encerrá-la: %s', id, descrever(erro));
        if (!this.temCopia(id, a)) {
          if (erro instanceof ErroDeEnvio && erro.definitivo) await this.abandonar(id, erro.message);
          return;
        }
      }
    }
    await this.gravar(id, linha.branchErro, true);
    await this.rodar(id);
  }

  /** Só `so-le` impede de tentar. Quem deu a permissão no GitHub pode não ter mexido no cadastro: pergunta de novo. */
  private async soLe({ projetoId, permissao }: Linha): Promise<boolean> {
    return permissao === 'so-le' && ((await this.conferirPermissao(projetoId)) ?? 'so-le') === 'so-le';
  }

  private async copiar(
    id: string, a: Andamento, buscar: (destino: string) => Promise<'commits' | 'nada' | undefined>,
  ): Promise<'commits' | 'nada' | undefined> {
    await a.marcando;
    const { versao } = a;
    a.copias++;
    const nova = this.arquivo(id, NOVA);
    try {
      const copia = await buscar(nova);
      if (copia && a.versao === versao) {
        renameSync(nova, this.arquivo(id, COPIA)); // sem espera: uma mudança não pode chegar entre a conferência e a troca
        a.copiada = versao;
      }
      return copia;
    } catch (erro) {
      if (erro instanceof ErroDeEnvio || erro instanceof ErroDeSalaOcupada) throw erro;
      throw new ErroDeEnvio('Não foi possível copiar as alterações da sala. A plataforma tenta de novo.', false, resumirFalha(erro));
    } finally {
      await rm(nova, { force: true });
      a.copias++;
    }
  }

  private temCopia(id: string, a: Andamento): boolean {
    return a.copiada === a.versao && existsSync(this.arquivo(id, COPIA));
  }

  /** `undefined` se tudo foi desfeito. Vem da VM: só serve para poupar um envio. */
  private async headDaCopia(id: string): Promise<string | undefined> {
    const arquivo = await open(this.arquivo(id, COPIA));
    try {
      const { buffer, bytesRead } = await arquivo.read(Buffer.alloc(INICIO_DO_BUNDLE_EM_BYTES), 0, INICIO_DO_BUNDLE_EM_BYTES, 0);
      if (bytesRead === 0) return undefined;
      return /^([0-9a-f]{40}) HEAD$/m.exec(buffer.toString('latin1', 0, bytesRead))?.[1] ?? 'desconhecido';
    } finally {
      await arquivo.close();
    }
  }

  private async registrarFalha(id: string, a: Andamento, erro: unknown): Promise<void> {
    if (erro instanceof ErroDeSalaOcupada) return this.agendar(id, a, ESPERAS_MS[0]!);
    console.error('As alterações da sala %s não foram enviadas ao GitHub: %s', id, descrever(erro));
    const conhecido = erro instanceof ErroDeEnvio || erro instanceof ErroDeProjeto;
    const mensagem = conhecido ? erro.message : 'Não foi possível preparar o envio. A plataforma tenta de novo.';
    const definitivo = erro instanceof ErroDeEnvio ? erro.definitivo : erro instanceof ErroDeProjeto;
    await this.gravar(id, mensagem, true).catch((falha: unknown) => {
      console.error('O atraso da branch da sala %s não pôde ser gravado: %s', id, resumirFalha(falha));
    });
    if (definitivo) {
      clearTimeout(a.relogio);
      a.relogio = undefined;
    } else this.agendarTentativa(id, a);
  }

  private agendarTentativa(id: string, a: Andamento): void {
    this.agendar(id, a, ESPERAS_MS[Math.min(a.falhas++, ESPERAS_MS.length - 1)]!);
  }

  /** A encerrada cujo envio não será repetido ainda guarda a cópia, até o prazo. */
  private async agendarVencimento(id: string, a: Andamento): Promise<void> {
    try {
      const linha = await this.ler(id);
      if (linha?.pendente && typeof linha.venceEmMs === 'number') {
        this.agendar(id, a, Math.max(0, linha.venceEmMs) + FOLGA_DO_VENCIMENTO_MS);
      }
    } catch (erro) {
      console.error('O prazo do envio da sala %s não pôde ser lido: %s', id, resumirFalha(erro));
      this.agendarTentativa(id, a);
    }
  }

  private agendar(id: string, a: Andamento, esperaMs: number): void {
    if (this.parado) return;
    clearTimeout(a.relogio);
    a.relogio = setTimeout(() => {
      a.relogio = undefined;
      void this.rodar(id);
    }, esperaMs);
  }

  /** O arquivo sai primeiro: numa queda entre os dois, o que foi desfeito não pode ir. */
  private async marcar(id: string): Promise<void> {
    await rm(this.arquivo(id, COPIA), { force: true });
    await this.d.banco.consultar('UPDATE salas SET branch_pendente = true WHERE id = $1', [id]);
  }

  private async abandonar(id: string, motivo: string): Promise<void> {
    await this.gravar(id, motivo, false);
    await this.apagarCopias(id);
  }

  /** Para a sala que não terá outra busca, que apagaria os restos das anteriores. */
  private async apagarCopias(id: string): Promise<void> {
    const nomes = await readdir(this.arquivo(id, '.')).catch((erro: NodeJS.ErrnoException) => {
      if (erro.code === 'ENOENT') return [];
      throw erro;
    });
    for (const nome of nomes) {
      if ([COPIA, NOVA].includes(nome) || RESTO_DE_BUSCA.test(nome)) await rm(this.arquivo(id, nome), { force: true });
    }
  }

  private async gravar(id: string, erro: string | null, pendente: boolean): Promise<void> {
    await this.d.banco.consultar('UPDATE salas SET branch_erro = $2, branch_pendente = $3 WHERE id = $1', [id, erro, pendente]);
  }

  private async ler(id: string): Promise<Linha | undefined> {
    const [linha] = await this.d.banco.consultar<Linha>(
      `SELECT projeto_id AS "projetoId", salas.commit AS origem, salas.repositorio, branch_commit AS "branchCommit",
         branch_erro AS "branchErro", branch_pendente AS pendente, encerrada_em IS NOT NULL AS encerrada,
         coalesce(encerrada_em < now() - $2::interval, false) AS "passouDoPrazo",
         (extract(epoch FROM encerrada_em + $2::interval - now()) * 1000)::float AS "venceEmMs", permissao_do_github AS permissao
       FROM salas JOIN projetos ON projetos.id = projeto_id WHERE salas.id = $1`, [id, `${DIAS_DEPOIS_DE_ENCERRAR} days`],
    );
    return linha;
  }

  private arquivo(id: string, nome: string): string {
    return join(this.d.pastaDeDados, 'salas', id, nome);
  }

  private async comVaga(acao: () => Promise<void>): Promise<void> {
    if (this.vagas > 0) this.vagas--;
    else await new Promise<void>((resolver) => this.espera.push(resolver));
    try {
      await acao();
    } finally {
      const proximo = this.espera.shift();
      if (proximo) proximo();
      else this.vagas++;
    }
  }
}

/** Como `headDaCopia`: `undefined` se a branch não existe ou voltou ao commit em que a sala abriu. */
function headDaBranch({ branchCommit, origem }: Linha): string | undefined {
  return branchCommit === null || branchCommit === origem ? undefined : branchCommit;
}

/** Para o registro: a causa traz o que o git disse, já sem a chave. */
function descrever(erro: unknown): string {
  const causa = erro instanceof ErroDeEnvio && erro.cause ? ` (${resumirFalha(erro.cause)})` : '';
  return `${resumirFalha(erro)}${causa}`;
}
