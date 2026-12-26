import { formasDe } from '../../agente/src/segredos.ts';

const NOMES = /SENHA|TOKEN|KEY|API_BANCO/; // das variáveis cujo valor não pode aparecer
const FORMAS: [RegExp, string][] = [
  [/\bsk-ant-[\w-]+/g, '***'],
  [/\b(?:gh[a-z]_|github_pat_)\w+/g, '***'],
  [/(\w:\/\/)[^\s/@]+@/g, '$1***@'],
  [/\b(Basic|Bearer)\s+[\w.+/=-]+/gi, '$1 ***'],
];

const MINIMO_DA_SENHA = 6;
const MINIMO_SO_COM_LETRAS = 16;
const LETRA_OU_NUMERO = /[\p{L}\p{N}_]/u;

/**
 * Das senhas de demonstração, as que dá para procurar num texto. Uma curta, ou só com letras, como "admin" e "postgres", é
 * também uma palavra comum: procurá-la recusaria receitas boas e deixaria os registros ilegíveis.
 */
export function senhasProcuradas(senhas: string[]): string[] {
  return senhas.filter((senha) => {
    const limpa = senha.trim();
    return limpa.length >= (/^\p{L}+$/u.test(limpa) ? MINIMO_SO_COM_LETRAS : MINIMO_DA_SENHA);
  });
}

/** Acha a senha inteira, e não como pedaço de outra palavra. Antes dela pode vir o escape de um JSON ou de um endereço. */
export function procurarSenha(senha: string): RegExp {
  const formas = formasDe(senha).sort((a, b) => b.length - a.length).map((forma) => {
    const antes = LETRA_OU_NUMERO.test(forma[0]!) ? '(?<=^|[^\\p{L}\\p{N}_]|\\\\[nrt]|%[0-9A-F]{2})' : '';
    const depois = LETRA_OU_NUMERO.test(forma.at(-1)!) ? '(?![\\p{L}\\p{N}_])' : '';
    return `${antes}${forma.replace(/[\\^$.*+?()[\]{}|/]/g, '\\$&')}${depois}`;
  });
  return new RegExp(formas.join('|'), 'gu');
}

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
