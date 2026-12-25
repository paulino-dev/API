import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { lerPublico, montarPagina, NoFalso } from '../apoio/pagina-falsa.js';

vi.mock('../../public/chat.js', () => ({ criarChat: () => ({ acompanhar() {}, desenhar() {}, aviso: () => '' }) }));

beforeEach(() => {
  vi.resetModules();
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});
const passar = (ms = 0) => vi.advanceTimersByTimeAsync(ms);
const MINUTO = 60_000;

describe('sala.js', () => {
  async function abrir(estado = 'pronta') {
    const sala = { id: '0a1b2c3d', projetoId: 'demo', projetoNome: 'Demo', estado, temposMs: {} };
    const pagina = montarPagina(lerPublico('sala.html'), (caminho) => (caminho === 'sala' ? { dados: sala } : { status: 204 }));
    await import('../../public/sala.js');
    await passar();
    const quadro = () => pagina.elemento('preview').querySelector('iframe');
    /** Uma página da aplicação, que o iframe acabou de carregar. */
    const carregar = (contentDocument: NoFalso | null = new NoFalso('document')) => {
      const contentWindow = new NoFalso('window');
      if (!contentDocument) contentWindow.addEventListener = () => { throw new Error('outra origem'); };
      Object.assign(quadro()!, { contentDocument, contentWindow });
      quadro()!.emitir('load');
      return contentWindow;
    };
    return { ...pagina, sala, quadro, carregar };
  }

  it('avisa do uso na própria tela e dentro da aplicação, a cada página que ela carrega, no máximo uma vez por minuto', async () => {
    const { janela, carregar, usos } = await abrir();
    janela.emitir('pointerdown');
    await passar();
    expect(usos()).toEqual(['POST sala/uso?sala=0a1b2c3d']);
    let avisos = 1;
    const primeira = carregar();
    primeira.emitir('pointerdown');
    await passar();
    expect(usos()).toHaveLength(avisos); // os da tela e os da aplicação são contados juntos
    for (const evento of ['pointerdown', 'keydown', 'wheel', 'touchmove']) {
      await passar(MINUTO);
      primeira.emitir(evento);
      await passar();
      expect(usos(), evento).toHaveLength(++avisos);
    }
    await passar(MINUTO);
    const segunda = carregar();
    segunda.emitir('keydown', { isTrusted: false });
    await passar();
    expect(usos()).toHaveLength(avisos);
    segunda.emitir('keydown');
    await passar();
    expect(usos()).toHaveLength(avisos + 1);
  });

  it('a página de outra origem, a que a pessoa chegou por um link, não quebra a tela', async () => {
    const { carregar, janela, usos } = await abrir();
    expect(() => carregar(null)).not.toThrow();
    janela.emitir('wheel');
    await passar();
    expect(usos()).toHaveLength(1);
  });

  it('desligada: diz que é preciso encerrar, sem "Continuar", e tira a aplicação da tela', async () => {
    const { elemento, quadro, sala } = await abrir();
    expect(quadro()).not.toBeNull();
    sala.estado = 'desligada';
    await passar(5000);
    expect(quadro()).toBeNull();
    expect(elemento('estado').textContent).toBe('Esta sala não pode mais ser retomada. Encerre-a para abrir outra.');
    expect([elemento('abrir').hidden, elemento('encerrar').hidden]).toEqual([true, false]);
  });

  it('pausada: "Continuar" pede a retomada', async () => {
    const { elemento, pedidos } = await abrir('pausada');
    expect([elemento('abrir').hidden, elemento('abrir').textContent]).toEqual([false, 'Continuar']);
    elemento('abrir').emitir('click');
    await passar();
    expect(pedidos).toContain('POST salas/0a1b2c3d/retomar');
  });
});

describe('preview.js', () => {
  let saude: unknown;
  async function abrir() {
    saude = { pronta: true };
    const pagina = montarPagina('', (caminho) => (caminho === 'sala/saude' ? { dados: saude } : { status: 204 }));
    // Aqui, `import.meta.url` vem sem a consulta com que a página pede o módulo.
    vi.stubGlobal('URL', class extends URL {
      constructor(endereco: string, base?: string) {
        super(endereco.endsWith('/preview.js') ? `${endereco}?sala=0a1b2c3d` : endereco, base);
      }
    });
    await import('../../public/preview.js');
    return pagina;
  }

  it('avisa do uso da sala a que a página pertence', async () => {
    const { janela, usos } = await abrir();
    janela.emitir('pointerdown', { isTrusted: false });
    janela.emitir('pointerdown');
    janela.emitir('keydown');
    await passar();
    expect(usos()).toEqual(['POST sala/uso?sala=0a1b2c3d']);
  });

  it.each(['pausada', 'desligada'])('numa aba própria, quando a sala fica %s, recarrega para dar lugar à página da plataforma', async (estado) => {
    const { local } = await abrir();
    await passar(2000);
    expect(local.reload).not.toHaveBeenCalled();
    saude = { pronta: false, [estado]: true };
    await passar(2000);
    expect(local.reload).toHaveBeenCalledOnce();
  });
});

describe('pausada.js', () => {
  const HTML = '<p id="estado"></p><button id="continuar"></button><p id="erro"></p>';
  async function abrir(estado: string, html: string, saude: unknown, retomada: { status: number; dados?: unknown } = { status: 204 }) {
    const respostas = { saude, retomada };
    const pagina = montarPagina(html, (caminho) => (caminho === 'sala/saude' ? { dados: respostas.saude } : respostas.retomada));
    Object.assign(pagina.documento.body.dataset, { sala: '0a1b2c3d', estado });
    await import('../../public/pausada.js');
    return { ...pagina, respostas };
  }

  it('"Continuar" pede a retomada e recarrega; se não der, mostra o motivo e deixa tentar de novo', async () => {
    const { elemento, local, pedidos, respostas } = await abrir('pausada', HTML, { pausada: true }, { status: 409, dados: { erro: 'Sem vaga.' } });
    elemento('continuar').emitir('click');
    expect(elemento('continuar').disabled).toBe(true);
    await passar();
    expect([elemento('erro').textContent, elemento('continuar').disabled]).toEqual(['Sem vaga.', false]);
    expect(local.reload).not.toHaveBeenCalled();
    respostas.retomada = { status: 204 };
    elemento('continuar').emitir('click');
    await passar();
    expect(pedidos).toEqual(Array(2).fill('POST salas/0a1b2c3d/retomar'));
    expect(local.reload).toHaveBeenCalledOnce();
  });

  it.each([['pausada', HTML], ['desligada', '']])('%s: fica enquanto a sala está assim, e recarrega quando muda', async (estado, html) => {
    const { local, respostas } = await abrir(estado, html, { pronta: false, [estado]: true });
    await passar(10_000);
    expect(local.reload).not.toHaveBeenCalled();
    respostas.saude = { pronta: false, [estado === 'pausada' ? 'desligada' : 'pausada']: true };
    await passar(5000);
    expect(local.reload).toHaveBeenCalledOnce();
  });
});
