import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { Executor, Resultado } from '../comando.js';
import { grandeDemais } from './erro-de-envio.js';
import { criarGit } from './git.js';

const PRAZO_MS = 60_000;
// Um limite nosso foi atingido, e o mesmo conteúdo o atingiria de novo. SIGXCPU é o sinal 24, e SIGXFSZ, o 25.
const LIMITE_NOSSO = /out of memory|Cannot allocate memory|File too large|SIGXCPU|SIGXFSZ|signal 2[45]\b|maxBuffer/i;
const FALTA_DA_MAQUINA =
  /Não foi possível executar|não terminou em|SIGKILL|signal 9\b|No space left|Disk quota|Too many open files|Resource temporarily|Input\/output error|Read-only file system/;

export const CONFIGURACAO: [string, string][] = [
  ['core.hooksPath', '/dev/null'],
  ['transfer.fsckObjects', 'true'],
  ['fetch.unpackLimit', '1'], // guarda o pacote como veio, em vez de abrir cada objeto no disco
  ['maintenance.auto', 'false'],
  // Cabem no limite de memória mesmo com um cache grande.
  ['core.packedGitWindowSize', '32m'],
  ['core.packedGitLimit', '256m'],
  ['pack.threads', '1'],
];

interface Arquivos { entrada: string; saida: string }

/**
 * Um bundle pequeno pode se abrir em muito mais: limita o que o git e os processos que ele cria podem usar. O de CPU
 * fica abaixo do prazo, para um conteúdo pesado ser reconhecido como tal, e não como lentidão da máquina.
 */
export function conter(executor: Executor, prazoMs: number, arquivos?: Arquivos): Executor {
  const cpu = Math.floor(prazoMs / 2000);
  const contencao = ['--as=2147483648', '--fsize=268435456', `--cpu=${cpu}:${cpu + 5}`, '--core=0'];
  const desvio = arquivos
    ? ['sh', '-c', 'entrada=$0; saida=$1; shift; exec "$@" <"$entrada" >"$saida"', arquivos.entrada, arquivos.saida]
    : [];
  return (programa, argumentos, ambiente) =>
    executor('prlimit', [...contencao, ...desvio, programa, ...argumentos], {
      ...ambiente,
      GIT_CONFIG_GLOBAL: '/dev/null', // a configuração pessoal poderia trazer ganchos ou outro destino
      GIT_CONFIG_NOSYSTEM: '1',
      LC_ALL: 'C', // as falhas são reconhecidas pelo texto
    }, prazoMs);
}

/** O mesmo conteúdo passaria do limite de novo. */
export function passouDoLimite(erro: string): boolean {
  return LIMITE_NOSSO.test(erro);
}

/** O defeito é do conteúdo, e não de um limite nosso nem da máquina. */
export function eDoConteudo({ erro }: Resultado): boolean {
  return !passouDoLimite(erro) && !FALTA_DA_MAQUINA.test(erro);
}

export function exigir({ codigo, saida, erro }: Resultado): string {
  if (codigo === 0) return saida;
  if (passouDoLimite(erro)) throw grandeDemais(erro.trim());
  throw new Error(erro.trim() || `código ${codigo}`);
}

/** Repositório temporário que recebe o que veio da VM e lê do cache do projeto o que falta. */
export class Quarentena {
  constructor(private readonly executor: Executor, private readonly pasta: string) {}

  async criar(objetosDoCache: string): Promise<void> {
    exigir(await this.local().git('init', '-q', '--bare', '--template=', this.pasta));
    await mkdir(join(this.pasta, 'objects', 'info'), { recursive: true });
    await writeFile(join(this.pasta, 'objects', 'info', 'alternates'), `${objetosDoCache}\n`);
  }

  git(...argumentos: string[]): Promise<Resultado> {
    return this.local().git('-C', this.pasta, ...argumentos);
  }

  async exigir(...argumentos: string[]): Promise<string> {
    return exigir(await this.git(...argumentos));
  }

  async tem(commit: string): Promise<boolean> {
    return (await this.git('cat-file', '-e', `${commit}^{commit}`)).codigo === 0;
  }

  /** Para o que lê uma lista ou escreve bytes. Devolve o arquivo com a saída, que a chamada seguinte substitui. */
  async gravar(linhas: string[], ...argumentos: string[]): Promise<string> {
    const arquivos = { entrada: join(this.pasta, 'entrada'), saida: join(this.pasta, 'saida') };
    await writeFile(arquivos.entrada, linhas.map((linha) => `${linha}\n`).join(''));
    exigir(await this.local(arquivos).git('-C', this.pasta, ...argumentos));
    return arquivos.saida;
  }

  private local(arquivos?: Arquivos) {
    return criarGit(conter(this.executor, PRAZO_MS, arquivos), '', CONFIGURACAO);
  }
}
