const NOMES = /SENHA|TOKEN|KEY|API_BANCO/; // das variáveis cujo valor não pode aparecer
const FORMAS: [RegExp, string][] = [
  [/\bsk-ant-[\w-]+/g, '***'],
  [/\b(?:gh[a-z]_|github_pat_)\w+/g, '***'],
  [/(\w:\/\/)[^\s/@]+@/g, '$1***@'],
  [/\b(Basic|Bearer)\s+[\w.+/=-]+/gi, '$1 ***'],
];

/** Para um texto que ninguém escolheu, como o de uma falha inesperada, poder ir para o registro. */
export function ocultarSegredos(texto: string): string {
  const valores = Object.entries(process.env).flatMap(([nome, valor]) => (NOMES.test(nome) && valor && valor.length >= 8 ? [valor] : []));
  const semValores = valores.reduce((resto, valor) => resto.replaceAll(valor, '***'), texto);
  return FORMAS.reduce((resto, [forma, troca]) => resto.replace(forma, troca), semValores);
}
