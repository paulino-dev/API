import { autorizacao } from './git.js';

export type Permissao = 'grava' | 'so-le' | 'recusada' | 'desconhecida';
/** O que o GitHub respondeu, e de que chave e repositório. */
export interface AcessoConferido { repositorio: string; chave: string; permissao: Permissao }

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

/** O 403 de quem pediu demais, que o GitHub usa como o 429, não diz nada da chave. */
function statusDe({ status, headers }: Response): number {
  return status === 403 && (headers.has('retry-after') || headers.get('x-ratelimit-remaining') === '0') ? 429 : status;
}

async function perguntar(repositorio: string, chave: string, servico: string): Promise<number> {
  const resposta = await fetch(`${repositorio}/info/refs?service=${servico}`, {
    headers: chave ? { authorization: autorizacao(chave) } : {},
    signal: AbortSignal.timeout(LIMITE_MS),
  });
  await resposta.body?.cancel();
  return statusDe(resposta);
}

export type SituacaoDaBranch = 'existe' | 'nao-existe' | 'chave-recusada' | 'sem-acesso' | 'desconhecida';

const COMMIT = /^[0-9a-f]{40}(?:[0-9a-f]{24})?$/;

/** Pergunta só por ela, como o `git ls-remote`: um repositório pode ter milhares. Não grava nada e nunca lança. */
export async function conferirBranch(repositorio: string, branch: string, chave: string): Promise<SituacaoDaBranch> {
  const ref = `refs/heads/${branch}`;
  try {
    const resposta = await fetch(`${repositorio}/git-upload-pack`, {
      method: 'POST',
      headers: {
        authorization: autorizacao(chave), 'git-protocol': 'version=2', 'user-agent': 'git/2',
        'content-type': 'application/x-git-upload-pack-request', accept: 'application/x-git-upload-pack-result',
      },
      body: `${emLinha('command=ls-refs\n')}0001${emLinha(`ref-prefix ${ref}\n`)}0000`,
      redirect: 'manual', // seguido, o pedido chegaria sem o corpo
      signal: AbortSignal.timeout(LIMITE_MS),
    });
    const status = statusDe(resposta);
    if (status !== 200) {
      await resposta.body?.cancel();
      if (status === 401) return 'chave-recusada';
      return RECUSAS.includes(status) ? 'sem-acesso' : 'desconhecida';
    }
    const linhas = lerLinhas(Buffer.from(await resposta.arrayBuffer()));
    if (!linhas) return 'desconhecida';
    return linhas.some((linha) => linha.slice(linha.indexOf(' ') + 1) === ref) ? 'existe' : 'nao-existe';
  } catch {
    return 'desconhecida';
  }
}

/** No formato do protocolo do git: o tamanho, em quatro dígitos hexadecimais, e o conteúdo. */
function emLinha(conteudo: string): string {
  return (Buffer.byteLength(conteudo) + 4).toString(16).padStart(4, '0') + conteudo;
}

/** `undefined` se a resposta não for uma lista de refs inteira. */
function lerLinhas(resposta: Buffer): string[] | undefined {
  const linhas: string[] = [];
  for (let posicao = 0; posicao < resposta.length;) {
    const inicio = resposta.toString('latin1', posicao, posicao + 4);
    if (inicio === '0000') return linhas;
    const tamanho = /^[0-9a-f]{4}$/.test(inicio) ? parseInt(inicio, 16) : 0;
    if (tamanho <= 4) return undefined;
    const linha = resposta.toString('utf8', posicao + 4, posicao + tamanho).replace(/\n$/, '');
    if (!COMMIT.test(linha.slice(0, linha.indexOf(' ')))) return undefined;
    linhas.push(linha);
    posicao += tamanho;
  }
  return undefined;
}
