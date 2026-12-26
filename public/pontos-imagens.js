import { escrever } from './escrever.js';
import { criar } from './partes.js';

const MOMENTOS = [['antes', 'Antes'], ['depois', 'Depois']];

/** O antes e o depois de um ponto. A ampliada abre no diálogo que a página tem para isso. */
export function criarImagens() {
  const elemento = criar('div', 'imagens');
  let ponto;
  const quadros = MOMENTOS.map(([momento, rotulo]) => {
    const quadro = { momento, rotulo, figura: criar('figure'), imagem: criar('img'), botao: criar('button'), falta: criar('p') };
    const { figura, imagem, botao, falta } = quadro;
    const legenda = criar('figcaption');
    legenda.textContent = rotulo;
    botao.type = 'button';
    imagem.loading = 'lazy';
    botao.append(imagem);
    botao.addEventListener('click', () => ampliar(ponto, rotulo, imagem.src));
    falta.textContent = 'A imagem não pôde ser aberta.';
    falta.hidden = true;
    imagem.addEventListener('error', () => {
      botao.hidden = true;
      falta.hidden = false;
    });
    figura.append(legenda, botao, falta);
    elemento.append(figura);
    return quadro;
  });
  return {
    elemento,
    desenhar(atual, salaId) {
      ponto = atual;
      for (const quadro of quadros) desenharQuadro(quadro, ponto, salaId);
      elemento.hidden = quadros.every(({ momento }) => !ponto[momento]);
    },
  };
}

function desenharQuadro({ momento, rotulo, figura, imagem, botao, falta }, ponto, salaId) {
  const onde = ponto[momento];
  figura.hidden = !onde;
  if (!onde) return;
  const consulta = new URLSearchParams({ sala: salaId, mudanca: onde.mudanca, tela: onde.tela, momento });
  const endereco = `${location.origin}/_plataforma/api/sala/pontos/imagem?${consulta}`;
  imagem.alt = `${rotulo} da mudança, ampliar: ${ponto.titulo}`;
  if (imagem.src === endereco) return;
  imagem.src = endereco;
  botao.hidden = false;
  falta.hidden = true;
}

function ampliar({ titulo }, momento, endereco) {
  const porId = (id) => document.getElementById(id);
  escrever(porId('titulo-da-ampliada'), `${momento}: ${titulo}`);
  Object.assign(porId('imagem-ampliada'), { src: endereco, alt: `${momento} da mudança` });
  porId('ampliada').showModal();
}
