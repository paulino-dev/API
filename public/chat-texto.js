// Interpreta o Markdown simples do agente. Devolve dados: quem cria os elementos é a tela, sempre como texto.

/**
 * @typedef {{ texto: string, negrito: boolean }} Trecho
 * @typedef {{ tipo: 'p', trechos: Trecho[] } | { tipo: 'ul', itens: Trecho[][] } | { tipo: 'ol', inicio: number, itens: Trecho[][] }} Bloco
 */

/**
 * @param {string} texto
 * @returns {Bloco[]}
 */
export function interpretar(texto) {
  const blocos = [];
  let aberto; // o bloco que a próxima linha continua
  let lista; // continua valendo depois de linhas em branco
  for (const linha of texto.split(/\r?\n/)) {
    const [, marca, item] = /^\s*([-*•]|\d+[.)])\s+(.*)$/.exec(linha) ?? [];
    const [, titulo] = /^\s*#{1,6}\s+(.*)$/.exec(linha) ?? [];
    if (!linha.trim() || /^\s*```/.test(linha)) {
      aberto = undefined;
    } else if (marca) {
      const tipo = /\d/.test(marca) ? 'ol' : 'ul';
      if (lista?.tipo !== tipo) {
        lista = { tipo, ...(tipo === 'ol' && { inicio: parseInt(marca) }), itens: [] };
        blocos.push(lista);
      }
      aberto = { linhas: [item] };
      lista.itens.push(aberto);
    } else if (titulo) {
      blocos.push({ tipo: 'p', titulo: true, linhas: [titulo] });
      aberto = lista = undefined;
    } else if (aberto) {
      aberto.linhas.push(linha.trim());
    } else {
      aberto = { tipo: 'p', linhas: [linha.trim()] };
      blocos.push(aberto);
      lista = undefined;
    }
  }
  return blocos.map(({ linhas, titulo, itens, ...bloco }) => (
    itens ? { ...bloco, itens: itens.map((item) => separarTrechos(item.linhas)) } : { ...bloco, trechos: separarTrechos(linhas, titulo) }
  ));
}

function separarTrechos(linhas, tudoEmNegrito = false) {
  const trechos = [];
  const acrescentar = (texto, negrito) => {
    const ultimo = trechos.at(-1);
    if (ultimo?.negrito === negrito) ultimo.texto += texto;
    else if (texto) trechos.push({ texto, negrito });
  };
  // O split com grupo de captura devolve também o que separou: código em linha ou negrito.
  for (const parte of linhas.join('\n').split(/(`[^`\n]+`|\*\*(?=\S)[^\n]*?\S\*\*)/)) {
    if (/^`[^`]+`$/.test(parte)) acrescentar(parte.slice(1, -1), tudoEmNegrito);
    else if (/^\*\*.+\*\*$/.test(parte)) acrescentar(semMarcas(parte.slice(2, -2)), true);
    else acrescentar(mostrarLinks(parte), tudoEmNegrito);
  }
  return trechos;
}

const semMarcas = (texto) => mostrarLinks(texto).replaceAll('`', '');

function mostrarLinks(texto) {
  return texto.replace(/\[([^\]\n]+)\]\(([^)\s]+)\)/g, (_tudo, nome, endereco) => (
    nome === endereco ? nome : `${nome} (${endereco})`
  ));
}
