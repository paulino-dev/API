import { escrever } from './escrever.js';

// Os pedaços com que a sala e a administração montam as listas delas.

export function criar(nome, classe = '') {
  return Object.assign(document.createElement(nome), { className: classe });
}

/** O `span` diz ao leitor de tela de que item é o botão. */
export function criarBotao(rotulo, aoClicar) {
  const botao = criar('button');
  botao.type = 'button';
  rotular(botao, rotulo);
  botao.addEventListener('click', aoClicar);
  return botao;
}

export function rotular(botao, rotulo) {
  if (botao.dataset.rotulo === rotulo) return;
  botao.dataset.rotulo = rotulo;
  botao.replaceChildren(rotulo, botao.querySelector('span') ?? criar('span', 'so-leitor'));
}

export function escreverOuEsconder(elemento, texto) {
  escrever(elemento, texto || '');
  elemento.hidden = !texto;
}

/** Cada item mantém o elemento dele, e só entra ou sai o que mudou: recriá-lo, ou tirá-lo do lugar, interromperia quem está escrevendo. */
export function sincronizar(elemento, itens, dados, chaveDe, criarItem, desenharItem) {
  const presentes = new Set(dados.map(chaveDe));
  for (const [chave, { linha }] of itens) {
    if (presentes.has(chave)) continue;
    linha.remove();
    itens.delete(chave);
  }
  dados.forEach((dado, i) => {
    const chave = chaveDe(dado);
    if (!itens.has(chave)) itens.set(chave, criarItem(chave));
    const item = itens.get(chave);
    item.dado = dado;
    if (elemento.children[i] !== item.linha) elemento.insertBefore(item.linha, elemento.children[i] ?? null);
    desenharItem(item);
  });
}
