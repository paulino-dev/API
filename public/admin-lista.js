import { escrever } from './escrever.js';

/**
 * Desenha os itens de `admin-estado.js` numa lista. Cada um mantém o elemento dele: recriá-lo tiraria o foco de quem usa o
 * teclado. `acoes`: pelo nome, `{ rotulo, agir }` ou, se for um link, `{ rotulo, endereco, outraAba }`; recebem o dado que gerou o item.
 * `oQue` completa o rótulo para o leitor de tela. `titulo`: recebe o foco se o item que o tinha sair da lista. `criarQuadro`: a parte que só
 * alguns itens têm, abaixo da situação, `{ elemento, desenhar(descricao) }`.
 */
export function criarLista({ lista, titulo, acoes, copiar, distinguir = () => '', criarQuadro }) {
  const itens = new Map(); // o que está na tela, pelo id

  function desenhar(descricoes, dados, ocupados) {
    const porId = new Map(dados.map((dado) => [dado.id, dado]));
    const comFoco = document.activeElement;
    const donoDoFoco = [...itens.values()].find(({ linha }) => linha.contains(comFoco));
    for (const [id, item] of itens) {
      if (porId.has(id)) continue;
      item.linha.remove();
      itens.delete(id);
    }
    for (const descricao of descricoes) {
      const { id } = descricao;
      if (!itens.has(id)) itens.set(id, criarItem());
      const item = itens.get(id);
      item.dado = porId.get(id);
      desenharItem(item, descricao, ocupados.has(id));
    }
    const naOrdem = descricoes.map(({ id }) => itens.get(id).linha);
    if (naOrdem.some((linha, i) => lista.children[i] !== linha)) {
      lista.append(...naOrdem);
      if (comFoco?.isConnected && comFoco !== document.activeElement) comFoco.focus({ preventScroll: true }); // mudar de lugar tira o foco
    }
    lista.hidden = descricoes.length === 0;
    if (!comFoco || comFoco.isConnected) return;
    if (donoDoFoco?.linha.isConnected) donoDoFoco.titulo.focus({ preventScroll: true }); // só o botão, ou a caixa de texto, saiu
    else titulo.focus();
  }

  function criarItem() {
    const item = {
      linha: criar('li'), titulo: criar('h3'), situacao: criar('p', 'situacao'), textos: criar('div'), linhas: criar('div'), avisos: criar('div'),
      comando: criar('div', 'comando'), codigo: criar('code'), motivo: criar('pre', 'motivo'), acoes: criar('div', 'acoes'), botoes: new Map(),
    };
    item.titulo.tabIndex = -1;
    item.motivo.tabIndex = 0;
    item.motivo.setAttribute('role', 'region');
    item.motivo.setAttribute('aria-label', 'Motivo técnico');
    item.copiar = criarBotao('Copiar', () => copiar(item.codigo.textContent));
    item.comando.append(item.codigo, item.copiar);
    const dados = criar('div');
    item.quadro = criarQuadro?.();
    dados.append(item.titulo, item.situacao, ...(item.quadro ? [item.quadro.elemento] : []), item.textos, item.linhas, item.avisos, item.comando, item.motivo);
    item.linha.append(dados, item.acoes);
    return item;
  }

  function desenharItem(item, descricao, ocupado) {
    item.linha.dataset.estado = descricao.estado;
    escrever(item.titulo, descricao.titulo);
    escrever(item.situacao, descricao.situacao);
    item.quadro?.desenhar(descricao);
    escreverParagrafos(item.textos, descricao.textos, 'texto-do-item');
    escreverParagrafos(item.linhas, descricao.linhas, 'linha');
    escreverParagrafos(item.avisos, descricao.avisos, 'aviso-do-item');
    escrever(item.codigo, descricao.comando);
    item.comando.hidden = !descricao.comando;
    escrever(item.motivo, descricao.motivo);
    item.motivo.hidden = !descricao.motivo;
    const deQual = `: ${descricao.titulo}${distinguir(descricao)}`;
    escrever(item.copiar.querySelector('span'), ` o comando${deQual}`);
    desenharAcoes(item, descricao.acoes, deQual, ocupado);
  }

  function desenharAcoes(item, nomes, deQual, ocupado) {
    if (item.nomes !== nomes.join()) {
      item.nomes = nomes.join();
      for (const [nome, botao] of item.botoes) {
        if (nomes.includes(nome)) continue;
        botao.remove();
        item.botoes.delete(nome);
      }
      for (const nome of nomes) {
        if (item.botoes.has(nome)) continue;
        const { rotulo, agir, endereco, outraAba, principal } = acoes[nome];
        const botao = endereco ? criarLink(rotulo, endereco(item.dado), outraAba) : criarBotao(rotulo, () => agir(item.dado));
        if (principal) botao.className = 'principal';
        item.botoes.set(nome, botao);
      }
      const comFoco = document.activeElement;
      item.acoes.append(...nomes.map((nome) => item.botoes.get(nome)));
      if (comFoco?.isConnected && comFoco !== document.activeElement) comFoco.focus({ preventScroll: true });
    }
    for (const [nome, botao] of item.botoes) {
      escrever(botao.querySelector('span'), `${acoes[nome].oQue ?? ''}${deQual}`);
      botao.disabled = ocupado; // no link, não tem efeito
    }
  }

  return { desenhar, tituloDe: (id) => itens.get(id)?.titulo, primeiroBotao: (id) => itens.get(id)?.botoes.values().next().value };
}

function criar(nome, classe = '') {
  return Object.assign(document.createElement(nome), { className: classe });
}

/** O `span` diz ao leitor de tela de que item é o botão. */
function criarBotao(rotulo, aoClicar) {
  const botao = criar('button');
  botao.type = 'button';
  botao.append(rotulo, criar('span', 'so-leitor'));
  botao.addEventListener('click', aoClicar);
  return botao;
}

function criarLink(rotulo, endereco, outraAba) {
  const link = criar('a', 'botao');
  link.href = endereco;
  if (outraAba) Object.assign(link, { target: '_blank', rel: 'noopener' });
  link.append(rotulo, criar('span', 'so-leitor'));
  return link;
}

function escreverParagrafos(elemento, textos, classe) {
  if (elemento.children.length !== textos.length) elemento.replaceChildren(...textos.map(() => criar('p', classe)));
  textos.forEach((texto, i) => escrever(elemento.children[i], texto));
}
