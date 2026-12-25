import { execFile, spawn } from 'node:child_process';
import { open } from 'node:fs/promises';

export interface Resultado { codigo: number; saida: string; erro: string }
// `ambiente` é somado ao da plataforma, sem os segredos dela: o que o programa precisar vai por ele, porque os argumentos
// ficam visíveis no `ps`.
// Passado `limiteMs`, o processo é encerrado, e o que ele já tinha escrito é devolvido.
export type Executor = (
  programa: string,
  argumentos: string[],
  ambiente?: Record<string, string>,
  limiteMs?: number,
) => Promise<Resultado>;

// A saída da instalação de pacotes é longa.
const LIMITE_DA_SAIDA = 64 * 1024 * 1024;

const SEGREDOS = /^(API_.*|GITHUB_TOKEN|ANTHROPIC_API_KEY)$/; // o que o `.env` tem

function ambienteSemSegredos(): NodeJS.ProcessEnv {
  return Object.fromEntries(Object.entries(process.env).filter(([nome]) => !SEGREDOS.test(nome)));
}

/** O que sobra de um prazo pode ter fração, que o Node recusa, e já ter acabado: para ele, 0 é não ter limite. */
const limiteInteiro = (ms: number) => Math.max(1, Math.ceil(ms));

function naoTerminou(programa: string, ms: number): string {
  const inteiro = limiteInteiro(ms);
  return `O processo "${programa}" não terminou em ${inteiro < 1000 ? `${inteiro} ms` : `${Math.round(inteiro / 1000)} s`} e foi encerrado`;
}

// Nunca rejeita: toda falha vira `codigo` diferente de 0.
export const executarProcesso: Executor = (programa, argumentos, ambiente, limiteMs) =>
  new Promise((resolver) => {
    function falhaAoExecutar(falha: Error, saida = '', erro = ''): Resultado {
      const descricao = `Não foi possível executar "${programa}": ${falha.message}`;
      return { codigo: 1, saida, erro: [erro, descricao].filter(Boolean).join('\n') };
    }

    try {
      const filho = execFile(
        programa,
        argumentos,
        {
          maxBuffer: LIMITE_DA_SAIDA,
          env: { ...ambienteSemSegredos(), ...ambiente },
          timeout: limiteMs === undefined ? undefined : limiteInteiro(limiteMs),
          // O `incus exec` repassa o SIGTERM ao comando da VM em vez de terminar.
          killSignal: 'SIGKILL',
        },
        (falha, saida, erro) => {
          if (!falha) return resolver({ codigo: 0, saida, erro });
          if (typeof falha.code === 'number') return resolver({ codigo: falha.code, saida, erro });
          if (falha.signal) {
            // `killed` diz que o sinal partiu daqui, e o único motivo é o limite de tempo.
            const descricao = falha.killed
              ? naoTerminou(programa, limiteMs!)
              : `Processo "${programa}" encerrado pelo sinal ${falha.signal}`;
            return resolver({ codigo: 1, saida, erro: [erro, descricao].filter(Boolean).join('\n') });
          }
          resolver(falhaAoExecutar(falha, saida, erro));
        },
      );
      // Sem isto, um comando que lê a entrada ficaria esperando para sempre.
      filho.stdin?.end();
    } catch (falha) {
      // Argumentos inválidos fazem o execFile lançar antes de criar o processo.
      resolver(falhaAoExecutar(falha as Error));
    }
  });

/** Como o executor, mas a saída vai para `destino`, byte a byte, até `bytes`. Se falhar, o arquivo pode ficar pela metade. */
export type Gravador = (
  programa: string, argumentos: string[], destino: string, limites: { bytes: number; ms: number },
) => Promise<Resultado>;

const FIM_DO_ERRO = 16 * 1024; // do que o processo escreve na saída de erro

// Nunca rejeita, como `executarProcesso`.
export const gravarSaida: Gravador = async (programa, argumentos, destino, { bytes, ms }) => {
  try {
    // 'wx' só cria: não escreve no que já existe, nem segue um link.
    const arquivo = await open(destino, 'wx', 0o600);
    try {
      const filho = spawn(programa, argumentos, {
        stdio: ['ignore', 'pipe', 'pipe'], env: ambienteSemSegredos(), timeout: limiteInteiro(ms), killSignal: 'SIGKILL',
      });
      let erro = '';
      filho.stderr.setEncoding('utf8').on('data', (texto: string) => (erro = (erro + texto).slice(-FIM_DO_ERRO)));
      const fim = new Promise<{ codigo: number | null }>((resolver, rejeitar) => {
        filho.on('error', rejeitar).on('close', (codigo) => resolver({ codigo }));
      });
      fim.catch(() => {}); // pode falhar enquanto a saída ainda é lida
      const inicio = performance.now();
      let gravados = 0;
      let passou = false;
      try {
        for await (const parte of filho.stdout as AsyncIterable<Buffer>) {
          passou = gravados + parte.length > bytes;
          if (passou) break;
          await arquivo.writeFile(parte);
          gravados += parte.length;
        }
      } finally {
        if (passou || filho.exitCode === null) filho.stdout.destroy();
        if (passou) filho.kill('SIGKILL');
      }
      const { codigo } = await fim;
      if (passou) erro = `A saída de "${programa}" passou de ${bytes} bytes`;
      else if (codigo === null) {
        const noPrazo = performance.now() - inicio < ms;
        erro += (erro && '\n') + (noPrazo ? `O processo "${programa}" foi encerrado por um sinal` : naoTerminou(programa, ms));
      }
      return { codigo: passou ? 1 : codigo ?? 1, saida: '', erro };
    } finally {
      await arquivo.close();
    }
  } catch (falha) {
    return { codigo: 1, saida: '', erro: `Não foi possível gravar a saída de "${programa}": ${(falha as Error).message}` };
  }
};
