import { writeFile } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { comPastaTemporaria } from '../pasta-temporaria.js';
import type { Receita } from '../receita.js';
import { paraEnvironmentFile } from './agente.js';
import { USUARIO_DA_SALA, type ClienteIncus } from './incus.js';

/** De `sala`: o systemd o lê ao subir a aplicação, e o shell, antes dos comandos da receita. */
export const AMBIENTE_DA_APLICACAO = '/etc/api-app.env';
/** O mesmo, com as senhas de demonstração: só para os comandos da montagem, e sai da VM depois deles. */
const AMBIENTE_DA_MONTAGEM = '/etc/api-montagem.env';
// Só o root entra: os arquivos chegam com outro dono, e passam a `sala` já com o modo certo.
const PASTA_DE_ENVIO = '/srv/envio-do-ambiente';

/** O segredo cadastrado vale mais que a variável de mesmo nome da receita. */
export function montarAmbienteDaAplicacao({ variaveis }: Pick<Receita, 'variaveis'>, segredos: Record<string, string>): string {
  return paraEnvironmentFile({ HOME: `/home/${USUARIO_DA_SALA.nome}`, ...variaveis, ...segredos });
}

/** De onde os comandos da montagem leem o ambiente. */
export function ambienteDaMontagem(senhas: string[]): string {
  return senhas.length > 0 ? AMBIENTE_DA_MONTAGEM : AMBIENTE_DA_APLICACAO;
}

export const REMOCAO_DO_AMBIENTE_DA_MONTAGEM = `rm -f ${AMBIENTE_DA_MONTAGEM}`;

/**
 * Em arquivo, porque os argumentos ficam visíveis no `ps` e nas mensagens de erro. `senhas`: as de demonstração, na ordem
 * dos usuários; a aplicação não as recebe. `passo` cerca cada comando.
 */
export async function enviarAmbienteDaAplicacao(
  incus: ClienteIncus, nome: string, receita: Pick<Receita, 'variaveis'>, segredos: Record<string, string>, senhas: string[] = [],
  passo: (acao: () => Promise<unknown>) => Promise<unknown> = (acao) => acao(),
): Promise<void> {
  const { nome: usuario } = USUARIO_DA_SALA;
  const daAplicacao = montarAmbienteDaAplicacao(receita, segredos);
  const arquivos = [[AMBIENTE_DA_APLICACAO, daAplicacao]];
  if (senhas.length > 0) {
    const variaveis = Object.fromEntries(senhas.map((senha, i) => [`DEMONSTRACAO_SENHA_${i + 1}`, senha]));
    arquivos.push([AMBIENTE_DA_MONTAGEM, daAplicacao + paraEnvironmentFile(variaveis)]);
  }
  await passo(() => incus.executarComSucesso(nome, `rm -rf ${PASTA_DE_ENVIO} && install -d -m 700 -o root -g root ${PASTA_DE_ENVIO}`));
  await comPastaTemporaria('api-ambiente-', async (pasta) => {
    for (const [destino, conteudo] of arquivos as [string, string][]) {
      const arquivo = join(pasta, basename(destino));
      await writeFile(arquivo, conteudo, { mode: 0o600 });
      await passo(() => incus.enviarArquivo(nome, arquivo, `${PASTA_DE_ENVIO}/${basename(destino)}`));
    }
  });
  const instalar = arquivos.map(([destino]) => (
    `install -m 600 -o ${usuario} -g ${usuario} ${PASTA_DE_ENVIO}/${basename(destino!)} ${destino}`
  ));
  await passo(() => incus.executarComSucesso(nome, `${instalar.join(' && ')} && rm -rf ${PASTA_DE_ENVIO}`));
}
