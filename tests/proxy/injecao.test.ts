import { describe, expect, it } from 'vitest';
import { injetarScript, TAG_DO_PREVIEW } from '../../src/proxy/injecao.js';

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
