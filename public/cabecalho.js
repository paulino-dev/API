import { pedir } from './api.js';
import { escrever } from './escrever.js';

const LIMITE_MS = 10_000;
const SALAS = { nome: 'Suas salas', endereco: '/_plataforma/' };
const ADMINISTRACAO = { nome: 'Administração', endereco: '/_plataforma/admin.html' };

/** O topo comum às páginas de quem já entrou: para onde ir, quem é a pessoa e "Sair". */
export async function montarCabecalho(cabecalho) {
  const navegacao = document.createElement('nav');
  navegacao.setAttribute('aria-label', 'Plataforma');
  navegacao.append(criarLink(SALAS));
  const nome = document.createElement('span');
  nome.className = 'nome';
  const botao = document.createElement('button');
  botao.type = 'button';
  botao.textContent = 'Sair';
  const erro = document.createElement('p');
  erro.className = 'erro';
  erro.setAttribute('role', 'alert');
  botao.addEventListener('click', () => sair(botao, erro));
  cabecalho.append(navegacao, nome, botao, erro);
  try {
    const pessoa = await pedir('GET', 'sessao', LIMITE_MS);
    escrever(nome, pessoa.nome);
    if (pessoa.papel === 'administrador') navegacao.append(criarLink(ADMINISTRACAO));
  } catch {
    // Sem o nome, o resto da página funciona, e ela avisa da falta de conexão.
  }
}

function criarLink({ nome, endereco }) {
  const link = document.createElement('a');
  link.href = endereco;
  link.textContent = nome;
  if (location.pathname === endereco) link.setAttribute('aria-current', 'page');
  return link;
}

/** As salas continuam abertas. */
async function sair(botao, erro) {
  botao.disabled = true;
  escrever(erro, '');
  try {
    await pedir('DELETE', 'sessao', LIMITE_MS);
  } catch (falha) {
    if (falha.status !== 401) { // 401: a sessão já tinha acabado
      escrever(erro, falha.status ? falha.message : 'Não foi possível sair. Confira a conexão e tente de novo.');
      botao.disabled = false;
      botao.focus();
      return;
    }
  }
  location.replace('/_plataforma/entrar.html');
}
