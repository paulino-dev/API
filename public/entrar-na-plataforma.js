import { destinoDaVolta } from './volta.js';

const SESSAO = `${location.origin}/_plataforma/api/sessao`;
const LIMITE_MS = 30_000;

const [formulario, email, senha, erro, botao] =
  ['formulario', 'email', 'senha', 'erro', 'entrar'].map((id) => document.getElementById(id));

if (window.parent !== window) {
  // A sessão acabou com a aplicação dentro da sala. Quem pede o login é a página inteira, que também a perdeu.
  try {
    window.top.location.reload();
  } catch {
    // Dentro de outro site: não há o que mostrar.
  }
} else {
  document.querySelector('main').hidden = false;
  email.focus();
  formulario.addEventListener('submit', (evento) => {
    evento.preventDefault();
    if (!botao.disabled) entrar();
  });
  // Ao voltar pelo histórico, a página pode reaparecer como estava ao sair.
  window.addEventListener('pageshow', () => mostrarEnvio(false));
}

async function entrar() {
  mostrarEnvio(true);
  erro.textContent = '';
  try {
    const resposta = await fetch(SESSAO, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: email.value, senha: senha.value }),
      signal: AbortSignal.timeout(LIMITE_MS),
    });
    if (resposta.ok) return location.replace(destinoDaVolta(location.search, location.origin));
    const dados = await resposta.json().catch(() => undefined);
    erro.textContent = dados?.erro ?? 'A plataforma respondeu com erro. Tente de novo.';
  } catch {
    erro.textContent = 'Sem conexão com a plataforma. Tente de novo.';
  }
  mostrarEnvio(false);
  senha.focus();
  senha.select();
}

function mostrarEnvio(enviando) {
  botao.disabled = enviando;
  botao.textContent = enviando ? 'Entrando…' : 'Entrar';
}
