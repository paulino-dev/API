import { formasDe, procurarSenha, senhasProcuradas } from '../../agente/src/segredos.ts';

const NOMES = /SENHA|TOKEN|KEY|API_BANCO/; // das variáveis cujo valor não pode aparecer
const FORMAS: [RegExp, string][] = [
  [/\bsk-ant-[\w-]+/g, '***'],
  [/\b(?:gh[a-z]_|github_pat_)\w+/g, '***'],
  [/\bA[KS]IA[A-Z0-9]{8,}/g, '***'],
  [/-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[^]*?(?:-----END [A-Z0-9 ]*PRIVATE KEY-----|$)/g, '***'],
  [/(\w:\/\/)[^\s/@]+@/g, '$1***@'],
  [/\b(Basic|Bearer)\s+[\w.+/=-]+/gi, '$1 ***'],
];

/**
 * Para um texto que ninguém escolheu, como o de uma falha, poder ir para o registro ou a tela. `segredos`: os de teste do
 * projeto. `senhas`: as de demonstração.
 */
export function ocultarSegredos(texto: string, segredos: string[] = [], senhas: string[] = []): string {
  const daPlataforma = Object.entries(process.env).flatMap(([nome, valor]) => (NOMES.test(nome) && valor && valor.length >= 8 ? [valor] : []));
  const valores = [...daPlataforma, ...segredos.flatMap(formasDe)].sort((a, b) => b.length - a.length); // um pode conter outro
  const semValores = valores.reduce((resto, valor) => resto.replaceAll(valor, '***'), texto);
  const semSenhas = senhasProcuradas(senhas).sort((a, b) => b.length - a.length)
    .reduce((resto, senha) => resto.replace(procurarSenha(senha), '***'), semValores);
  return FORMAS.reduce((resto, [forma, troca]) => resto.replace(forma, troca), semSenhas);
}
