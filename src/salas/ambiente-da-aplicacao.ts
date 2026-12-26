import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { comPastaTemporaria } from '../pasta-temporaria.js';
import type { Receita } from '../receita.js';
import { paraEnvironmentFile } from './agente.js';
import { USUARIO_DA_SALA, type ClienteIncus } from './incus.js';

/** De `sala`: o systemd o lê ao subir a aplicação, e o shell, antes dos comandos da receita. */
export const AMBIENTE_DA_APLICACAO = '/etc/api-app.env';
// Só o root entra: o arquivo chega com outro dono, e passa a `sala` já com o modo certo.
const PASTA_DE_ENVIO = '/srv/envio-do-ambiente';
const ENVIADO = `${PASTA_DE_ENVIO}/api-app.env`;

/** O segredo cadastrado vale mais que a variável de mesmo nome da receita. */
export function montarAmbienteDaAplicacao({ variaveis }: Pick<Receita, 'variaveis'>, segredos: Record<string, string>): string {
  return paraEnvironmentFile({ HOME: `/home/${USUARIO_DA_SALA.nome}`, ...variaveis, ...segredos });
}

/** Em arquivo, porque os argumentos ficam visíveis no `ps` e nas mensagens de erro. `passo` cerca cada comando. */
export async function enviarAmbienteDaAplicacao(
  incus: ClienteIncus, nome: string, receita: Receita, segredos: Record<string, string>,
  passo: (acao: () => Promise<unknown>) => Promise<unknown> = (acao) => acao(),
): Promise<void> {
  const { nome: usuario } = USUARIO_DA_SALA;
  await passo(() => incus.executarComSucesso(nome, `rm -rf ${PASTA_DE_ENVIO} && install -d -m 700 -o root -g root ${PASTA_DE_ENVIO}`));
  await comPastaTemporaria('api-ambiente-', async (pasta) => {
    const arquivo = join(pasta, 'api-app.env');
    await writeFile(arquivo, montarAmbienteDaAplicacao(receita, segredos), { mode: 0o600 });
    await passo(() => incus.enviarArquivo(nome, arquivo, ENVIADO));
  });
  await passo(() => incus.executarComSucesso(
    nome, `install -m 600 -o ${usuario} -g ${usuario} ${ENVIADO} ${AMBIENTE_DA_APLICACAO} && rm -rf ${PASTA_DE_ENVIO}`,
  ));
}
