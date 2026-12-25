import { interpretar } from './chat-texto.js';

/** `cliente`: como o leitor de tela diz quem pediu. */
export function criarMensagem({ de, texto }, cliente) {
  const mensagem = document.createElement('div');
  mensagem.className = `mensagem ${de}`;
  const autor = document.createElement('span');
  autor.className = 'so-leitor';
  autor.textContent = `${{ cliente, agente: 'Agente' }[de] ?? 'Aviso'}: `;
  mensagem.append(autor, ...(de === 'agente' ? formatar(texto) : [texto]));
  return mensagem;
}

/** Cria os elementos um a um: o texto de fora nunca é interpretado como HTML. */
export function formatar(texto) {
  return interpretar(texto).map((bloco) => {
    const elemento = document.createElement(bloco.tipo);
    if (bloco.tipo === 'p') {
      elemento.append(...bloco.trechos.map(criarTrecho));
    } else {
      if (bloco.tipo === 'ol') elemento.start = bloco.inicio;
      for (const trechos of bloco.itens) {
        const item = document.createElement('li');
        item.append(...trechos.map(criarTrecho));
        elemento.append(item);
      }
    }
    return elemento;
  });
}

function criarTrecho({ texto, negrito }) {
  if (!negrito) return texto;
  const forte = document.createElement('strong');
  forte.textContent = texto;
  return forte;
}
