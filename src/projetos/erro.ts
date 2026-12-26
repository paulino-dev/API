import type { DadosDoProjeto } from './projetos.js';

type Campo = keyof DadosDoProjeto;

/**
 * Dados que quem cadastra precisa corrigir. A mensagem pode ir para a tela, ao lado do `campo`, quando há um. `problemas`:
 * todos, se forem vários; o primeiro é o da mensagem.
 */
export class ErroDeProjeto extends Error {
  constructor(mensagem: string, readonly campo?: Campo, readonly problemas?: { campo: Campo; erro: string }[]) {
    super(mensagem);
  }
}

/** Um segredo de teste guardado não pôde ser decifrado: não se sabe o que procurar no que sai da sala. */
export class ErroDeSegredoIlegivel extends ErroDeProjeto {}
