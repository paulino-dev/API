import { describe, expect, it } from 'vitest';
import { injetarScript, TAG_DO_PREVIEW, tagDoPreview } from '../../src/proxy/injecao.js';

describe('injetarScript', () => {
  it('insere a tag antes de </head>', () => {
    expect(injetarScript('<html><head><title>a</title></head><body>b</body></html>'))
      .toBe(`<html><head><title>a</title>${TAG_DO_PREVIEW}</head><body>b</body></html>`);
  });

  it('aceita </HEAD> em maiúsculas', () => {
    expect(injetarScript('<HEAD></HEAD><BODY></BODY>'))
      .toBe(`<HEAD>${TAG_DO_PREVIEW}</HEAD><BODY></BODY>`);
  });

  it('sem </head>, insere antes de </body>', () => {
    expect(injetarScript('<body>b</body>')).toBe(`<body>b${TAG_DO_PREVIEW}</body>`);
  });

  it('sem </head>, usa o último </body>, não o citado num script', () => {
    expect(injetarScript('<body><script>x = "</body>"</script></body>'))
      .toBe(`<body><script>x = "</body>"</script>${TAG_DO_PREVIEW}</body>`);
  });

  it('sem </head> nem </body>, devolve o HTML igual', () => {
    expect(injetarScript('<p>fragmento</p>')).toBe('<p>fragmento</p>');
  });

  it('não insere duas vezes quando a tag já está presente', () => {
    const uma = injetarScript('<head></head>');
    expect(injetarScript(uma)).toBe(uma);
  });
});

it('a tag diz de que sala é a página, e a que já a tem não ganha outra', () => {
  const pagina = injetarScript('<head></head>', '0a1b2c3d');
  expect(pagina).toBe('<head><script type="module" src="/_plataforma/preview.js?sala=0a1b2c3d"></script></head>');
  expect(injetarScript(pagina, '0a1b2c3d')).toBe(pagina);
  expect(tagDoPreview()).toBe(TAG_DO_PREVIEW);
});
