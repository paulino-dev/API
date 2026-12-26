/**
 * Uma lista só: a das anotações, a das respostas e a do que é escondido. Cada formato vai até onde o serviço o define, porque
 * só o começo também é o de nomes comuns, como `npm_config_registry`, e a anotação recusada se perde.
 */
const FORMATOS = [
  // Pode vir colada, como depois do `\n` escrito de um JSON. Só o começo, no meio de uma palavra, é de um nome, como `disk-ant-build`.
  /sk-ant-[a-z]+\d\d-[\w-]+|(?:(?<![A-Za-z0-9])|(?<=\\[nrt]))sk-ant-\w[\w-]*/,
  /(?<![A-Za-z0-9])gh[pousr]_\w[\w-]*/, /(?<![A-Za-z0-9])github_pat_\d\w+/,
  /(?<![A-Z0-9])AKIA[A-Z0-9]{16}(?![A-Z0-9])/, /(?<![A-Z0-9])ASIA(?=[A-Z]*\d)[A-Z0-9]{16}(?![A-Z0-9])/,
  /\bglpat-[\w-]{20,}/, /\bnpm_[A-Za-z0-9]{36}(?![A-Za-z0-9_])/,
  /\b[srp]k_(?:live|test)_(?=[A-Za-z]*\d)[A-Za-z0-9]{10,}/, /\bwhsec_[A-Za-z0-9+/]{24,}=*/,
  /\bsk-proj-[\w-]{20,}/, /\bsk-(?:svcacct|admin)-(?=[A-Za-z_-]*\d)[\w-]{20,}/, /\bsk-(?=[A-Za-z]*\d)[A-Za-z0-9]{20,}/,
  /\bxox[abceoprs]-(?=[A-Za-z-]*\d)[\w-]{10,}/, /\bxapp-(?=[A-Za-z-]*\d)[\w-]{10,}/,
  /\bxoxd-(?=[A-Za-z_%+/=-]*\d)[\w%+/=-]{10,}/, // o de um cookie, que pode vir codificado
  /\bAIza[\w-]{35}(?![\w-])/, /\bGOCSPX-[\w-]{20,}/, /\bSG\.[\w-]{22}\.[\w-]{43}(?![\w-])/,
  /\beyJ[\w-]{5,}\.[\w-]{5,}(?:\.[\w-]*)*/, // um JWT
];
const CHAVE_PRIVADA = /-----\s*BEGIN [A-Z0-9 ]*PRIVATE KEY/i;
const EM_TODO_O_TEXTO = FORMATOS.map((formato) => new RegExp(formato, 'g'));

export const temFormatoDeChave = (texto: string): boolean => [...FORMATOS, CHAVE_PRIVADA].some((formato) => formato.test(texto));

/** Num texto que ninguém escolheu. As privadas, de várias linhas, são de quem chama. */
export const ocultarChaves = (texto: string): string => EM_TODO_O_TEXTO.reduce((resto, formato) => resto.replace(formato, '***'), texto);
