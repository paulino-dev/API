import { randomBytes } from 'node:crypto';
import type { Banco } from '../banco/banco.js';
import { comLimite } from '../com-limite.js';
import type { Projeto, Projetos } from '../projetos/projetos.js';
import type { Usuario } from '../usuarios/usuarios.js';
import { eIdDeSala } from './configuracao-da-sala.js';
import { Destinos, type SalaPronta } from './destinos.js';
import type { Endereco, GerenteDeSalas, Panorama, Sala } from './gerente.js';

/** Uso interno: o que cada papel pode ver é a rota que escolhe. */
export interface SalaDoUsuario extends Sala {
  projetoNome: string;
  donoId?: string;                    // falta na instância que o banco não conhece
  donoNome: string;
  usadaEm: string;                    // ISO 8601
  tetoUsd: number;
  gastoUsd: number;
  comDadosFicticios: boolean;
  demonstracao?: string;              // caminho do arquivo do projeto
}

export interface Limites {
  ativas: number;                     // em criação ou prontas
  total: number;                      // tudo o que ocupa a máquina: a pausada mantém a memória
}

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
  prazoDaConsultaMs?: number;         // ao Incus
}

interface Linha {
  id: string;
  projetoId: string;
  projetoNome: string;
  comDadosFicticios: boolean;
  demonstracao: string | null;
  donoId: string;
  donoNome: string;
  branch: string;
  commit: string;
  criadaEm: Date;
  usadaEm: Date;
  tetoUsd: string;                    // o `pg` devolve numeric como texto
  gastoUsd: string;
}

const PRAZO_DA_CONSULTA_MS = 10_000;
const SEM_DONO = 'sem dono';

/** De quem é cada sala. O Incus diz o estado e as etapas; o banco, o dono, o projeto, o teto, o gasto e o último uso. */
export class Salas {
  private readonly destinos = new Destinos((id) => this.consultarDestino(id));
  private readonly avisos: ((salaId: string) => void)[] = [];
  private readonly avisadas = new Set<string>(); // os ids não se repetem
  // Com a linha gravada, ou sendo gravada, e ainda desconhecidas do gerente: não ter instância não quer dizer que acabaram.
  private readonly reservando = new Set<string>();

  constructor(private readonly d: DependenciasDasSalas) {}

  async abrir(usuario: Usuario, projetoId: string): Promise<SalaDoUsuario> {
    const projeto = (await this.d.projetos.doUsuario(usuario)).find(({ id }) => id === projetoId);
    if (!projeto) throw new ErroDeAcesso('Projeto não encontrado.');
    const id = randomBytes(4).toString('hex');
    this.reservando.add(id);
    let sala: Sala;
    try {
      const panorama = await this.consultar();
      if (!panorama.imagens.includes(projetoId)) throw new ErroDeImagemBase();
      // Antes da instância: se a plataforma cair entre as duas, sobra uma linha a encerrar, e não uma VM sem dono.
      await this.reservar(id, projeto, usuario, panorama);
      try {
        sala = await this.d.gerente.criar(projeto, id);
      } catch (erro) {
        await this.fechar([id]);
        throw erro;
      }
    } finally {
      this.reservando.delete(id);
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
    const { salas } = await this.consultar();
    const administrador = usuario.papel === 'administrador';
    const linhas = await this.lerAbertas('($1 OR salas.usuario_id = $2)', [administrador, usuario.id]);
    const porId = new Map(salas.map(({ sala }) => [sala.id, sala]));
    const delas = linhas.flatMap((linha) => {
      const sala = porId.get(linha.id);
      porId.delete(linha.id);
      return sala ? [juntar(sala, linha)] : [];
    });
    return administrador ? [...delas, ...[...porId.values()].map(semLinha)] : delas;
  }

  async encerrar(usuario: Usuario, id: string): Promise<void> {
    if (!(await this.podeAcessar(usuario, id)) && !(await this.obter(usuario, id))) throw new ErroDeAcesso(SALA_NAO_ENCONTRADA);
    await this.d.gerente.destruir(id);
    await this.fechar([id]);
    this.avisar(id); // a sem dono não tem linha que se feche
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

  /** Onde a aplicação da sala responde, se ela estiver pronta. Pode vir da memória. Não confere o acesso. */
  destino(id: string): Promise<SalaPronta | undefined> {
    return this.destinos.obter(id);
  }

  /** O mesmo, sempre com uma consulta nova. */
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
      console.error('Falha ao consultar as salas no Incus: %s', mensagem.replace(/\s+/g, ' '));
      throw new ErroDeConsulta(erro);
    }
    const existentes = idsDe(panorama);
    const sumidas = candidatas.filter((id) => !existentes.has(id));
    if (sumidas.length > 0) await this.fechar(sumidas);
    return panorama;
  }

