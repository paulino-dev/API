import { enderecoDaEntrada } from './volta.js';

// Absoluto porque o fetch recusa endereços com credenciais, que a página pode ter recebido na URL.
const API = `${location.origin}/_plataforma/api`;

let adiantamentoDoServidor = 0;

/** A hora do servidor, segundo a última resposta. */
export function agora() {
  return Date.now() + adiantamentoDoServidor;
}

/** Só o erro que o servidor respondeu tem `status`, e a mensagem dele pode ir para a tela. */
export async function pedir(metodo, caminho, limiteMs, dadosDoPedido) {
  const resposta = await fetch(`${API}/${caminho}`, {
    method: metodo,
    headers: dadosDoPedido && { 'Content-Type': 'application/json' },
    body: dadosDoPedido && JSON.stringify(dadosDoPedido),
    cache: 'no-store',
    signal: AbortSignal.timeout(limiteMs),
  });
  const data = Date.parse(resposta.headers.get('Date'));
  if (data) adiantamentoDoServidor = data - Date.now();
  if (resposta.status === 204) return null;
  if (resposta.status === 401) location.replace(enderecoDaEntrada(location)); // a sessão acabou
  const dados = await resposta.json().catch((erro) => {
    if (!(erro instanceof SyntaxError)) throw erro; // a conexão caiu, ou o prazo acabou, no meio do corpo
  });
  if (resposta.ok && dados !== undefined) return dados;
  const falha = new Error(dados?.erro ?? 'A plataforma respondeu com erro. Tente de novo.');
  throw Object.assign(falha, { status: resposta.status });
}

/** O que dizer quando uma ação da pessoa não deu certo. */
export function motivoDaFalha(erro) {
  return erro.status ? erro.message : 'A plataforma não respondeu. Tente de novo.';
}

const LIMITE_PARA_ENCERRAR_MS = 120_000; // guardar as alterações e remover a VM

/** A que já tinha acabado conta como encerrada. */
export async function encerrarSala(id) {
  try {
    await pedir('DELETE', `salas/${id}`, LIMITE_PARA_ENCERRAR_MS);
  } catch (erro) {
    if (erro.status !== 404) throw erro;
  }
}
