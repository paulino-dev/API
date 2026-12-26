import { setTimeout as esperar } from 'node:timers/promises';
import type { Banco } from '../banco/banco.js';
import { ErroDeTrava, travasPresas, type Travas } from '../banco/travas.js';
import type { Projetos } from '../projetos/projetos.js';
import type { Receita } from '../receita.js';
import { DESLIGADA, lerNomeDaProva, MARCA_DA_PROVA, resumirFalha } from '../salas/configuracao-da-sala.js';
import { CHAVE_DA_IMAGEM, CHAVE_DA_TROCADA, lerNomeDaImagem, nomeDaImagem, SNAPSHOT_PRONTO, type PapelDaImagem } from '../salas/imagem-base.js';
import type { ClienteIncus, InstanciaIncus } from '../salas/incus.js';
import { removerInsistindo } from './remocao.js';

export interface DependenciasDasTrocas {
  incus: ClienteIncus;
  travas: Travas;
  projetos: Pick<Projetos, 'imagemEmUso' | 'guardarReceita' | 'guardarImagem'>;
  esperaDaSalaMs?: number;
  prazoDaRemocaoMs?: number;
  intervaloMs?: number;
}

const ESPERA_DA_SALA_MS = 2 * 60_000;
const ESPERA_DA_TROCA_MS = 15 * 60_000; // pelas cópias das salas que estão abrindo
const ESPERA_DO_ACERTO_MS = 60_000;
const PRAZO_DA_REMOCAO_MS = 5 * 60_000;
const INTERVALO_MS = 3000;
const INSISTENCIA_MS = 30_000;
const FOLGA_MS = 5 * 60_000; // sem nada pendente: algo pode sobrar depois

const travaDaImagem = (projetoId: string) => `imagem:${projetoId}`; // compartilhada por quem copia; exclusiva de quem troca
const travaDoPreparo = (projetoId: string) => `preparo:${projetoId}`; // de quem constrói, prova e troca
const travaDaLimpeza = (projetoId: string) => `limpeza:${projetoId}`; // junto com a do preparo, de quem só apaga o que sobrou

/** Outro processo, ou outro pedido, está com a reserva do projeto. */
export class ErroDePreparoEmAndamento extends Error {
  constructor(projetoId: string) {
    super(`Outra preparação do projeto "${projetoId}" já está em andamento.`);
  }
}

/**
 * Troca a imagem em uso pela candidata, junto com a receita dela.
 *
 * Quem diz qual imagem vale é a versão gravada no banco, na mesma transação da receita. A ordem é: a em uso sai do nome dela,
 * o banco muda, e a candidata entra no nome. Assim, a imagem que está no nome é sempre a da receita do banco e, se tudo parar
 * no meio, ela falta, e `acertar` sabe qual das duas pôr lá.
 *
 * No ZFS, as salas são clones do snapshot da imagem. Apagar a que saiu do uso não as afeta: o Incus só a tira da lista, e guarda o
 * disco dela enquanto houver sala que dependa dele.
 */
export class Trocas {
  private readonly vezes = new Map<string, () => Promise<void>>(); // lança se a reserva do projeto se perdeu

  private readonly avisados = new Set<string>(); // de sobras que a limpeza ainda não conseguiu tirar

  constructor(private readonly d: DependenciasDasTrocas) {}

  /**
   * Reserva o projeto para construir, provar e trocar a imagem, também contra outro processo. Antes e depois de `acao`, apaga
   * o que tiver sobrado: a candidata, a imagem que saiu do uso e as VMs de prova.
   */
  async naVez<T>(projetoId: string, acao: () => Promise<T>): Promise<T> {
    try {
      return await this.d.travas.comTrava(travaDoPreparo(projetoId), { esperaMs: 0 }, async (conferir) => {
        await this.terminar(projetoId);
        const { base } = await this.imagens(projetoId);
        if (base) await this.exigirDaPlataforma(projetoId, base); // já, e não depois de uma prova inteira
        this.vezes.set(projetoId, conferir);
        try {
          return await acao();
        } finally {
          await this.terminarNaVez(projetoId);
          this.vezes.delete(projetoId);
        }
      });
    } catch (erro) {
      if (erro instanceof ErroDeTrava) throw new ErroDePreparoEmAndamento(projetoId);
      throw erro;
    }
  }

