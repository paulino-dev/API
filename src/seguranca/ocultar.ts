const NOMES = /SENHA|TOKEN|KEY|API_BANCO/; // das variáveis cujo valor não pode aparecer
const FORMAS: [RegExp, string][] = [
  [/\bsk-ant-[\w-]+/g, '***'],
  [/\b(?:gh[a-z]_|github_pat_)\w+/g, '***'],
  [/(\w:\/\/)[^\s/@]+@/g, '$1***@'],
  [/\b(Basic|Bearer)\s+[\w.+/=-]+/gi, '$1 ***'],
];

/** Para um texto que ninguém escolheu, como o de uma falha, poder ir para o registro ou a tela. `segredos`: os de teste do projeto. */
export function ocultarSegredos(texto: string, segredos: string[] = []): string {
  const daPlataforma = Object.entries(process.env).flatMap(([nome, valor]) => (NOMES.test(nome) && valor && valor.length >= 8 ? [valor] : []));
  const valores = [...daPlataforma, ...segredos.flatMap(formasDe)].sort((a, b) => b.length - a.length); // um pode conter outro
  const semValores = valores.reduce((resto, valor) => resto.replaceAll(valor, '***'), texto);
  return FORMAS.reduce((resto, [forma, troca]) => resto.replace(forma, troca), semValores);
}

/** Como ele aparece num texto, num endereço e num JSON. */
function formasDe(segredo: string): string[] {
  const limpo = segredo.trim();
  return limpo ? [limpo, encodeURIComponent(limpo), JSON.stringify(limpo).slice(1, -1)] : [];
}
