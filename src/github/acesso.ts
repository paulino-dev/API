import { autorizacao } from './git.js';

export type Permissao = 'grava' | 'so-le' | 'recusada' | 'desconhecida';

const LIMITE_MS = 10_000;
// O GitHub responde 404 a quem não pode ver o repositório.
const RECUSAS = [401, 403, 404];

/** Pergunta ao GitHub o que a chave pode fazer, como o git faria ao começar um envio. Não grava nada e nunca lança. */
export async function conferirAcesso(repositorio: string, chave: string): Promise<Permissao> {
  try {
    const gravar = await perguntar(repositorio, chave, 'git-receive-pack');
    if (gravar === 200) return 'grava';
    if (gravar !== 403) return RECUSAS.includes(gravar) ? 'recusada' : 'desconhecida';
    const ler = await perguntar(repositorio, chave, 'git-upload-pack');
    if (ler === 200) return 'so-le';
    return RECUSAS.includes(ler) ? 'recusada' : 'desconhecida';
  } catch {
    return 'desconhecida';
  }
}

async function perguntar(repositorio: string, chave: string, servico: string): Promise<number> {
  const resposta = await fetch(`${repositorio}/info/refs?service=${servico}`, {
    headers: chave ? { authorization: autorizacao(chave) } : {},
    signal: AbortSignal.timeout(LIMITE_MS),
  });
  await resposta.body?.cancel();
  return resposta.status;
}
