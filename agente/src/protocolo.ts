// Contrato entre o serviço do agente (na VM da sala) e a plataforma, que importa só os tipos.

export type Situacao = 'concluido' | 'interrompido' | 'falhou' | 'teto';
export type Atividade = 'pensando' | 'alterando' | 'publicando' | 'conferindo' | 'desfazendo';

/** O que fica no histórico: `n` é crescente e diz de onde retomar depois de uma queda. */
export type EventoGuardado = { n: number; quando: string } & (
  | { tipo: 'pedido'; texto: string }
  | { tipo: 'resposta'; texto: string }
  | { tipo: 'publicada' }
  | { tipo: 'desfeita' }
  | { tipo: 'fim'; situacao: Situacao; aviso?: string; custoUsd: number; custoDaSalaUsd: number; duracaoMs: number }
);

/** Só interessa a quem está olhando agora. */
export type EventoPassageiro =
  | { tipo: 'parcial'; texto: string }
  | { tipo: 'atividade'; atividade: Atividade }
  | { tipo: 'entrar'; perfil: string }; // a tela entra na aplicação com o usuário de demonstração desse perfil

export type Evento = EventoGuardado | EventoPassageiro;
