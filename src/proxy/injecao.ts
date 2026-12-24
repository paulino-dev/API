export const TAG_DO_PREVIEW = '<script type="module" src="/_plataforma/preview.js"></script>';

/** Insere a tag do preview no HTML. Sem `</head>` nem `</body>`, é um fragmento, e volta como veio. */
export function injetarScript(html: string): string {
  if (html.includes(TAG_DO_PREVIEW)) return html;
  // O último </body>: um script da página pode citar "</body>" num texto.
  const posicao = html.match(/<\/head\s*>/i)?.index ?? [...html.matchAll(/<\/body\s*>/gi)].at(-1)?.index;
  if (posicao === undefined) return html;
  return html.slice(0, posicao) + TAG_DO_PREVIEW + html.slice(posicao);
}
