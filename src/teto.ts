/** O maior teto de gasto de uma sala: um zero a mais, ou um valor sem sentido, não pode deixá-la gastar sem limite. */
export const TETO_MAXIMO_USD = 1000;

/** Vai para a tela, que só envia um número quando o texto digitado é um valor claro. */
export const TETO_INVALIDO = `Informe um valor em dólares maior que zero e até ${TETO_MAXIMO_USD}, escrito como 1000 ou 12,50.`;

export function eTetoValido(valor: unknown): valor is number {
  return typeof valor === 'number' && valor > 0 && valor <= TETO_MAXIMO_USD; // NaN também não passa
}
