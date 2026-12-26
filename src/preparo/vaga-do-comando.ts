import type { Banco } from '../banco/banco.js';
import { lerInstancia, vagaDoPreparo } from '../salas/configuracao-da-sala.js';
import { ocupanteDoPreparo } from '../salas/gerente-incus.js';
import type { ClienteIncus } from '../salas/incus.js';
import type { Limites } from '../salas/salas.js';

/**
 * Para o `npm run imagem-base`, que é outro processo: lança se não houver vaga entre as das salas, ou se outro projeto estiver
 * sendo preparado. Só confere, sem reservar: a plataforma passa a contar a VM assim que ela existe, e uma sala aberta nesse
 * instante ainda pode passar do limite por uma.
 */
export async function exigirVaga({ banco, incus, limites, projetoId }: { banco: Banco; incus: ClienteIncus; limites: Limites; projetoId: string }): Promise<void> {
  const preparos = (await banco.consultar<{ projetoId: string }>(
    `SELECT projeto_id AS "projetoId" FROM preparos WHERE estado IN ('explorando', 'provando', 'estudando')`,
  )).map((linha) => linha.projetoId);
  if (preparos.includes(projetoId)) throw new Error('A plataforma está preparando este projeto. Espere terminar ou cancele o preparo em Administração.');
  const instancias = await incus.listar();
  const minha = vagaDoPreparo(projetoId); // o que sobrou dele sai antes de começar
  const outros = new Set([...instancias.flatMap((item) => ocupanteDoPreparo(item) ?? []), ...preparos.map(vagaDoPreparo)].filter((vaga) => vaga !== minha));
  if (outros.size > 0) throw new Error('Outro projeto está sendo preparado. É um por vez: espere ele terminar.');
  const salas = instancias.flatMap((item) => lerInstancia(item) ?? []);
  const ativas = salas.filter(({ sala }) => !sala || sala.estado === 'criando' || sala.estado === 'pronta');
  if (ativas.length < limites.ativas && salas.length < limites.total) return;
  throw new Error(`Não há vaga: ${ativas.length} de ${limites.ativas} salas ativas e ${salas.length} de ${limites.total} no total. Espere uma ser pausada, ou encerre uma.`);
}
