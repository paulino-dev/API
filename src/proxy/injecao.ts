const PREVIEW = '<script type="module" src="/_plataforma/preview.js';
export const TAG_DO_PREVIEW = tagDoPreview();

/** Com a sala, a página sabe de qual avisar o uso, mesmo que a sessão entre em outra depois. */
export function tagDoPreview(salaId?: string): string {
  return `${PREVIEW}${salaId === undefined ? '' : `?sala=${salaId}`}"></script>`;
}

/** Insere a tag do preview no HTML. Sem `</head>` nem `</body>`, é um fragmento, e volta como veio. */
export function injetarScript(html: string, salaId?: string): string {
  if (html.includes(PREVIEW)) return html;
  // O último </body>: um script da página pode citar "</body>" num texto.
  const posicao = html.match(/<\/head\s*>/i)?.index ?? [...html.matchAll(/<\/body\s*>/gi)].at(-1)?.index;
  if (posicao === undefined) return html;
  return html.slice(0, posicao) + tagDoPreview(salaId) + html.slice(posicao);
}
