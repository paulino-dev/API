export type EstadoDaSala = 'criando' | 'pronta' | 'pausada' | 'falhou';
export type EtapaDaCriacao = 'vm' | 'codigo' | 'servicos' | 'aplicacao' | 'dados' | 'agente';

export interface Sala {
  id: string;
  projetoId: string;
  branch: string;
  commit: string;                     // vazio até o código ser obtido
  estado: EstadoDaSala;
  etapa?: EtapaDaCriacao;             // a corrente em 'criando'; em 'falhou', a que falhou
  motivoDaFalha?: string;
  criadaEm: string;                   // ISO 8601; vazio se a criação foi interrompida antes de gravá-lo
  temposMs: Partial<Record<EtapaDaCriacao, number>>;
}

export interface Endereco { host: string; porta: number }

export interface SalaComEndereco { sala: Sala; endereco?: Endereco } // endereço só em sala 'pronta'

export interface GerenteDeSalas {
  criar(): Promise<Sala>;             // devolve logo, em 'criando'; a montagem segue em segundo plano
  obter(id: string): Promise<Sala | undefined>;
  listar(): Promise<Sala[]>;
  listarComEndereco(): Promise<SalaComEndereco[]>; // numa consulta só
  pausar(id: string): Promise<void>;
  retomar(id: string): Promise<void>;
  destruir(id: string): Promise<void>; // não lança quando a sala já não existe
  endereco(id: string): Promise<Endereco | undefined>; // só para sala 'pronta'
  recuperar(): Promise<void>;         // na subida da plataforma
}

export class ErroDeSalaExistente extends Error {
  constructor(mensagem = 'Já existe uma sala aberta para este projeto.') {
    super(mensagem);
    this.name = 'ErroDeSalaExistente';
  }
}
