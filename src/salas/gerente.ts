import type { RotaDoApoio } from '../../agente/src/rotas.ts';
import type { Projeto } from '../projetos/projetos.js';

// 'desligada': a VM parou, por exemplo com a workstation, e a aplicação não volta com ela. O disco continua inteiro.
export type EstadoDaSala = 'criando' | 'pronta' | 'pausada' | 'desligada' | 'falhou';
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

/** `apoio`: na mesma máquina, as portas que atendem parte dos caminhos. */
export interface Endereco { host: string; porta: number; apoio?: RotaDoApoio[] }

export interface Prontidao { caminho: string; status: number } // o que a aplicação responde quando está no ar

export interface SalaComEndereco { sala: Sala; endereco?: Endereco; prontidao?: Prontidao } // os dois, só em sala 'pronta'

export interface SalaPronta { sala: Sala; endereco: Endereco; prontidao: Prontidao }

/** O que há no Incus, visto numa consulta só. */
export interface Panorama {
  salas: SalaComEndereco[];
  ocupantes: string[];                // ids de tudo o que ocupa a máquina, até do que o Incus ainda cria ou remove
  imagens: string[];                  // os projetos com imagem base pronta
}

/** Cada operação acha o projeto pela configuração da instância. */
export interface GerenteDeSalas {
  criar(projeto: Projeto, id: string): Promise<Sala>; // devolve logo, em 'criando'; a montagem segue em segundo plano
  obter(id: string): Promise<Sala | undefined>;
  listar(): Promise<Sala[]>;
  consultar(): Promise<Panorama>;     // toda sala que existia quando foi chamada está nele, mesmo sem instância ainda
  pausar(id: string): Promise<void>;  // só a 'pronta'
  // Só a 'pausada'. Termina com a aplicação respondendo; se falhar ou desistir, a sala continua pausada.
  retomar(id: string, desistir?: AbortSignal): Promise<SalaPronta>;
  // O que mudou no código, em `destino`. `false` se nada mudou; `undefined` se a sala nunca ficou pronta, ou acabou. A pausada continua pausada, e a desligada,
  // desligada, a não ser que se desista: quem desiste vai destruir a sala.
  guardarAlteracoes(id: string, destino: string, desistir?: AbortSignal): Promise<boolean | undefined>;
  // O que foi publicado nela, num bundle em `destino`; com 'nada', o arquivo fica vazio. No resto, como `guardarAlteracoes`.
  guardarCommits(id: string, destino: string, desistir?: AbortSignal): Promise<'commits' | 'nada' | undefined>;
  // Não lança quando a sala já não existe. Se passar do limite, ou falhar, ela continua listada e pode-se repetir.
  destruir(id: string, limiteMs?: number): Promise<void>;
  endereco(id: string): Promise<Endereco | undefined>; // só para sala 'pronta'
  arrumar(): Promise<void>;           // para de novo a VM da pausada, ou da desligada, que ficou ligada
  aguardarParada(id: string): Promise<void>; // da VM que `arrumar` estiver parando; até lá, nada mexe nela
  recuperar(): Promise<void>;         // na subida da plataforma; se falhar, a próxima consulta que der certo a refaz
}
