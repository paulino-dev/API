/** Um processo de apoio que atende caminhos da aplicação, como "/api". */
export interface RotaDoApoio { porta: number; caminhos: string[] }

/**
 * O caminho de uma página da aplicação, que o agente informa. O navegador ignora tabulações e lê `\` como `/`: "//fora.com" e
 * "/\fora.com" sairiam dela.
 */
export const eCaminhoDaAplicacao = (caminho: string) => /^\/(?![/\\])\S*$/.test(caminho);

/** A porta que atende `endereco`, que pode ter consulta: a do caminho mais longo que o contém, ou a de entrada. */
export function portaDe(endereco: string, entrada: number, apoio: RotaDoApoio[] = []): number {
  const pedido = endereco.replace(/[?#].*$/s, '');
  let [porta, tamanho] = [entrada, 0];
  for (const rota of apoio) {
    for (const caminho of rota.caminhos) {
      const serve = pedido === caminho || pedido.startsWith(`${caminho}/`);
      if (serve && caminho.length > tamanho) [porta, tamanho] = [rota.porta, caminho.length];
    }
  }
  return porta;
}
