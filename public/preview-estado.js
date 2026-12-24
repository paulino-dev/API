/** Decide o que a página da aplicação faz depois de cada consulta de saúde. */
export function proximoPasso(estavaPronta, estaPronta) {
  if (estavaPronta === estaPronta) return 'nada';
  return estaPronta ? 'recarregar' : 'mostrar';
}

const FALHAS_PARA_FORA = 2;

/** Uma falha isolada pode ser só oscilação da rede, e recarregar apaga o que a pessoa digitava. */
export function avaliarConsulta({ pronta, falhas }, consultaPronta) {
  if (consultaPronta) return { pronta: true, falhas: 0 };
  return { pronta: pronta && falhas + 1 < FALHAS_PARA_FORA, falhas: falhas + 1 };
}
