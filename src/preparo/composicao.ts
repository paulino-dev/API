import { PORTA_DO_AGENTE } from '../../agente/src/servidor.ts';
import type { Banco } from '../banco/banco.js';
import { criarTravas } from '../banco/travas.js';
import { executarProcesso } from '../comando.js';
import type { Projeto, Projetos } from '../projetos/projetos.js';
import { verificarProntidao } from '../prontidao.js';
import { empacotarAgente } from '../salas/agente.js';
import { obterCodigo, type CodigoObtido } from '../salas/codigo.js';
import type { ClienteIncus } from '../salas/incus.js';
import { ClienteDaProva } from './cliente-da-prova.js';
import type { DependenciasDaProva } from './prova.js';
import { Trocas } from './troca.js';

const ESPERA_DO_CODIGO_MS = 30 * 60_000;

/** O que a plataforma e o `npm run imagem-base` montam igual, para um respeitar o que o outro está fazendo. */
export function montarPreparo({ banco, projetos, incus, pastaDeDados }: {
  banco: Banco; projetos: Projetos; incus: ClienteIncus; pastaDeDados: string;
}): { trocas: Trocas; obterCodigo: (projeto: Projeto) => Promise<CodigoObtido>; prova: DependenciasDaProva } {
  const travas = criarTravas(banco);
  // O cache do repositório é um só. A chave é lida só na hora do uso: uma trocada no cadastro já vale para a próxima vez.
  const obter = (projeto: Projeto) => travas.comTrava(`codigo:${projeto.id}`, { esperaMs: ESPERA_DO_CODIGO_MS }, async () =>
    obterCodigo(executarProcesso, projeto, (await projetos.chaves(projeto.id, projeto.repositorio)).github, pastaDeDados));
  return {
    trocas: new Trocas({ incus, travas, projetos }),
    obterCodigo: obter,
    prova: {
      incus,
      obterCodigo: obter,
      empacotarAgente: (destino) => empacotarAgente(executarProcesso, destino),
      segredosDeTeste: (projetoId) => projetos.segredosDeTeste(projetoId),
      verificarProntidao,
      conferirReceita: (projetoId, receita) => projetos.conferirReceita(projetoId, receita),
      servico: (host, token, ocultar) => new ClienteDaProva({ host, porta: PORTA_DO_AGENTE }, token, {}, undefined, ocultar),
    },
  };
}
