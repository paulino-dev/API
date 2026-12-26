import { access } from 'node:fs/promises';
import { USUARIO_DA_SALA, type ClienteIncus } from './incus.js';

export const DADOS_NA_VM = '/srv/dados-ficticios.sql';
// Só o root entra: o arquivo chega com outro dono, e passa a `sala` já com o modo certo.
const PASTA_DE_ENVIO = '/srv/envio-de-dados';

export async function exigirDadosFicticios(script: string | undefined): Promise<void> {
  if (!script) return;
  await access(script).catch(() => {
    throw new Error(`O arquivo de dados fictícios do projeto não existe ou não pode ser lido: ${script}`);
  });
}

/** `passo` cerca cada comando. */
export async function enviarDadosFicticios(
  incus: ClienteIncus, nome: string, script: string, passo: (acao: () => Promise<unknown>) => Promise<unknown> = (acao) => acao(),
): Promise<void> {
  const { nome: usuario } = USUARIO_DA_SALA;
  const enviado = `${PASTA_DE_ENVIO}/dados-ficticios.sql`;
  await passo(() => incus.executarComSucesso(nome, `rm -rf ${PASTA_DE_ENVIO} && install -d -m 700 -o root -g root ${PASTA_DE_ENVIO}`));
  await passo(() => incus.enviarArquivo(nome, script, enviado));
  await passo(() =>
    incus.executarComSucesso(nome, `install -m 600 -o ${usuario} -g ${usuario} ${enviado} ${DADOS_NA_VM} && rm -rf ${PASTA_DE_ENVIO}`));
}
