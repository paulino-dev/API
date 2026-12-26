import type { Banco } from '../../src/banco/banco.js';
import { Preparos, type DependenciasDosPreparos } from '../../src/preparo/preparos.js';
import type { Projetos } from '../../src/projetos/projetos.js';

/** Os preparos de verdade, com a fila parada: o que for pedido fica no banco, e nada é feito. */
export function preparosParados(banco: Banco, projetos: Projetos): Preparos {
  const proibido = () => { throw new Error('A fila está parada.'); };
  const portao = { manter: proibido, parar: () => {}, fecharConta: proibido };
  return new Preparos({
    banco, projetos, portao, limites: { tetoUsd: 10, horas: 2 }, conhecimento: { receber: proibido }, provar: proibido, reservarVaga: proibido, cliente: proibido,
    trocas: { naVez: proibido, trocar: proibido, emAndamento: proibido },
    vm: { criar: proibido, criarDaImagem: proibido, ligar: proibido, desligar: proibido, remover: proibido, listar: proibido },
  } satisfies DependenciasDosPreparos);
}
