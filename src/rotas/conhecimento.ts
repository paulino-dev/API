import { lerConsulta } from '../chat/rotas.js';
import { ErroDeConhecimento } from '../conhecimento/conhecimento.js';
import type { Tratar } from './administracao.js';

/** Fazem parte das da administração. A `revisao` é a que a pessoa leu: a decisão dela não vale para um texto mais novo. */
export const ROTAS_DO_CONHECIMENTO: Record<string, Record<string, Tratar>> = {
  conhecimento: {
    async GET({ conhecimento, projetos }, { req }) {
      const consulta = lerConsulta(req);
      const filtro = {
        projetoId: consulta.get('projeto')?.replaceAll('\0', '?') || undefined, // o banco recusaria o caractere
        tecnologia: consulta.get('tecnologia') || undefined,
        produtos: lerQuantas(consulta.get('produtos')), tecnicas: lerQuantas(consulta.get('tecnicas')),
      };
      const [lista, todos] = await Promise.all([conhecimento.listar(filtro), projetos.listar()]);
      return { dados: { ...lista, projetos: todos.map(({ id, nome }) => ({ id, nome })) } };
    },
  },
  'conhecimento/:anotacao': {
    async PATCH({ conhecimento }, { ids: [id], dados: { revisao, ...dados } }) {
      await conhecimento.corrigir(id!, dados, exigirRevisao(revisao));
    },
    async DELETE({ conhecimento }, { ids: [id] }) {
      await conhecimento.apagar(id!);
    },
  },
  'conhecimento/:anotacao/liberar': {
    async POST({ conhecimento }, { ids: [id], dados: { revisao } }) {
      await conhecimento.liberar(id!, exigirRevisao(revisao));
    },
  },
  'conhecimento/:anotacao/proposta': {
    async POST({ conhecimento }, { ids: [id], dados: { aceitar, revisao } }) {
      if (typeof aceitar !== 'boolean') throw new ErroDeConhecimento('Informe se a proposta foi aceita.');
      await conhecimento.responderProposta(id!, aceitar, exigirRevisao(revisao));
    },
  },
};

function lerQuantas(valor: string | null): number | undefined {
  if (valor === null) return undefined;
  if (!/^[1-9]\d{0,5}$/.test(valor)) throw new ErroDeConhecimento('Informe quantas anotações trazer, a partir de 1.');
  return Number(valor);
}

function exigirRevisao(revisao: unknown): number {
  if (!Number.isSafeInteger(revisao)) throw new ErroDeConhecimento('Informe a revisão da anotação que você leu.');
  return revisao as number;
}
