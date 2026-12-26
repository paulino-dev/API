import { spawn } from 'node:child_process';
import { get } from 'node:http';
import { connect } from 'node:net';
import type { AmbienteDaPublicacao } from './publicacao.ts';

const LIMITE_DA_SAIDA = 8 * 1024 * 1024;
const TOLERANCIA_MS = 300; // para a saída terminar de chegar
const PRAZO_DA_RESPOSTA_MS = 5000;

/** O de quem foi encerrado pelo prazo ou por desistência, como no `timeout` do shell. */
export const CODIGO_DO_PRAZO = 124;

/** Roda no shell. Nunca rejeita; `saida` junta stdout e stderr. No prazo, ou ao desistir, encerra o grupo de processos inteiro. */
export const executar: AmbienteDaPublicacao['executar'] = (comando, { pasta, ambiente, limiteMs, desistir }) =>
  new Promise((resolver) => {
    const partes: Buffer[] = [];
    let tamanho = 0;
    let prazo: NodeJS.Timeout | undefined;
    let encerrar = (_aviso: string) => {};
    const aoDesistir = () => encerrar('\nO comando foi interrompido.');

    const terminar = (codigo: number, aviso = '') => {
      clearTimeout(prazo);
      desistir?.removeEventListener('abort', aoDesistir);
      resolver({ codigo, saida: Buffer.concat(partes).toString() + aviso });
    };

    try {
      const filho = spawn('bash', ['-c', comando], {
        cwd: pasta,
        env: { ...process.env, ...ambiente },
        stdio: ['ignore', 'pipe', 'pipe'],
        detached: true, // vira líder de um grupo, que pode ser encerrado de uma vez
      });
      const guardar = (parte: Buffer) => {
        partes.push(parte);
        tamanho += parte.length;
        // O fim da saída é o que explica uma falha.
        while (tamanho > LIMITE_DA_SAIDA && partes.length > 1) tamanho -= partes.shift()!.length;
      };
      // O compilador deixa processos em segundo plano que seguram a saída: 'close' pode não vir.
      const terminarComTolerancia = (codigo: number, aviso?: string) => {
        const concluir = () => {
          clearTimeout(tolerancia);
          terminar(codigo, aviso);
          filho.stdout.destroy();
          filho.stderr.destroy();
        };
        const tolerancia = setTimeout(concluir, TOLERANCIA_MS);
        filho.once('close', concluir);
      };

      filho.stdout.on('data', guardar);
      filho.stderr.on('data', guardar);
      filho.on('error', (falha) => terminar(127, `Não foi possível executar o comando: ${falha.message}`));
      filho.on('exit', (codigo) => {
        clearTimeout(prazo);
        encerrar = () => {};
        terminarComTolerancia(codigo ?? 1);
      });
      encerrar = (aviso) => {
        encerrar = () => {};
        clearTimeout(prazo);
        filho.removeAllListeners('exit');
        try {
          process.kill(-filho.pid!, 'SIGKILL');
        } catch {
          // já terminou
        }
        terminarComTolerancia(CODIGO_DO_PRAZO, aviso);
      };
      prazo = setTimeout(() => encerrar(`\nO comando não terminou em ${limiteMs / 1000} s e foi encerrado.`), limiteMs);
      desistir?.addEventListener('abort', aoDesistir);
      if (desistir?.aborted) aoDesistir();
    } catch (falha) {
      // Argumento inválido faz o spawn lançar antes de criar o processo.
      terminar(1, `Não foi possível executar o comando: ${(falha as Error).message}`);
    }
  });

/** Nunca rejeita. O redirecionamento não é seguido: o status esperado é o da própria página. */
export function responde(porta: number, { caminho, status }: { caminho: string; status: number }): Promise<boolean> {
  return new Promise((resolver) => {
    const pedido = get({
      host: '127.0.0.1', port: porta, path: caminho, agent: false, signal: AbortSignal.timeout(PRAZO_DA_RESPOSTA_MS),
    });
    pedido.on('response', (resposta) => {
      resolver(resposta.statusCode === status);
      resposta.on('error', () => {});
      resposta.resume();
    });
    pedido.on('error', () => resolver(false));
  });
}

/** Nunca rejeita. A aplicação deu o status de prontidão, e cada processo de apoio aceita conexão. */
export async function todosRespondem({ porta, prontidao, apoio = [] }: {
  porta: number; prontidao: { caminho: string; status: number }; apoio?: { porta: number }[];
}): Promise<boolean> {
  const respostas = await Promise.all([responde(porta, prontidao), ...apoio.map((processo) => aceitaConexao(processo.porta))]);
  return respostas.every(Boolean);
}

function aceitaConexao(porta: number): Promise<boolean> {
  return new Promise((resolver) => {
    // Pelo nome: alguns servidores só ouvem no endereço IPv6 da máquina.
    const conexao = connect({ host: 'localhost', port: porta });
    const terminar = (aceita: boolean) => {
      conexao.destroy();
      resolver(aceita);
    };
    conexao.setTimeout(PRAZO_DA_RESPOSTA_MS, () => terminar(false));
    conexao.once('connect', () => terminar(true));
    conexao.once('error', () => terminar(false));
  });
}

/** O começo do comando que lê o registro da aplicação, com o dos processos de apoio. */
export function comandoDoRegistro(apoio: { nome: string }[] = []): string {
  return ['journalctl -u api-app', ...apoio.map(({ nome }) => `-u api-app-${nome}`)].join(' ');
}
