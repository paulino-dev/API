// Contrato entre o serviço do agente (na VM da sala) e a plataforma, que importa só os tipos.

export type Situacao = 'concluido' | 'interrompido' | 'falhou' | 'teto';
export type Atividade = 'pensando' | 'alterando' | 'publicando' | 'conferindo' | 'desfazendo' | 'voltando';

/** O que fica no histórico: `n` é crescente e diz de onde retomar depois de uma queda. */
export type EventoGuardado = { n: number; quando: string } & (
  | { tipo: 'pedido'; texto: string; autor?: string } // `autor`: quem o escreveu, se não foi quem abriu a sala
  | { tipo: 'resposta'; texto: string }
  | { tipo: 'publicada' }
  | { tipo: 'desfeita' }
  | { tipo: 'fim'; situacao: Situacao; aviso?: string; custoUsd: number; custoDaSalaUsd: number; duracaoMs: number }
);

/** Só interessa a quem está olhando agora. */
export type EventoPassageiro =
  | { tipo: 'parcial'; texto: string }
  | { tipo: 'atividade'; atividade: Atividade }
  | { tipo: 'entrar'; perfil: string } // a tela entra na aplicação com o usuário de demonstração desse perfil
  | { tipo: 'pontos' }; // há operação nova em GET /pontos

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

export interface TelaDaMudanca { caminho: string; largura: 'computador' | 'celular'; antes: boolean; depois: boolean } // se há imagem

/** Uma solicitação combinada na sala, que o cliente revisa e envia. */
export interface ConteudoDoPonto {
  titulo: string;
  descricao: string;
  frase: string; // um trecho do que se pediu na sala, como foi escrito
  fraseDe?: string; // quem a escreveu, se não foi quem abriu a sala
  mudancas: number[];
  tela?: string;
  simulado?: string;
  reve?: number; // o número do ponto que ele revê
}

/**
 * O que aconteceu na VM com as mudanças e os pontos. `n`: a posição no arquivo daqui, a partir de 1. Em `alterar`, só vem o que
 * mudou, e um texto vazio em `tela`, `simulado` ou `fraseDe` apaga o que havia.
 */
export type OperacaoDePonto = { n: number } & (
  | { tipo: 'mudanca'; numero: number; commit: string; resumo: string; pedido: string; pedidoDe?: string; telas: TelaDaMudanca[] }
  | { tipo: 'desfeita'; commit: string }
  | { tipo: 'registrar'; numero: number; conteudo: ConteudoDoPonto }
  | { tipo: 'alterar'; numero: number; conteudo: Partial<Omit<ConteudoDoPonto, 'reve'>> }
  | { tipo: 'remover'; numero: number }
);

export type SituacaoDoPonto = 'rascunho' | 'na-fila' | 'enviado' | 'impossivel';
export interface PontoParaAgente extends ConteudoDoPonto { numero: number; situacao: SituacaoDoPonto }

/** Vai com cada pedido: a lista como está na plataforma, e o número do próximo ponto. */
export interface PontosDoPedido { lista: PontoParaAgente[]; proximo: number }