  /** Dentro de `naVez`, com a versão que passou na prova. A receita passa a ser a que vale para o projeto. */
  trocar(projetoId: string, receita: Receita, versao: string): Promise<void> {
    return this.levar(projetoId, versao, (imagem) => this.d.projetos.guardarReceita(projetoId, receita, imagem));
  }

  /** Como `trocar`, com a receita que o projeto já usa. Lança se ela mudou desde que `receita` foi lida. */
  trocarImagem(projetoId: string, receita: Receita, versao: string): Promise<void> {
    return this.levar(projetoId, versao, (imagem) => this.d.projetos.guardarImagem(projetoId, receita, imagem));
  }

  private async levar(projetoId: string, versao: string, gravar: (imagem: string) => Promise<void>): Promise<void> {
    const { incus, travas, projetos } = this.d;
    let comecou = false;
    try {
      await travas.comTrava(travaDaImagem(projetoId), { esperaMs: ESPERA_DA_TROCA_MS }, async (conferir) => {
        const { base, nova } = await this.imagens(projetoId);
        const pronta = nova?.status === DESLIGADA ? nova.config?.[CHAVE_DA_IMAGEM] : undefined;
        if (!pronta) throw new Error(`Não há uma imagem nova pronta do projeto "${projetoId}".`);
        if (pronta !== versao) throw new Error(`A imagem nova do projeto "${projetoId}" não é a que passou na prova.`);
        if (base) await this.exigirDaPlataforma(projetoId, base);
        await this.vezes.get(projetoId)?.();
        await conferir();
        comecou = true;
        if (base) {
          await incus.definirConfig(base.nome, CHAVE_DA_TROCADA, '1');
          await incus.renomear(base.nome, nomeDaImagem('velha', projetoId));
        }
        await conferir(); // daqui em diante, a troca vale
        await gravar(versao);
        await incus.renomear(nova!.nome, nomeDaImagem('base', projetoId));
      });
    } catch (erro) {
      // Uma mudança pode ter sido feita, e só a resposta ter se perdido: quem diz se a troca valeu é o banco.
      const valeu = comecou && await this.acertar(projetoId).then(
        async () => (await projetos.imagemEmUso(projetoId)) === versao,
        (falha: unknown) => { console.error('A imagem do projeto %s ficou no meio da troca, que termina na próxima sala: %s', projetoId, resumirFalha(falha)); return false; },
      );
      if (!valeu) throw erro;
    } finally {
      await this.terminarNaVez(projetoId);
    }
  }

  /** Sem a reserva, o que sobrou pode já ser de outro preparo. */
  private async terminarNaVez(projetoId: string): Promise<void> {
    try {
      await this.vezes.get(projetoId)?.();
      await this.terminar(projetoId);
    } catch (erro) {
      avisarDasSobras(projetoId, erro);
    }
  }

  /**
   * A imagem em uso é a da versão do banco. A de um projeto que ainda não tem versão é de antes de ela existir, e se reconhece
   * pelo que toda imagem tem.
   */
  private async exigirDaPlataforma(projetoId: string, { nome, status, config }: InstanciaIncus): Promise<void> {
    const versao = await this.versaoNoBanco(projetoId);
    let nossa = versao !== null && config?.[CHAVE_DA_IMAGEM] === versao;
    if (versao === null && config && status === DESLIGADA) {
      const { daSala, snapshots } = await this.d.incus.tracos(nome);
      nossa = daSala && snapshots.includes(SNAPSHOT_PRONTO);
    }
    if (!nossa) {
      throw new Error(`A VM ${nome} não foi criada pela plataforma, ou não é a imagem que o projeto "${projetoId}" usa. Renomeie-a ou remova-a.`);
    }
  }

