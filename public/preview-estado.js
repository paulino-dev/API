/** Decide o que a página da aplicação faz depois de cada consulta de saúde. */
export function proximoPasso(estavaPronta, estaPronta) {
  if (estavaPronta === estaPronta) return 'nada';
  return estaPronta ? 'recarregar' : 'mostrar';
}
