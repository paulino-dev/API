import type { Banco } from '../banco/banco.js';
import { lerInstancia, vagaDoPreparo } from '../salas/configuracao-da-sala.js';
import { ocupanteDoPreparo } from '../salas/gerente-incus.js';
import type { ClienteIncus } from '../salas/incus.js';
import type { Limites } from '../salas/salas.js';
import type { Trocas } from './troca.js';

interface OQueConferir {
  banco: Banco;
  incus: ClienteIncus;
  trocas: Pick<Trocas, 'emAndamento'>;
  limites: Limites;
  projetoId: string;
}

/**
 * Para o `npm run imagem-base`, que é outro processo, já com a vez do projeto (`naVez`): lança se outra imagem ou outro
 * projeto estiver sendo preparado, ou se não houver vaga entre as das salas. Quem começa depois, na plataforma, vê a vez
 * presa e espera. A vaga só é conferida: uma sala aberta nesse instante ainda pode passar do limite por uma.
 */
export async function exigirVaga({ banco, incus, trocas, limites, projetoId }: OQueConferir): Promise<void> {
  const preparos = await banco.transacao(async (dentro) => {
    // A da reserva de vaga: um preparo que esteja começando agora termina de se gravar antes.
    await dentro.consultar('LOCK TABLE salas IN SHARE ROW EXCLUSIVE MODE');
    const linhas = await dentro.consultar<{ projetoId: string }>(
      `SELECT projeto_id AS "projetoId" FROM preparos WHERE estado IN ('explorando', 'provando', 'estudando')`,
    );
    return linhas.map((linha) => linha.projetoId);
  });
  if (preparos.includes(projetoId)) throw new Error('A plataforma está preparando este projeto. Espere terminar ou cancele o preparo em Administração.');
  if (preparos.length > 0 || (await trocas.emAndamento(banco)).length > 0) throw new Error('Outro projeto está sendo preparado. É um por vez: espere ele terminar.');
  const instancias = await incus.listar();
  const sobras = new Set(instancias.flatMap((item) => ocupanteDoPreparo(item) ?? []));
  sobras.delete(vagaDoPreparo(projetoId)); // a dele sai antes de começar
  const salas = instancias.flatMap((item) => lerInstancia(item) ?? []);
  const ativas = salas.filter(({ sala }) => !sala || sala.estado === 'criando' || sala.estado === 'pronta').length + sobras.size;
  const total = salas.length + sobras.size;
  if (ativas < limites.ativas && total < limites.total) return;
  throw new Error(`Não há vaga: ${ativas} de ${limites.ativas} salas ativas e ${total} de ${limites.total} no total. Espere uma ser pausada, ou encerre uma.`);
}