  /**
   * `usar` lê a receita e copia a imagem: as duas são da mesma versão, porque a troca espera. Se uma troca que parou no meio
   * deixou o projeto sem imagem, termina-a antes.
   */
  async usarImagem<T>(projetoId: string, usar: () => Promise<T>): Promise<T> {
    const opcoes = { compartilhada: true, esperaMs: this.d.esperaDaSalaMs ?? ESPERA_DA_SALA_MS };
    try {
      const usada = await this.d.travas.comTrava(travaDaImagem(projetoId), opcoes, async () => {
        const { base, nova, velha } = await this.imagens(projetoId);
        return base || !(nova || velha) ? { resultado: await usar() } : undefined;
      });
      if (usada) return usada.resultado;
      await this.acertar(projetoId);
      return await this.d.travas.comTrava(travaDaImagem(projetoId), opcoes, usar);
    } catch (erro) {
      if (!(erro instanceof ErroDeTrava)) throw erro;
      throw new Error('A imagem deste projeto está sendo trocada, e isso não terminou a tempo. Tente abrir a sala de novo em instantes.');
    }
  }

  /** Os projetos cuja imagem alguém está construindo, provando ou trocando agora, menos este processo. Quem só limpa não conta. */
  async emAndamento(banco: Pick<Banco, 'consultar'>): Promise<string[]> {
    const ids = (await banco.consultar<{ id: string }>('SELECT id FROM projetos ORDER BY id')).map(({ id }) => id).filter((id) => !this.vezes.has(id));
    const presas = new Set(await travasPresas(banco, ids.flatMap((id) => [travaDoPreparo(id), travaDaLimpeza(id)])));
    return ids.filter((id) => presas.has(travaDoPreparo(id)) && !presas.has(travaDaLimpeza(id)));
  }

  /**
   * Repete `terminarTrocas`: o Incus pode subir depois da plataforma, e o que não pôde ser apagado ocupa uma vaga até sair.
   * Devolve como parar.
   */
  iniciar(intervaloMs = INSISTENCIA_MS, folgaMs = FOLGA_MS): () => void {
    let parado = false;
    let proxima: NodeJS.Timeout | undefined;
    let avisou = false;
    const tentar = async (): Promise<void> => {
      let terminou = false;
      try {
        terminou = await this.terminarTrocas();
        avisou = false;
      } catch (erro) {
        if (!avisou) console.warn('Aviso: não foi possível conferir as imagens dos projetos, e a plataforma vai insistir. %s', resumirFalha(erro));
        avisou = true;
      }
      if (!parado) proxima = setTimeout(() => void tentar(), terminou ? folgaMs : intervaloMs);
    };
    void tentar();
    return () => {
      parado = true;
      clearTimeout(proxima);
    };
  }

  /**
   * Termina ou desfaz as trocas que pararam no meio e apaga o que sobrou. Não mexe no que alguém está fazendo. Devolve se não
   * ficou nada para tentar de novo.
   */
  async terminarTrocas(): Promise<boolean> {
    const projetos = new Set((await this.d.incus.listar()).flatMap(({ nome }) => {
      const imagem = lerNomeDaImagem(nome);
      return (imagem?.papel === 'base' ? undefined : imagem?.projetoId) ?? lerNomeDaProva(nome)?.projetoId ?? [];
    }));
    let tudo = true;
    for (const projetoId of projetos) {
      try {
        await this.d.travas.comTrava(travaDaLimpeza(projetoId), { esperaMs: 0 }, () =>
          this.d.travas.comTrava(travaDoPreparo(projetoId), { esperaMs: 0 }, () => this.terminar(projetoId)));
        this.avisados.delete(projetoId);
      } catch (erro) {
        if (erro instanceof ErroDeTrava) continue;
        tudo = false;
        if (!this.avisados.has(projetoId)) avisarDasSobras(projetoId, erro);
        this.avisados.add(projetoId);
      }
    }
    return tudo;
  }

  private async terminar(projetoId: string): Promise<void> {
    await this.acertar(projetoId);
    await this.limpar(projetoId);
  }

