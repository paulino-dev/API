import { setTimeout as esperar } from 'node:timers/promises';
import { ErroDeTrava, type Travas } from '../banco/travas.js';
import type { Projetos } from '../projetos/projetos.js';
import type { Receita } from '../receita.js';
import { DESLIGADA, lerNomeDaProva, MARCA_DA_PROVA, resumirFalha } from '../salas/configuracao-da-sala.js';
import { CHAVE_DA_IMAGEM, CHAVE_DA_TROCADA, lerNomeDaImagem, nomeDaImagem, type PapelDaImagem } from '../salas/imagem-base.js';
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

const travaDaImagem = (projetoId: string) => `imagem:${projetoId}`; // compartilhada por quem copia; exclusiva de quem troca
const travaDoPreparo = (projetoId: string) => `preparo:${projetoId}`; // de quem constrói, prova e troca

/**
 * Troca a imagem em uso pela candidata, junto com a receita dela.
 *
 * Quem diz qual imagem vale é a versão gravada no banco, na mesma transação da receita. A ordem é: a em uso sai do nome dela,
 * o banco muda, e a candidata entra no nome. Assim, a imagem que está no nome é sempre a da receita do banco e, se tudo parar
 * no meio, ela falta, e `acertar` sabe qual das duas pôr lá.
 */
export class Trocas {
  constructor(private readonly d: DependenciasDasTrocas) {}

  /**
   * Reserva o projeto para construir, provar e trocar a imagem, também contra outro processo. Antes e depois de `acao`, apaga
   * o que tiver sobrado: a candidata, a imagem que saiu do uso e as VMs de prova.
   */
  async naVez<T>(projetoId: string, acao: () => Promise<T>): Promise<T> {
    try {
      return await this.d.travas.comTrava(travaDoPreparo(projetoId), { esperaMs: 0 }, async () => {
        await this.terminar(projetoId);
        try {
          return await acao();
        } finally {
          await this.terminar(projetoId).catch((erro: unknown) => avisarDasSobras(projetoId, erro));
        }
      });
    } catch (erro) {
      if (erro instanceof ErroDeTrava) throw new Error(`Outra preparação do projeto "${projetoId}" já está em andamento.`);
      throw erro;
    }
  }

  /** Dentro de `naVez`, depois de a prova passar. A receita passa a ser a que vale para o projeto. */
  trocar(projetoId: string, receita: Receita): Promise<void> {
    return this.levar(projetoId, (imagem) => this.d.projetos.guardarReceita(projetoId, receita, imagem));
  }

  /** Como `trocar`, com a receita que o projeto já usa. Lança se ela mudou desde que `receita` foi lida. */
  trocarImagem(projetoId: string, receita: Receita): Promise<void> {
    return this.levar(projetoId, (imagem) => this.d.projetos.guardarImagem(projetoId, receita, imagem));
  }

  private async levar(projetoId: string, gravar: (imagem: string) => Promise<void>): Promise<void> {
    const { incus, travas, projetos } = this.d;
    let versao: string | undefined;
    try {
      await travas.comTrava(travaDaImagem(projetoId), { esperaMs: ESPERA_DA_TROCA_MS }, async () => {
        const { base, nova } = await this.imagens(projetoId);
        versao = nova?.status === DESLIGADA ? nova.config?.[CHAVE_DA_IMAGEM] : undefined;
        if (!versao) throw new Error(`Não há uma imagem nova pronta do projeto "${projetoId}".`);
        if (base) {
          await incus.definirConfig(base.nome, CHAVE_DA_TROCADA, '1');
          await incus.renomear(base.nome, nomeDaImagem('velha', projetoId));
        }
        await gravar(versao);
        await incus.renomear(nova!.nome, nomeDaImagem('base', projetoId));
      });
    } catch (erro) {
      // Uma mudança pode ter sido feita, e só a resposta ter se perdido: quem diz se a troca valeu é o banco.
      const valeu = versao !== undefined && await this.acertar(projetoId).then(
        async () => (await projetos.imagemEmUso(projetoId)) === versao,
        (falha: unknown) => { console.error('A imagem do projeto %s ficou no meio da troca, que termina na próxima sala: %s', projetoId, resumirFalha(falha)); return false; },
      );
      if (!valeu) throw erro;
    } finally {
      await this.limpar(projetoId).catch((erro: unknown) => avisarDasSobras(projetoId, erro));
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

  /** Na subida: termina ou desfaz as trocas que pararam no meio e apaga o que sobrou. Não mexe no que outro processo está fazendo. */
  async terminarTrocas(): Promise<void> {
    const projetos = new Set((await this.d.incus.listar()).flatMap(({ nome }) => {
      const imagem = lerNomeDaImagem(nome);
      return (imagem?.papel === 'base' ? undefined : imagem?.projetoId) ?? lerNomeDaProva(nome)?.projetoId ?? [];
    }));
    for (const projetoId of projetos) {
      try {
        await this.d.travas.comTrava(travaDoPreparo(projetoId), { esperaMs: 0 }, () => this.terminar(projetoId));
      } catch (erro) {
        if (!(erro instanceof ErroDeTrava)) avisarDasSobras(projetoId, erro);
      }
    }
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
  console.warn(`Aviso: sobraram VMs do preparo do projeto "${projetoId}", que saem na próxima subida ou no próximo preparo. ${resumirFalha(erro)}`);
}
