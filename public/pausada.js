// Na página que toma o lugar da aplicação enquanto a sala está pausada, ou desligada, quando não há como continuar.
const API = `${location.origin}/_plataforma/api`;
const INTERVALO_MS = 5000;
const LIMITE_DA_CONSULTA_MS = 10_000;
const LIMITE_DA_RETOMADA_MS = 120_000;
const PAUSADA = 'Sala pausada por falta de uso.';

const [estado, continuar, erro] = ['estado', 'continuar', 'erro'].map((id) => document.getElementById(id));
let retomando = false;

continuar?.addEventListener('click', retomar);
setInterval(conferir, INTERVALO_MS);
document.addEventListener('visibilitychange', conferir);

async function retomar() {
  retomando = continuar.disabled = true;
  estado.textContent = 'Retomando a sala…';
  erro.textContent = '';
  let motivo;
  try {
    const resposta = await fetch(`${API}/salas/${document.body.dataset.sala}/retomar`, {
      method: 'POST', signal: AbortSignal.timeout(LIMITE_DA_RETOMADA_MS),
    });
    // 401 e 404: a sessão ou a sala acabou, e a plataforma leva a página à tela que explica.
    if (resposta.ok || [401, 404].includes(resposta.status)) return location.reload();
    motivo = (await resposta.json().catch(() => undefined))?.erro;
  } catch {
    // Sem resposta: vale a mensagem abaixo.
  }
  estado.textContent = PAUSADA;
  erro.textContent = motivo ?? 'A plataforma não respondeu. Tente de novo.';
  retomando = continuar.disabled = false;
  continuar.focus();
}

/** Outra pessoa, ou outra aba, pode ter retomado ou encerrado a sala. */
async function conferir() {
  if (document.hidden || retomando) return;
  try {
    const resposta = await fetch(`${API}/sala/saude`, { cache: 'no-store', signal: AbortSignal.timeout(LIMITE_DA_CONSULTA_MS) });
    const sumiu = [401, 404].includes(resposta.status);
    if (!retomando && (sumiu || (resposta.ok && !(await resposta.json())[document.body.dataset.estado]))) location.reload();
  } catch {
    // Sem rede: tenta de novo na próxima.
  }
}
