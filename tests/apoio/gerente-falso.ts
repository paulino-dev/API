import type { Projeto } from '../../src/projetos/projetos.js';
import type { Endereco, EstadoDaSala, GerenteDeSalas, Panorama, Prontidao, Sala, SalaPronta } from '../../src/salas/gerente.js';

export const PRONTIDAO: Prontidao = { caminho: '/conta/entrar', status: 200 };

export function novaSala(campos: Partial<Sala> = {}): Sala {
  return {
    id: '0a1b2c3d', projetoId: 'demo', branch: 'main', commit: 'abc', estado: 'pronta',
    criadaEm: '2026-12-24T12:00:00.000Z', temposMs: {}, ...campos,
  };
}

/** Um Incus sem Incus: as salas são as da lista, e as prontas respondem em `destino`, ou no endereço de cada uma. */
export class GerenteFalso implements GerenteDeSalas {
  consultas = 0;
  criadas: { id: string; projetoId: string }[] = [];
  destruidas: string[] = [];
  pausadas: string[] = [];
  retomadas: string[] = [];
  arrumacoes = 0;
  guardadas: { id: string; destino: string }[] = [];
  ocupantesSemSala: string[] = [];
  imagens = ['demo'];
  destinos: Record<string, Endereco> = {};
  constructor(public salas: Sala[] = [], public destino?: Endereco) {}

  async criar(projeto: Projeto, id: string): Promise<Sala> {
    this.criadas.push({ id, projetoId: projeto.id });
    const sala = novaSala({ id, projetoId: projeto.id, branch: projeto.branch, commit: '', estado: 'criando', etapa: 'vm' });
    this.salas = [...this.salas, sala];
    return sala;
  }
  async obter(id: string) { return this.salas.find((sala) => sala.id === id); }
  async listar() { return this.salas; }
  async pausar(id: string) {
    this.exigir(id, 'pronta');
    this.mudar(id, 'pausada');
    this.pausadas.push(id);
  }
  async retomar(id: string, _desistir?: AbortSignal): Promise<SalaPronta> {
    this.exigir(id, 'pausada');
    this.mudar(id, 'pronta');
    this.retomadas.push(id);
    const { sala, endereco, prontidao } = this.panorama(this.salas).salas.find((item) => item.sala.id === id)!;
    return { sala, endereco: endereco!, prontidao: prontidao! };
  }
  async guardarAlteracoes(id: string, destino: string, _desistir?: AbortSignal): Promise<boolean | undefined> {
    if (!['pronta', 'pausada', 'desligada'].includes(this.salas.find((sala) => sala.id === id)?.estado ?? '')) return undefined;
    this.guardadas.push({ id, destino });
    return true;
  }
  commitsGuardados: { id: string; destino: string }[] = [];
  async guardarCommits(id: string, destino: string, _desistir?: AbortSignal): Promise<'commits' | 'nada' | undefined> {
    if (!['pronta', 'pausada', 'desligada'].includes(this.salas.find((sala) => sala.id === id)?.estado ?? '')) return undefined;
    this.commitsGuardados.push({ id, destino });
    return 'commits';
  }
  mudar(id: string, estado: EstadoDaSala) {
    this.salas = this.salas.map((sala) => (sala.id === id ? { ...sala, estado } : sala));
  }
  private exigir(id: string, estado: EstadoDaSala) {
    const atual = this.salas.find((sala) => sala.id === id)?.estado;
    if (atual !== estado) throw new Error(`A sala ${id} está ${atual ?? 'encerrada'}, e não ${estado}.`);
  }
  async destruir(id: string, _limiteMs?: number) {
    this.destruidas.push(id);
    this.salas = this.salas.filter((sala) => sala.id !== id);
  }
  async consultar(): Promise<Panorama> {
    this.consultas++;
    return this.panorama(await this.listar());
  }
  panorama(salas: Sala[]): Panorama {
    return {
      salas: salas.map((sala) => {
        const endereco = sala.estado === 'pronta' ? this.destinos[sala.id] ?? this.destino : undefined;
        return { sala, ...(endereco && { endereco, prontidao: PRONTIDAO }) };
      }),
      ocupantes: [...salas.map(({ id }) => id), ...this.ocupantesSemSala],
      imagens: this.imagens,
    };
  }
  async endereco(id: string) {
    return (await this.consultar()).salas.find(({ sala }) => sala.id === id)?.endereco;
  }
  async arrumar() { this.arrumacoes++; }
  async aguardarParada(_id: string) {}
  async recuperar() {}
}
