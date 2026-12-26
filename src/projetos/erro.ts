import type { DadosDoProjeto } from './projetos.js';

/** Dados que quem cadastra precisa corrigir. A mensagem pode ir para a tela, ao lado do `campo`, quando há um. */
export class ErroDeProjeto extends Error {
  constructor(mensagem: string, readonly campo?: keyof DadosDoProjeto) {
    super(mensagem);
  }
}
