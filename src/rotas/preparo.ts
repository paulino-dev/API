import { ErroDePreparo } from '../preparo/preparos.js';
import type { Tratar } from './administracao.js';

/** Fazem parte das da administração. A situação de cada preparo vai na lista dos projetos. */
export const ROTAS_DO_PREPARO: Record<string, Record<string, Tratar>> = {
  'projetos/:projeto/preparo': {
    async POST({ preparos, salas }, { ids: [id], dados: { tipo = 'completo' } }) {
      if (tipo !== 'completo' && tipo !== 'estudo') throw new ErroDePreparo('O tipo do preparo precisa ser "completo" ou "estudo".', 400, 'tipo');
      if (tipo === 'estudo') {
        const prontas = await salas.imagensProntas(); // sem o Incus, quem diz é o próprio preparo, quando chegar a vez
        if (prontas && !prontas.includes(id!)) throw new ErroDePreparo('Este projeto ainda não tem uma imagem para estudar. Prepare-o primeiro.', 409);
      }
      return { status: 202, dados: await preparos.pedir(id!, tipo) };
    },
  },
  'projetos/:projeto/preparo/resposta': {
    async POST({ preparos }, { ids: [id], dados: { texto } }) {
      await preparos.responder(id!, texto as string); // confere o tipo
    },
  },
  'projetos/:projeto/preparo/cancelar': {
    async POST({ preparos }, { ids: [id] }) {
      await preparos.cancelar(id!);
    },
  },
};
