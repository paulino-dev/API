import { lerResposta } from './resposta.js';
import { enderecoDaEntrada } from './volta.js';

// Absoluto porque o fetch recusa endereços com credenciais, que a página pode ter recebido na URL.
const API = `${location.origin}/_plataforma/api`;

let adiantamentoDoServidor = 0;
let segurar = () => '';

try {
  sessionStorage.removeItem('respostas-ao-agente'); // uma versão anterior deixava aqui a resposta começada, que outra pessoa podia ver
} catch { /* o navegador pode não dar acesso */ }

/** `funcao`: chamada quando a sessão acaba. Se devolver um aviso, a página fica, e o pedido falha com ele. */
export function aoAcabarASessao(funcao) {
  segurar = funcao;
}

/** A hora do servidor, segundo a última resposta. */
export function agora() {
  return Date.now() + adiantamentoDoServidor;
}

/** Só o erro que a plataforma respondeu tem `status`, e a mensagem dele pode ir para a tela. `campo`: ao lado de qual; `problemas`: todos, se forem vários. */
export async function pedir(metodo, caminho, limiteMs, dadosDoPedido) {
  const resposta = await fetch(`${API}/${caminho}`, {
    method: metodo,
    headers: dadosDoPedido && { 'Content-Type': 'application/json' },
    body: dadosDoPedido && JSON.stringify(dadosDoPedido),
    cache: 'no-store',
    signal: AbortSignal.timeout(limiteMs),
  });
  const { ok, status, dados } = await lerResposta(resposta);
  const data = Date.parse(resposta.headers.get('Date'));
  if (data) adiantamentoDoServidor = data - Date.now();
  if (ok) return dados;
  const aviso = status === 401 ? segurar() : '';
  if (status === 401 && !aviso) location.replace(enderecoDaEntrada(location)); // a sessão acabou
  throw Object.assign(new Error(aviso || dados.erro), { status, campo: dados.campo, problemas: dados.problemas });
}

/** O que dizer quando uma ação da pessoa não deu certo. */
export function motivoDaFalha(erro) {
  return erro.status ? erro.message : 'A plataforma não respondeu. Tente de novo.';
}

const LIMITE_PARA_ENCERRAR_MS = 120_000; // a plataforma responde em até 115 s

/** A que já tinha acabado conta como encerrada. Devolve se não foi possível guardar uma cópia das alterações dela. */
export async function encerrarSala(id) {
  try {
    const { alteracoes } = await pedir('DELETE', `salas/${id}`, LIMITE_PARA_ENCERRAR_MS) ?? {};
    return alteracoes === 'nao-guardadas';
  } catch (erro) {
    if (erro.status !== 404) throw erro;
    return false;
  }
}
