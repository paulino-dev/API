import { conferirReceita, type Receita } from '../agente/src/receita.ts';
import { lerObjetoJson } from './json.js';

export type { ApoioDaReceita, Receita } from '../agente/src/receita.ts';

/** Do arquivo versionado ou, em `dados`, do que o agente do preparo escreveu. */
export function lerReceita(origem: { arquivo: string } | { dados: unknown }): Receita {
  return 'arquivo' in origem ? conferirReceita(lerObjetoJson(origem.arquivo, 'da receita'), origem.arquivo) : conferirReceita(origem.dados);
}