  private async consultarDestino(id: string): Promise<SalaPronta | undefined> {
    const { sala, endereco, prontidao } = (await this.consultar()).salas.find((item) => item.sala.id === id) ?? {};
    return sala && endereco && prontidao && { sala, endereco, prontidao };
  }

  /** A trava faz os pedidos simultâneos contarem um de cada vez, já com a reserva do anterior. */
  private async reservar(id: string, projeto: Projeto, usuario: Usuario, panorama: Panorama): Promise<void> {
    const { ativas, total } = this.d.limites;
    const comEstado = new Map(panorama.salas.map(({ sala }) => [sala.id, sala.estado]));
    const existentes = idsDe(panorama);
    await this.d.banco.transacao(async (banco) => {
      await banco.consultar('LOCK TABLE salas IN SHARE ROW EXCLUSIVE MODE');
      const reservadas = (await this.lerIdsAbertos(banco)).filter((aberta) => !existentes.has(aberta));
      const ocupam = [...panorama.ocupantes, ...reservadas];
      // Sem estado: reservada, ou sendo criada ou removida no Incus.
      const emUso = ocupam.filter((ocupa) => ['criando', 'pronta', undefined].includes(comEstado.get(ocupa)));
      if (emUso.length >= ativas || ocupam.length >= total) throw new ErroDeCapacidade();
      await banco.consultar(
        'INSERT INTO salas (id, projeto_id, usuario_id, branch, teto_usd, modelo) VALUES ($1, $2, $3, $4, $5, $6)',
        [id, projeto.id, usuario.id, projeto.branch, projeto.tetoPorSalaUsd, projeto.modelo],
      );
    });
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
    for (const avisar of this.avisos) {
      try {
        avisar(id);
      } catch (erro) {
        console.error('Falha ao avisar do fim da sala %s:', id, erro); // os outros ainda precisam saber
      }
    }
  }

  private async lerIdsAbertos(banco: Banco): Promise<string[]> {
    return (await banco.consultar<{ id: string }>('SELECT id FROM salas WHERE encerrada_em IS NULL')).map(({ id }) => id);
  }

  private lerAbertas(condicao: string, parametros: unknown[]): Promise<Linha[]> {
    return this.d.banco.consultar<Linha>(
      `SELECT salas.id, projeto_id AS "projetoId", projetos.nome AS "projetoNome", projetos.demonstracao,
         projetos.dados_ficticios IS NOT NULL AS "comDadosFicticios", usuario_id AS "donoId", usuarios.nome AS "donoNome",
         salas.branch, salas.commit, criada_em AS "criadaEm", usada_em AS "usadaEm", teto_usd AS "tetoUsd", gasto_usd AS "gastoUsd"
       FROM salas JOIN projetos ON projetos.id = projeto_id JOIN usuarios ON usuarios.id = usuario_id
       WHERE encerrada_em IS NULL AND ${condicao} ORDER BY usada_em DESC, salas.id`,
      parametros,
    );
  }
}

function idsDe({ salas, ocupantes }: Panorama): Set<string> {
  return new Set([...salas.map(({ sala }) => sala.id), ...ocupantes]);
}

function juntar(sala: Sala, linha: Linha): SalaDoUsuario {
  const { projetoId, projetoNome, comDadosFicticios, demonstracao, donoId, donoNome, branch, commit } = linha;
  return {
    ...sala, projetoId, projetoNome, comDadosFicticios, donoId, donoNome, branch,
    commit: commit || sala.commit,
    criadaEm: sala.criadaEm || linha.criadaEm.toISOString(),
    usadaEm: linha.usadaEm.toISOString(),
    tetoUsd: Number(linha.tetoUsd),
    gastoUsd: Number(linha.gastoUsd),
    ...(demonstracao !== null && { demonstracao }),
  };
}

function semLinha(sala: Sala): SalaDoUsuario {
  return {
    ...sala, projetoNome: sala.projetoId || 'projeto desconhecido', donoNome: SEM_DONO, usadaEm: sala.criadaEm,
    tetoUsd: 0, gastoUsd: 0, comDadosFicticios: false,
  };
}
