import { lerResposta } from './resposta.js';

const INTERVALO_MS = 60_000;
const ESPERA_DA_FALHA_MS = 5000;
const LIMITE_DO_AVISO_MS = 10_000;
// Só o que vem do aparelho. `scroll` fica de fora: rolar a página por código também o dispara, e com `isTrusted`.
const EVENTOS = ['pointerdown', 'keydown', 'wheel', 'touchmove'];

/**
 * Avisa a plataforma de que a pessoa está usando a sala, no máximo uma vez por minuto. `sala` devolve o id, ou undefined
 * se não há de que avisar. Só escuta: não atrasa nem altera os eventos da página. Devolve como acompanhar também outra
 * janela, com os avisos contados juntos; repetir a mesma não a acompanha duas vezes.
 */
export function acompanharUso(janela, sala) {
  const avisar = criarAvisoDeUso(sala, enviarUso);
  const acompanhar = (outra) => {
    for (const evento of EVENTOS) outra.addEventListener(evento, avisar, { capture: true, passive: true });
  };
  acompanhar(janela);
  return acompanhar;
}

export function criarAvisoDeUso(sala, enviar, agora = Date.now) {
  let avisada;
  let proximo = 0;
  return ({ isTrusted }) => {
    if (!isTrusted) return; // criado por código
    const id = sala();
    if (id === undefined || (id === avisada && agora() < proximo)) return;
    avisada = id;
    proximo = agora() + INTERVALO_MS;
    enviar(id).catch(() => { proximo = agora() + ESPERA_DA_FALHA_MS; });
  };
}

async function enviarUso(id) {
  // Absoluto porque o fetch recusa endereços com credenciais, que a página pode ter recebido na URL.
  const resposta = await fetch(`${location.origin}/_plataforma/api/sala/uso?sala=${id}`, {
    method: 'POST', keepalive: true, signal: AbortSignal.timeout(LIMITE_DO_AVISO_MS),
  });
  const { status } = await lerResposta(resposta);
  if (status >= 500) throw new Error('O aviso não foi aceito.');
}
