import { execFile } from 'node:child_process';

export interface Resultado { codigo: number; saida: string; erro: string }
// `ambiente` é somado ao da plataforma. Segredos vão por ele: os argumentos ficam visíveis no `ps`.
// Passado `limiteMs`, o processo é encerrado, e o que ele já tinha escrito é devolvido.
export type Executor = (
  programa: string,
  argumentos: string[],
  ambiente?: Record<string, string>,
  limiteMs?: number,
) => Promise<Resultado>;

// A saída da instalação de pacotes é longa.
const LIMITE_DA_SAIDA = 64 * 1024 * 1024;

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
          env: { ...process.env, ...ambiente },
          timeout: limiteMs,
          // O `incus exec` repassa o SIGTERM ao comando da VM em vez de terminar.
          killSignal: 'SIGKILL',
        },
        (falha, saida, erro) => {
          if (!falha) return resolver({ codigo: 0, saida, erro });
          if (typeof falha.code === 'number') return resolver({ codigo: falha.code, saida, erro });
          if (falha.signal) {
            // `killed` diz que o sinal partiu daqui, e o único motivo é o limite de tempo.
            const descricao = falha.killed
              ? `O processo "${programa}" não terminou em ${limiteMs! / 1000} s e foi encerrado`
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
