import { setTimeout as esperar } from 'node:timers/promises';
import type { Banco } from './banco.js';

export interface OpcoesDaTrava {
  compartilhada?: boolean;            // de vários ao mesmo tempo, mas não junto com a exclusiva
  esperaMs: number;
  desistir?: AbortSignal;             // só da espera
}

/** Coordena a plataforma e os comandos, que são processos diferentes. A de um processo que morre se solta sozinha. */
export interface Travas {
  /**
   * Lança `ErroDeTrava` se não a conseguir a tempo. Se a conexão com o banco cair, a trava se solta com a ação em andamento:
   * antes do que não tem volta, `conferir` lança se isso aconteceu.
   */
  comTrava<T>(chave: string, opcoes: OpcoesDaTrava, acao: (conferir: () => Promise<void>) => Promise<T>): Promise<T>;
}

export class ErroDeTrava extends Error {
  constructor() {
    super('Outra operação está em andamento.');
  }
}

const INTERVALO_MS = 500;

/** Das `chaves`, as que alguém tem agora, em qualquer processo. Só olha: tentar pegá-las atrapalharia quem as fosse pegar. */
export async function travasPresas(banco: Pick<Banco, 'consultar'>, chaves: string[]): Promise<string[]> {
  const linhas = await banco.consultar<{ chave: string }>(
    `SELECT chave FROM unnest($1::text[]) AS chave WHERE hashtextextended(current_schema() || ':' || chave, 0) IN (
       SELECT (classid::bigint << 32) | objid::bigint FROM pg_locks
       WHERE locktype = 'advisory' AND objsubid = 1 AND granted AND database = (SELECT oid FROM pg_database WHERE datname = current_database())
     )`, [chaves],
  );
  return linhas.map(({ chave }) => chave);
}

/** Cada trava ocupa uma conexão enquanto a ação dura. Vale para quem usa o mesmo esquema do banco. */
export function criarTravas(banco: Banco, intervaloMs = INTERVALO_MS): Travas {
  return {
    async comTrava<T>(chave: string, { compartilhada = false, esperaMs, desistir }: OpcoesDaTrava, acao: (conferir: () => Promise<void>) => Promise<T>): Promise<T> {
      const funcao = compartilhada ? 'pg_try_advisory_xact_lock_shared' : 'pg_try_advisory_xact_lock';
      const prazo = performance.now() + esperaMs;
      let fim: { feito: T } | { erro: unknown } | undefined;
      try {
        await banco.transacao(async (conexao) => {
          for (;;) {
            desistir?.throwIfAborted();
            const [linha] = await conexao.consultar<{ pegou: boolean }>(
              `SELECT ${funcao}(hashtextextended(current_schema() || ':' || $1, 0)) AS pegou`, [chave],
            );
            if (linha!.pegou) break;
            if (performance.now() >= prazo) throw new ErroDeTrava();
            await esperar(intervaloMs, undefined, { signal: desistir }).catch(() => {});
          }
          const conferir = async () => {
            await conexao.consultar('SELECT 1').catch((causa: unknown) => {
              throw new Error('A conexão com o banco caiu, e a reserva se perdeu. Tente de novo.', { cause: causa });
            });
          };
          fim = await acao(conferir).then((feito) => ({ feito }), (erro: unknown) => ({ erro }));
        });
      } catch (erro) {
        if (!fim) throw erro; // depois da ação, perder a conexão só solta a trava
      }
      if ('erro' in fim!) throw fim.erro;
      return fim!.feito;
    },
  };
}
