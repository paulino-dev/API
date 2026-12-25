/** `definitivo`: tentar de novo não adianta enquanto o conteúdo ou a configuração não mudar. */
export class ErroDeEnvio extends Error {
  /** A causa é para o registro; a mensagem, para a tela. */
  constructor(mensagem: string, readonly definitivo: boolean, causa?: string) {
    super(mensagem, causa ? { cause: causa } : undefined);
    this.name = 'ErroDeEnvio';
  }
}

export const LIMITE_EM_BYTES = 50 * 1024 * 1024; // do bundle e de cada arquivo que sai dele

export const grandeDemais = (causa?: string) =>
  new ErroDeEnvio('As alterações da sala são grandes demais para enviar: o limite é de 50 MB.', true, causa);
