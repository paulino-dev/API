import { createHash, randomBytes } from 'node:crypto';
import type { Banco } from '../banco/banco.js';
import { COLUNAS_DO_USUARIO, type Usuario } from './usuarios.js';

export const COOKIE_DA_SESSAO = 'plataforma_sessao';

const VALIDADE = `interval '7 days'`;
const INTERVALO_DA_RENOVACAO = `interval '1 hour'`; // no máximo uma gravação a cada um

export interface Sessao { usuario: Usuario; salaAtiva?: string }

/** Os prazos são contados pelo relógio do banco. Lá só fica o resumo: quem o lê não consegue entrar com ele. */
export class Sessoes {
  private readonly avisos = new Map<string, Set<() => void>>(); // por resumo do token

  constructor(private readonly banco: Banco) {}

  /**
   * Devolve o token, que só o cookie guarda, ou `undefined` se a senha conferida no login já não é a do usuário, ou se
   * ele foi desativado enquanto isso.
   */
  async abrir(usuarioId: string, resumoDaSenha: string): Promise<string | undefined> {
    const token = randomBytes(32).toString('base64url');
    await this.banco.consultar('DELETE FROM sessoes WHERE vence_em <= now()');
    // FOR SHARE espera uma alteração do usuário em andamento e vê o resultado dela.
    const abertas = await this.banco.consultar(
      `INSERT INTO sessoes (resumo_do_token, usuario_id, vence_em)
       SELECT $1, id, now() + ${VALIDADE} FROM usuarios WHERE id = $2 AND resumo_da_senha = $3 AND ativo FOR SHARE
       RETURNING usuario_id`,
      [resumir(token), usuarioId, resumoDaSenha],
    );
    return abertas.length > 0 ? token : undefined;
  }

  async obter(token: string): Promise<Sessao | undefined> {
    const resumo = resumir(token);
    const [linha] = await this.banco.consultar<Usuario & { sala_ativa: string | null; renovar: boolean }>(
      `SELECT ${COLUNAS_DO_USUARIO}, sala_ativa, vence_em < now() + ${VALIDADE} - ${INTERVALO_DA_RENOVACAO} AS renovar
       FROM sessoes JOIN usuarios ON usuarios.id = usuario_id
       WHERE resumo_do_token = $1 AND vence_em > now() AND usuarios.ativo`,
      [resumo],
    );
    if (!linha) return undefined;
    const { sala_ativa: salaAtiva, renovar, ...usuario } = linha;
    if (renovar) {
      // A condição se repete porque vários pedidos chegam juntos: só o primeiro grava.
      await this.banco.consultar(
        `UPDATE sessoes SET vence_em = now() + ${VALIDADE}
         WHERE resumo_do_token = $1 AND vence_em < now() + ${VALIDADE} - ${INTERVALO_DA_RENOVACAO}`,
        [resumo],
      );
    }
    return { usuario, ...(salaAtiva !== null && { salaAtiva }) };
  }

  async ativarSala(token: string, salaId: string): Promise<void> {
    await this.banco.consultar('UPDATE sessoes SET sala_ativa = $2 WHERE resumo_do_token = $1', [resumir(token), salaId]);
  }

  /** Só se ainda for a ativa: a sessão pode ter entrado em outra. */
  async deixarSala(token: string, salaId: string): Promise<void> {
    await this.banco.consultar('UPDATE sessoes SET sala_ativa = NULL WHERE resumo_do_token = $1 AND sala_ativa = $2', [
      resumir(token), salaId,
    ]);
  }

  async encerrar(token: string): Promise<void> {
    const resumo = resumir(token);
    await this.banco.consultar('DELETE FROM sessoes WHERE resumo_do_token = $1', [resumo]);
    this.avisar(resumo);
  }

  /** Dentro da transação de quem altera o usuário. Só depois de confirmada é que se chama o que ela devolve. */
  async derrubarDoUsuario(usuarioId: string, banco: Banco): Promise<() => void> {
    const derrubadas = await banco.consultar<{ resumo: string }>(
      'DELETE FROM sessoes WHERE usuario_id = $1 RETURNING resumo_do_token AS resumo', [usuarioId],
    );
    return () => {
      for (const { resumo } of derrubadas) this.avisar(resumo);
    };
  }

  /**
   * Para o que fica aberto além de um pedido, como o WebSocket. Peça o aviso antes de `obter`: a sessão que cair entre
   * os dois não avisaria ninguém. Devolve como desistir dele.
   */
  aoCair(token: string, avisar: () => void): () => void {
    const resumo = resumir(token);
    const daSessao = this.avisos.get(resumo) ?? new Set();
    const aviso = () => avisar(); // um por chamada, mesmo que a função se repita
    this.avisos.set(resumo, daSessao.add(aviso));
    return () => {
      daSessao.delete(aviso);
      if (daSessao.size === 0 && this.avisos.get(resumo) === daSessao) this.avisos.delete(resumo);
    };
  }

  private avisar(resumo: string): void {
    const daSessao = this.avisos.get(resumo);
    this.avisos.delete(resumo);
    for (const aviso of daSessao ?? []) {
      try {
        aviso();
      } catch (erro) {
        console.error('Falha ao encerrar o que a sessão mantinha aberto:', erro); // os outros ainda precisam saber
      }
    }
  }
}

function resumir(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}
