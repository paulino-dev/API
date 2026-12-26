const criar = (nome, campos) => Object.assign(document.createElement(nome), campos);

/** Os segredos de teste, no formulário do projeto. Dos cadastrados, a página só conhece os nomes. */
export function criarSegredos({ lista, novo }) {
  let linhas = []; // { cadastrado, nome, valor, linha }: `cadastrado` é o nome do que já existe; `nome`, o campo do novo
  let removidos = [];
  let contador = 0;

  novo.addEventListener('click', () => acrescentar().nome.focus());

  function acrescentar(cadastrado) {
    const id = `segredo-${++contador}`;
    const valor = criar('input', { id: `${id}-valor`, type: 'password', value: '', autocomplete: 'new-password' });
    const nome = cadastrado === undefined ? criar('input', {
      id: `${id}-nome`, type: 'text', value: '', maxLength: 100, autocomplete: 'off', autocapitalize: 'characters', spellcheck: false,
    }) : undefined;
    const remover = criar('button', { type: 'button', textContent: 'Remover' });
    remover.setAttribute('aria-label', cadastrado === undefined ? 'Remover o segredo novo' : `Remover ${cadastrado}`);
    if (!nome) valor.placeholder = 'Deixe vazio para manter';
    const linha = criar('div', { className: 'segredo' });
    linha.append(
      ...(nome ? [comRotulo('Nome', nome), comRotulo('Valor', valor)] : [comRotulo(cadastrado, valor)]), remover,
    );
    const item = { cadastrado, nome, valor, linha };
    remover.addEventListener('click', () => {
      linhas = linhas.filter((outro) => outro !== item);
      if (cadastrado !== undefined) removidos.push(cadastrado);
      linha.remove();
      novo.focus(); // o botão usado some
    });
    linhas.push(item);
    lista.append(linha);
    return item;
  }

  function limpar() {
    linhas = [];
    removidos = [];
    lista.replaceChildren();
  }

  return {
    limpar,
    mostrar(nomes) {
      limpar();
      for (const nome of nomes) acrescentar(nome);
    },
    /** Só o que muda: o valor de cada um, e `null` para o que sai. `undefined` se nada mudou. */
    ler() {
      const mudancas = new Map(removidos.map((nome) => [nome, null]));
      const vistos = new Set();
      for (const { cadastrado, nome, valor } of linhas) {
        const qual = cadastrado ?? nome.value.trim();
        if (!cadastrado && !qual && !valor.value) continue; // a linha que ninguém preencheu
        if (vistos.has(qual)) throw Object.assign(new Error(`O nome ${qual} está repetido.`), { status: 400, campo: 'segredosDeTeste' });
        vistos.add(qual);
        if (!cadastrado || valor.value) mudancas.set(qual, valor.value);
      }
      return mudancas.size > 0 ? Object.fromEntries(mudancas) : undefined;
    },
  };
}

function comRotulo(texto, campo) {
  const area = criar('div', {});
  area.append(criar('label', { htmlFor: campo.id, textContent: texto }), campo);
  return area;
}
