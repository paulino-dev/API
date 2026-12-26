import type { Banco } from '../banco/banco.js';
import type { ClienteDoAgente } from '../chat/cliente-do-agente.js';
import { BuscaNaSala, registrarMotivos, type OpcoesDaBusca } from '../salas/busca-na-sala.js';
import type { Conhecimento } from './conhecimento.js';

type Cliente = Pick<ClienteDoAgente, 'anotacoes'>;

export interface DependenciasDaBusca extends OpcoesDaBusca<Cliente> {
  banco: Banco;
  conhecimento: Pick<Conhecimento, 'receber'>;
}

/** Traz para o banco o que os agentes anotaram nas salas. */
export class BuscaDeAnotacoes extends BuscaNaSala<Cliente> {
  constructor(private readonly d: DependenciasDaBusca) {
    super(d, {
      falhou: 'As anotações da sala %s não puderam ser buscadas: %s',
      perdeu: 'Sala %s: a última busca de anotações falhou, e não há mais ligação com o agente: pode haver anotações perdidas.',
      atrasou: 'As últimas anotações da sala %s não chegaram em %d s.',
    });
  }

  protected async trazerParte(salaId: string, cliente: Cliente, desistir: AbortSignal): Promise<boolean> {
    const [sala] = await this.d.banco.consultar<{ projetoId: string; branch: string; commit: string; ultima: number }>(
      'SELECT projeto_id AS "projetoId", branch, commit, ultima_anotacao AS ultima FROM salas WHERE id = $1', [salaId],
    );
    if (!sala) return false;
    const { ultima, ...origem } = sala;
    const anotacoes = await cliente.anotacoes(ultima, desistir);
    if (anotacoes.length === 0) return false;
    desistir.throwIfAborted();
    const { recusadas } = await this.d.conhecimento.receber({ ...origem, salaId }, anotacoes);
    registrarMotivos(salaId, 'anotações recusadas', recusadas);
    return true;
  }
}