  /** Se nenhuma imagem está no nome da que é usada, põe lá a da versão do banco ou, se a troca não chegou a ele, a de antes. */
  private async acertar(projetoId: string): Promise<void> {
    const falta = ({ base, nova, velha }: Imagens) => !base && Boolean(nova || velha);
    if (!falta(await this.imagens(projetoId))) return;
    await this.d.travas.comTrava(travaDaImagem(projetoId), { esperaMs: ESPERA_DO_ACERTO_MS }, async () => {
      const imagens = await this.imagens(projetoId);
      if (!falta(imagens)) return;
      const versao = await this.versaoNoBanco(projetoId);
      const daVersao = imagens.nova?.config?.[CHAVE_DA_IMAGEM] === versao && versao !== null ? imagens.nova : undefined;
      const certa = daVersao ?? (imagens.velha?.config?.[CHAVE_DA_TROCADA] ? imagens.velha : undefined);
      if (certa) await this.d.incus.renomear(certa.nome, nomeDaImagem('base', projetoId));
    });
  }

  /** Só com a reserva do projeto: a candidata e a prova podem ser de quem está trabalhando nele. */
  private async limpar(projetoId: string): Promise<void> {
    const { base, nova, velha } = await this.assentadas(projetoId);
    for (const { nome, config } of await this.d.incus.listar()) {
      if (lerNomeDaProva(nome)?.projetoId === projetoId && config?.[MARCA_DA_PROVA[0]]) await this.remover(nome, MARCA_DA_PROVA[0]);
    }
    if (!nova && !velha) return;
    const versao = await this.versaoNoBanco(projetoId);
    if (nova?.config?.[CHAVE_DA_IMAGEM] && (base || nova.config[CHAVE_DA_IMAGEM] !== versao)) await this.remover(nova.nome, CHAVE_DA_IMAGEM);
    if (velha?.config?.[CHAVE_DA_TROCADA] && base) await this.remover(velha.nome, CHAVE_DA_TROCADA);
    const alheia = [nova?.config?.[CHAVE_DA_IMAGEM] ? undefined : nova, velha?.config?.[CHAVE_DA_TROCADA] ? undefined : velha].find(Boolean);
    if (alheia) throw new Error(`A VM ${alheia.nome} não foi criada pela plataforma, e ocupa um nome que ela usa. Renomeie-a ou remova-a.`);
  }

  private remover(nome: string, marca: string): Promise<void> {
    return removerInsistindo(this.d.incus, nome, marca, this.prazos());
  }

  private prazos() {
    return { prazoMs: this.d.prazoDaRemocaoMs ?? PRAZO_DA_REMOCAO_MS, intervaloMs: this.d.intervaloMs ?? INTERVALO_MS };
  }

  /** A instância que o Incus ainda cria não diz de quem é: espera-se por ela, que pode ser de um processo que morreu. */
  private async assentadas(projetoId: string): Promise<Imagens> {
    const { prazoMs, intervaloMs } = this.prazos();
    const prazo = performance.now() + prazoMs;
    for (;;) {
      const emCriacao = (await this.d.incus.listar()).some(({ nome, config }) => {
        const imagem = lerNomeDaImagem(nome);
        return !config && (imagem?.projetoId === projetoId || lerNomeDaProva(nome)?.projetoId === projetoId);
      });
      if (!emCriacao || performance.now() >= prazo) return this.imagens(projetoId);
      await esperar(intervaloMs);
    }
  }

  private async imagens(projetoId: string): Promise<Imagens> {
    const imagens: Imagens = {};
    for (const instancia of await this.d.incus.listar()) {
      const imagem = lerNomeDaImagem(instancia.nome);
      if (imagem?.projetoId === projetoId) imagens[imagem.papel] = instancia;
    }
    return imagens;
  }

  private async versaoNoBanco(projetoId: string): Promise<string | null> {
    const versao = await this.d.projetos.imagemEmUso(projetoId);
    if (versao === undefined) throw new Error(`O projeto "${projetoId}" não está no banco desta plataforma.`);
    return versao;
  }
}

type Imagens = Partial<Record<PapelDaImagem, InstanciaIncus>>;

function avisarDasSobras(projetoId: string, erro: unknown): void {
  console.warn(`Aviso: sobraram VMs do preparo do projeto "${projetoId}", que a plataforma vai tentar apagar de novo. ${resumirFalha(erro)}`);
}
