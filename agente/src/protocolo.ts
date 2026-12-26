// Contrato entre o serviço do agente (na VM da sala) e a plataforma, que importa só os tipos.

export type Situacao = 'concluido' | 'interrompido' | 'falhou' | 'teto';
export type Atividade = 'pensando' | 'alterando' | 'publicando' | 'conferindo' | 'desfazendo' | 'voltando';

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

export interface Tecnologia { nome: string; versao?: string }
export interface AnotacaoDeProduto { assunto: string; texto: string }
export interface AnotacaoTecnica {
  tipo: 'como-rodar' | 'problema' | 'dica';
  tecnologias: Tecnologia[];
  assunto: string;
  funcionou: string;
  naoFuncionou?: string;
}
type SobreAlgo = ({ sobre: 'produto' } & AnotacaoDeProduto) | ({ sobre: 'tecnico' } & AnotacaoTecnica);

/** O que o agente aprendeu nesta VM. `n`: a posição dela no arquivo daqui, a partir de 1. */
export type Anotacao = { n: number } & SobreAlgo;

/** O que já se sabia quando a VM foi criada. `detalhe`: o que dela vai nas instruções; o resto, só ao consultar. */
export type Conhecida = SobreAlgo & {
  detalhe: 'inteira' | 'assunto' | 'busca';
  mudou?: { arquivos: string[]; total: number } | 'nao-se-sabe'; // no projeto, desde a anotação; falta se nada mudou
  outraVersao?: true; // é de uma versão da tecnologia que o projeto não usa
};

/** O conteúdo do conhecimento.json, que a plataforma manda ao criar a VM. */
export interface EntregaDeConhecimento { anotacoes: Conhecida[] }
