/** Só mexe no texto que mudou: a troca seria anunciada de novo pelo leitor de tela e desfaria a seleção da pessoa. */
export function escrever(elemento, texto = '') {
  if (elemento.textContent !== texto) elemento.textContent = texto;
}
