import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { lerPublico, montarPagina, NoFalso } from '../apoio/pagina-falsa.js';

vi.mock('../../public/chat.js', () => ({ criarChat: () => ({ acompanhar() {}, desenhar() {}, aviso: () => '', trabalhando: () => false }) }));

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
type Respostas = Record<string, { status?: number; dados?: unknown; texto?: string }>;
// Com a plataforma fora do ar, quem responde é o túnel, em HTML; e a primeira visita recebe a página de aviso dele.
const TUNEL_CAIDO = { status: 404, texto: '<!DOCTYPE html><p>Tunnel not found</p>' };
const AVISO_DO_TUNEL = { status: 200, texto: '<!DOCTYPE html><p>You are about to visit</p>' };
const NAO_ENCONTRADA = { status: 404, dados: { erro: 'Sala não encontrada.' } };
const INDISPONIVEL = 'Esta sala não está disponível. Ela pode ter sido encerrada.';

describe('sala.js', () => {
  async function abrir(estado = 'pronta', { consulta = '?sala=0a1b2c3d', respostas = {} }: { consulta?: string; respostas?: Respostas } = {}) {
    const sala: Record<string, unknown> = { id: '0a1b2c3d', projetoId: 'demo', projetoNome: 'Demo', estado, temposMs: {}, ativa: true };
    const pagina = montarPagina(lerPublico('sala.html'), (caminho, metodo) => respostas[`${metodo} ${caminho}`]
      ?? (caminho === 'sala?sala=0a1b2c3d' ? { dados: sala } : { status: 204 }), consulta);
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

  /** A janela da aplicação em `pagina`, com o que se faz nela. */
  const naPagina = (janela: NoFalso, pagina: string) => {
    const { origin, pathname, search, hash } = new URL(pagina, 'http://sala.invalid');
    return (janela.location = { origin, pathname, search, hash, assign: vi.fn(), reload: vi.fn() });
  };

  it('o campo de endereço leva a outra página sem sair da sala, e mostra a que está aberta', async () => {
    const { elemento, documento, quadro, carregar } = await abrir();
    expect(quadro()!.src).toBe('/');
    expect(elemento('barra').hidden).toBe(false);
    const janela = carregar();
    const local = naPagina(janela, '/clientes?a=1');
    await passar(1000);
    expect(elemento('endereco').value).toBe('/clientes?a=1');

    elemento('endereco').focus();
    elemento('endereco').value = 'http://localhost:8080/swagger/index.html';
    elemento('endereco').emitir('input');
    await passar(1000);
    documento.activeElement = documento.body; // o toque em "Ir" tira o foco antes do envio
    await passar(1000);
    expect(elemento('endereco').value).toBe('http://localhost:8080/swagger/index.html');
    elemento('barra').emitir('submit');
    expect(local.assign).toHaveBeenCalledExactlyOnceWith('/swagger/index.html');

    naPagina(janela, '/swagger/index.html');
    await passar(1000);
    expect(elemento('endereco').value).toBe('/swagger/index.html');
    elemento('barra').emitir('submit');
    expect(janela.location.reload).toHaveBeenCalledOnce();
  });

  it('o endereço de fora é recusado com um aviso, que some no próximo que serve', async () => {
    const { elemento, quadro, carregar } = await abrir();
    const local = naPagina(carregar(), '/');
    elemento('endereco').value = 'https://fora.invalid/';
    elemento('barra').emitir('submit');
    expect(elemento('erro-do-endereco').textContent).toBe('Aqui só abrem páginas desta aplicação, como /clientes.');
    expect(local.assign).not.toHaveBeenCalled();
    Object.defineProperty(quadro()!.contentWindow, 'location', { get() { throw new Error('a pessoa saiu da aplicação'); } });
    elemento('endereco').value = '/clientes';
    elemento('barra').emitir('submit');
    expect(elemento('erro-do-endereco').textContent).toBe('');
    expect(quadro()!.src).toBe('/clientes');
  });

  it('sem uma página inicial, começa pela que a API diz; e, se a pessoa já escolheu outra, fica nela', async () => {
    const comCaminho = async () => {
      const respostas: Record<string, () => Promise<Response>> = {};
      const inicial = new Promise<Response>((resolver) => { respostas.inicial = async () => { const r = new Response('oi', { headers: { 'content-type': 'text/plain' } }); resolver(r); return r; }; });
      const aberta = await abrir('criando');
      const daPlataforma = globalThis.fetch;
      vi.stubGlobal('fetch', (endereco: string, opcoes: RequestInit) => (endereco === 'http://sala.invalid/' ? inicial
        : endereco === 'http://sala.invalid/docs/' ? Promise.resolve(new Response('', { headers: { 'content-type': 'text/html' } })) : daPlataforma(endereco, opcoes)));
      Object.assign(aberta.sala, { estado: 'pronta', caminho: '/docs/' });
      await passar(2000);
      return { ...aberta, responder: respostas.inicial! };
    };
    const primeira = await comCaminho();
    expect(primeira.quadro()!.src).toBeUndefined();
    await primeira.responder();
    await passar();
    expect(primeira.quadro()!.src).toBe('/docs/');

    vi.resetModules();
    const segunda = await comCaminho();
    segunda.elemento('endereco').value = '/minha';
    segunda.elemento('barra').emitir('submit');
    await segunda.responder();
    await passar();
    expect(segunda.quadro()!.src).toBe('/minha');
  });

  it('sem aplicação para mostrar, não há campo de endereço', async () => {
    const { elemento } = await abrir('pausada');
    expect(elemento('barra').hidden).toBe(true);
  });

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

  it('entra na sala do endereço uma vez, e é sempre ela que consulta', async () => {
    const { pedidos, elemento } = await abrir();
    await passar(12_000);
    expect(pedidos.filter((pedido) => pedido.includes('entrar'))).toEqual(['POST salas/0a1b2c3d/entrar']);
    expect(pedidos.indexOf('POST salas/0a1b2c3d/entrar')).toBeLessThan(pedidos.indexOf('GET sala?sala=0a1b2c3d'));
    expect(pedidos.filter((pedido) => pedido === 'GET sala?sala=0a1b2c3d')).toHaveLength(3);
    expect(elemento('estado').textContent).toBe('Pronta');
  });

  it.each<[string, string, Respostas]>([
    ['sem id', '', {}],
    ['com id inválido', '?sala=../x', {}],
    ['de sala encerrada ou de outra pessoa', '?sala=0a1b2c3d', { 'POST salas/0a1b2c3d/entrar': NAO_ENCONTRADA }],
  ])('%s: a mesma mensagem, com o caminho para o início, e não insiste', async (_caso, consulta, respostas) => {
    const { elemento, pedidos, quadro } = await abrir('pronta', { consulta, respostas });
    expect(elemento('estado').textContent).toBe(INDISPONIVEL);
    expect([elemento('ver-salas').hidden, elemento('abrir').hidden, elemento('encerrar').hidden, elemento('erro').hidden]).toEqual([false, true, true, true]);
    expect(quadro()).toBeNull();
    const antes = pedidos.length;
    await passar(30_000);
    expect(pedidos).toHaveLength(antes);
  });

  it('a que acaba com a tela aberta passa à mesma mensagem', async () => {
    const respostas: Respostas = {};
    const { elemento } = await abrir('pronta', { respostas });
    respostas['GET sala?sala=0a1b2c3d'] = NAO_ENCONTRADA;
    await passar(5000);
    expect(elemento('estado').textContent).toBe(INDISPONIVEL);
  });

  it.each([['404 do túnel', TUNEL_CAIDO], ['401 de outro servidor', { status: 401, texto: 'Unauthorized' }], ['200 da página de aviso', AVISO_DO_TUNEL]])(
    '%s não é a plataforma dizendo que a sala acabou: a tela fica, e continua tentando', async (_caso, resposta) => {
      const respostas: Respostas = {};
      const { elemento, quadro, local } = await abrir('pronta', { respostas });
      respostas['GET sala?sala=0a1b2c3d'] = resposta;
      await passar(5000);
      expect([elemento('estado').textContent, elemento('chat').hidden]).toEqual(['Pronta', false]);
      expect(quadro()).not.toBeNull();
      expect(elemento('conexao').textContent).toBe('Sem conexão com a plataforma. Tentando de novo…');
      expect(local.replace).not.toHaveBeenCalled();
      delete respostas['GET sala?sala=0a1b2c3d'];
      await passar(5000);
      expect(elemento('conexao').textContent).toBe('');
    });

  it('o 404 do túnel logo ao abrir também não é definitivo', async () => {
    const respostas: Respostas = { 'POST salas/0a1b2c3d/entrar': TUNEL_CAIDO };
    const { elemento } = await abrir('pronta', { respostas });
    expect(elemento('estado').textContent).toBe('Não foi possível consultar a sala.');
    delete respostas['POST salas/0a1b2c3d/entrar'];
    await passar(5000);
    expect(elemento('estado').textContent).toBe('Pronta');
  });

  it.each([['404 do túnel', TUNEL_CAIDO], ['200 da página de aviso', AVISO_DO_TUNEL]])(
    'encerrar com %s não conta como encerrada: diz que não deu e fica na sala', async (_caso, resposta) => {
      const { elemento, local } = await abrir('pronta', { respostas: { 'DELETE salas/0a1b2c3d': resposta } });
      elemento('confirmacao').returnValue = 'encerrar';
      elemento('confirmacao').emitir('close');
      await passar();
      expect(local.replace).not.toHaveBeenCalled();
      expect([elemento('estado').textContent, elemento('erro').textContent]).toEqual(['Pronta', 'A plataforma não respondeu. Tente de novo.']);
    });

  it('encerrar a que a plataforma diz que já acabou leva ao início', async () => {
    const { elemento, local } = await abrir('pronta', { respostas: { 'DELETE salas/0a1b2c3d': NAO_ENCONTRADA } });
    elemento('confirmacao').returnValue = 'encerrar';
    elemento('confirmacao').emitir('close');
    await passar();
    expect(local.replace).toHaveBeenCalledExactlyOnceWith('/_plataforma/');
  });

  it('os usuários de demonstração são buscados de novo depois de um 404 do túnel', async () => {
    const respostas: Respostas = { 'GET sala/demonstracao?sala=0a1b2c3d': TUNEL_CAIDO };
    const { elemento, sala } = await abrir('criando', { respostas });
    Object.assign(sala, { estado: 'pronta', comDemonstracao: true });
    await passar(2000);
    expect(elemento('demonstracao').hidden).toBe(true);
    respostas['GET sala/demonstracao?sala=0a1b2c3d'] = { dados: { entrar: {}, usuarios: [] } };
    await passar(5000);
    expect(elemento('demonstracao').hidden).toBe(false);
  });

  it('a sessão entrou em outra sala: esta avisa, tira a aplicação e volta a pedido, sem trocar de sala sozinha', async () => {
    const { elemento, sala, quadro, pedidos } = await abrir();
    sala.ativa = false;
    await passar(5000);
    expect([elemento('estado').textContent, elemento('abrir').textContent]).toEqual(['Você abriu outra sala neste navegador.', 'Voltar para esta']);
    expect(quadro()).toBeNull();
    expect(pedidos.filter((pedido) => pedido.includes('entrar'))).toHaveLength(1);
    elemento('abrir').emitir('click');
    sala.ativa = true;
    await passar();
    expect(pedidos.filter((pedido) => pedido.includes('entrar'))).toHaveLength(2);
    expect(elemento('estado').textContent).toBe('Pronta');
  });

  it('encerrar é da sala do endereço, e leva ao início', async () => {
    const { elemento, pedidos, local } = await abrir();
    elemento('confirmacao').returnValue = 'encerrar';
    elemento('confirmacao').emitir('close');
    await passar();
    expect(pedidos).toContain('DELETE salas/0a1b2c3d');
    expect(local.replace).toHaveBeenCalledExactlyOnceWith('/_plataforma/');
  });

  it.each([['guardadas', ''], ['nenhuma', ''], ['nao-guardadas', '?sem-copia']])('alterações %s: o início fica sabendo', async (alteracoes, consulta) => {
    const { elemento, local } = await abrir('pronta', { respostas: { 'DELETE salas/0a1b2c3d': { dados: { alteracoes } } } });
    elemento('confirmacao').returnValue = 'encerrar';
    elemento('confirmacao').emitir('close');
    await passar();
    expect(local.replace).toHaveBeenCalledExactlyOnceWith(`/_plataforma/${consulta}`);
  });

  it('falhou: "Tentar de novo" encerra, abre outra e vai para ela; sem vaga, diz o motivo e o caminho', async () => {
    const respostas: Respostas = { 'POST salas': { dados: { id: 'bbbbbbb2' } } };
    const { elemento, pedidos, local } = await abrir('falhou', { respostas });
    expect(elemento('estado').textContent).toBe('Não foi possível abrir a sala. Tente de novo ou fale com a equipe.');
    expect(elemento('motivo').hidden).toBe(true);
    elemento('abrir').emitir('click');
    await passar();
    expect(pedidos.filter((pedido) => /^(DELETE|POST salas$)/.test(pedido))).toEqual(['DELETE salas/0a1b2c3d', 'POST salas']);
    expect(local.replace).toHaveBeenCalledExactlyOnceWith('/_plataforma/sala.html?sala=bbbbbbb2');

    vi.resetModules();
    const semVaga = await abrir('falhou', { respostas: { 'POST salas': { status: 409, dados: { erro: 'Sem vaga.' } } } });
    semVaga.elemento('abrir').emitir('click');
    await passar();
    expect([semVaga.elemento('erro').textContent, semVaga.elemento('estado').textContent]).toEqual(['Sem vaga.', INDISPONIVEL]);
    expect(semVaga.elemento('ver-salas').hidden).toBe(false);
  });

  it('a sessão que acabou leva à entrada, com a volta para esta sala', async () => {
    const { local } = await abrir('pronta', { respostas: { 'POST salas/0a1b2c3d/entrar': { status: 401, dados: { erro: 'x' } } } });
    expect(local.replace).toHaveBeenCalledWith(`/_plataforma/entrar.html?volta=${encodeURIComponent('/?sala=0a1b2c3d')}`);
  });
});

describe('inicio.js', () => {
  const PROJETOS = [{ id: 'demo', nome: 'Demo' }, { id: 'b', nome: '<b>Outro</b>' }];
  const daPessoa = (id: string, estado: string): Record<string, unknown> => ({ id, projetoId: 'demo', projetoNome: 'Demo', estado, usadaEm: '', minha: true });
  async function abrir(salas: ReturnType<typeof daPessoa>[] = [], outros: Record<string, unknown> = {}, respostas: Respostas = {}, consulta = '') {
    const dados = { salas, projetos: PROJETOS.slice(0, 1), semVaga: false, ...outros };
    const pagina = montarPagina(lerPublico('inicio.html'), (caminho, metodo) => respostas[`${metodo} ${caminho}`]
      ?? (caminho === 'salas' && metodo === 'GET' ? { dados } : caminho === 'sessao' && metodo === 'GET' ? { dados: { nome: 'Ana', papel: 'cliente' } } : { status: 204 }), consulta);
    await import('../../public/inicio.js');
    await passar();
    const linhas = () => pagina.elemento('salas').children;
    const botoes = (i = 0): NoFalso[] => linhas()[i]!.children[1]!.children;
    return { ...pagina, dados, respostas, linhas, botoes };
  }

  it('mostra a pessoa e as salas dela, e cada uma leva ao próprio endereço, sem entrar sozinha', async () => {
    const { elemento, linhas, botoes, pedidos, local } = await abrir([daPessoa('0a1b2c3d', 'pronta')]);
    const [navegacao, nome, sair] = elemento('cabecalho').children;
    expect([navegacao!.children[0]!.href, nome!.textContent, sair!.textContent]).toEqual(['/_plataforma/', 'Ana', 'Sair']);
    expect(linhas()).toHaveLength(1);
    expect([botoes()[0]!.nome, botoes()[0]!.textContent, botoes()[0]!.href]).toEqual(['a', 'Entrar', '/_plataforma/sala.html?sala=0a1b2c3d']);
    expect([local.assign.mock.calls, local.replace.mock.calls]).toEqual([[], []]);
    expect(pedidos.sort()).toEqual(['GET salas', 'GET sessao']);
  });

  it('muda sozinha quando a sala termina de abrir, no mesmo elemento, e avisa o leitor de tela', async () => {
    const { elemento, dados, linhas, botoes, documento, pedidos } = await abrir([daPessoa('0a1b2c3d', 'criando')]);
    const [linha, botao] = [linhas()[0], botoes()[0]];
    botao!.focus();
    dados.salas = [daPessoa('0a1b2c3d', 'pronta')];
    await passar(3000);
    expect([linhas()[0] === linha, botoes()[0] === botao, documento.activeElement === botao]).toEqual([true, true, true]);
    expect(linha!.dataset.estado).toBe('pronta');
    expect(elemento('anuncio').textContent).toBe('Demo: Pronta para usar.');
    pedidos.splice(0);
    documento.hidden = true;
    await passar(60_000);
    expect(pedidos.length).toBeLessThanOrEqual(1); // a que já estava marcada
  });

  it('"Continuar" retoma e entra; se não der, mostra o motivo e deixa tentar de novo', async () => {
    const recusa = { status: 409, dados: { erro: 'Não há capacidade.' } };
    const { elemento, botoes, local, pedidos, respostas } = await abrir([daPessoa('0a1b2c3d', 'pausada')], {}, { 'POST salas/0a1b2c3d/retomar': recusa });
    expect(botoes().map(({ textContent }) => textContent)).toEqual(['Continuar']);
    botoes()[0]!.emitir('click');
    expect([botoes()[0]!.disabled, elemento('andamento').textContent]).toEqual([true, 'Retomando a sala…']);
    await passar();
    expect([elemento('erro').textContent, botoes()[0]!.disabled, local.assign.mock.calls]).toEqual(['Não há capacidade.', false, []]);
    delete respostas['POST salas/0a1b2c3d/retomar'];
    botoes()[0]!.emitir('click');
    await passar();
    expect(pedidos.filter((pedido) => pedido.startsWith('POST'))).toHaveLength(2);
    expect(local.assign).toHaveBeenCalledExactlyOnceWith('/_plataforma/sala.html?sala=0a1b2c3d');
  });

  it('a desligada só é encerrada depois de confirmar; a que falhou pode ser tentada de novo ou encerrada', async () => {
    const { elemento, botoes, pedidos, local, dados } = await abrir(
      [daPessoa('0000000a', 'desligada'), daPessoa('0000000b', 'falhou')], {}, { 'POST salas': { dados: { id: 'bbbbbbb2' } } },
    );
    expect([botoes(0), botoes(1)].map((lista) => lista.map(({ textContent }) => textContent))).toEqual([['Encerrar sala'], ['Tentar de novo', 'Encerrar sala']]);
    const alteracoes = () => pedidos.filter((pedido) => !pedido.startsWith('GET'));
    botoes(0)[0]!.emitir('click');
    elemento('confirmacao').returnValue = 'cancelar';
    elemento('confirmacao').emitir('close');
    await passar();
    expect(alteracoes()).toEqual([]);
    botoes(0)[0]!.emitir('click');
    dados.salas = dados.salas.slice(1);
    elemento('confirmacao').returnValue = 'encerrar';
    elemento('confirmacao').emitir('close');
    await passar();
    expect(alteracoes()).toEqual(['DELETE salas/0000000a']);
    botoes(0)[0]!.emitir('click');
    await passar();
    expect(alteracoes().slice(1)).toEqual(['DELETE salas/0000000b', 'POST salas']);
    expect(local.assign).toHaveBeenCalledExactlyOnceWith('/_plataforma/sala.html?sala=bbbbbbb2');
  });

  it.each([[2, 1, 'Há 2 pontos não enviados e 1 mudança fora da lista.', false], [undefined, undefined, '', true]])('ao encerrar, com %s pontos e %s mudanças pendentes', async (pontosPendentes, mudancasForaDaLista, frase, escondida) => {
    const { elemento, botoes } = await abrir([{ ...daPessoa('0000000a', 'desligada'), pontosPendentes, mudancasForaDaLista }]);
    botoes()[0]!.emitir('click');
    expect([elemento('confirmacao').open, elemento('pendencias').textContent, elemento('pendencias').hidden]).toEqual([true, frase, escondida]);
  });

  const SEM_COPIA = 'A sala foi encerrada, mas não foi possível guardar uma cópia das alterações.';

  it('quem volta da sala encerrada sem cópia lê o aviso, que fica nas atualizações e não se repete ao recarregar', async () => {
    const { elemento, local, botoes } = await abrir([daPessoa('0a1b2c3d', 'pausada')], {}, {}, '?sem-copia');
    expect(elemento('sem-copia').textContent).toBe(SEM_COPIA);
    expect(local.search).toBe('');
    await passar(30_000);
    expect(elemento('sem-copia').textContent).toBe(SEM_COPIA);
    botoes()[0]!.emitir('click'); // a ação seguinte já é outro assunto
    expect(elemento('sem-copia').textContent).toBe('');
  });

  it.each([['nao-guardadas', SEM_COPIA], ['guardadas', ''], ['nenhuma', '']])('encerrar daqui, com alterações %s', async (alteracoes, aviso) => {
    const { elemento, botoes } = await abrir([daPessoa('0000000a', 'desligada')], {}, { 'DELETE salas/0000000a': { dados: { alteracoes } } });
    botoes()[0]!.emitir('click');
    elemento('confirmacao').returnValue = 'encerrar';
    elemento('confirmacao').emitir('close');
    await passar(30_000);
    expect([elemento('sem-copia').textContent, elemento('erro').textContent]).toEqual([aviso, '']);
  });

  it('a sala com foco que muda de "Entrar" para "Continuar" passa o foco ao botão novo, e não ao título', async () => {
    const { dados, botoes, documento } = await abrir([daPessoa('0000000a', 'pronta'), daPessoa('0000000b', 'pronta')]);
    botoes(1)[0]!.focus();
    dados.salas = [daPessoa('0000000a', 'pronta'), daPessoa('0000000b', 'pausada')];
    await passar(10_000);
    expect(botoes(1)[0]!.textContent).toBe('Continuar');
    expect(documento.activeElement).toBe(botoes(1)[0]);
  });

  it('o mesmo quando ela muda durante uma ação', async () => {
    const { dados, botoes, documento } = await abrir([daPessoa('0000000a', 'pausada')], {}, { 'POST salas/0000000a/retomar': { status: 409, dados: { erro: 'x' } } });
    botoes()[0]!.focus();
    dados.salas = [daPessoa('0000000a', 'desligada')];
    botoes()[0]!.emitir('click');
    await passar();
    expect(botoes()[0]!.textContent).toBe('Encerrar sala');
    expect(documento.activeElement).toBe(botoes()[0]);
  });

  it('"Entrar" não leva a lugar nenhum durante uma ação, sem perder o foco, e volta depois dela', async () => {
    const { botoes, local } = await abrir(
      [daPessoa('0000000a', 'pronta'), daPessoa('0000000b', 'pausada')], {}, { 'POST salas/0000000b/retomar': { status: 409, dados: { erro: 'x' } } },
    );
    const link = botoes(0)[0]!;
    expect(link.href).toBe('/_plataforma/sala.html?sala=0000000a');
    botoes(1)[0]!.emitir('click');
    // Sem endereço, nem o mouse, nem o teclado, nem o menu do navegador o abrem.
    expect([link.atributos.get('aria-disabled'), link.href, link.atributos.get('tabindex'), link.atributos.get('role')]).toEqual(['true', undefined, '0', 'link']);
    await passar();
    expect([link.atributos.has('aria-disabled'), link.href]).toEqual([false, '/_plataforma/sala.html?sala=0000000a']);
    expect(local.assign).not.toHaveBeenCalled();
  });

  it('duas salas do mesmo projeto se distinguem pela data de abertura, na tela e no nome do botão', async () => {
    const em = (minuto: number) => new Date(2026, 11, 25, 14, minuto).toISOString();
    const { linhas, botoes, dados } = await abrir([{ ...daPessoa('0000000a', 'pronta'), criadaEm: em(30) }]);
    const lido = () => botoes().map((botao) => botao.children[0]!.textContent);
    expect(lido()).toEqual([': Demo']);
    dados.salas = [{ ...daPessoa('0000000a', 'pronta'), criadaEm: em(30) }, { ...daPessoa('0000000b', 'pronta'), criadaEm: em(45) }];
    await passar(10_000);
    expect(lido()).toEqual([': Demo, aberta em 25/12/2026 às 14:30']);
    expect(botoes(1)[0]!.children[0]!.textContent).toBe(': Demo, aberta em 25/12/2026 às 14:45');
    expect(linhas().map((linha) => linha.children[0]!.children.map(({ textContent }) => textContent)).flat()).toContain('Aberta em 25/12/2026 às 14:45');
  });

  it('com um projeto, abre sem escolha; com mais, a pessoa escolhe, e a escolha sobrevive à atualização', async () => {
    const { elemento, local } = await abrir([], {}, { 'POST salas': { dados: { id: 'bbbbbbb2' } } });
    expect([elemento('escolha').hidden, elemento('unico').textContent]).toEqual([true, 'Demo']);
    elemento('abertura').emitir('submit');
    await passar();
    expect(local.assign).toHaveBeenCalledExactlyOnceWith('/_plataforma/sala.html?sala=bbbbbbb2');
    vi.resetModules();
    const varios = await abrir([], { projetos: PROJETOS });
    expect([varios.elemento('escolha').hidden, varios.elemento('unico').hidden]).toEqual([false, true]);
    expect(varios.elemento('projeto').children.map(({ textContent }) => textContent)).toEqual(['Demo', '<b>Outro</b>']);
    varios.elemento('projeto').value = 'b';
    varios.dados.projetos = [...PROJETOS, { id: 'c', nome: 'C' }];
    await passar(10_000);
    expect([varios.elemento('projeto').children.length, varios.elemento('projeto').value]).toEqual([3, 'b']);
  });

  it('sem vaga, explica e não deixa abrir, até surgir uma', async () => {
    const { elemento, dados, linhas, pedidos } = await abrir([daPessoa('0a1b2c3d', 'pronta')], { semVaga: true });
    expect([elemento('abrir').disabled, elemento('vagas').hidden, linhas().length]).toEqual([true, false, 1]);
    elemento('abertura').emitir('submit');
    await passar();
    expect(pedidos).not.toContain('POST salas');
    dados.semVaga = false;
    await passar(10_000);
    expect([elemento('abrir').disabled, elemento('vagas').hidden]).toEqual([false, true]);
  });

  it('sem projeto, diz com quem falar; sem conexão, mantém o que já mostrava', async () => {
    const { elemento, linhas, respostas } = await abrir([], { projetos: [] });
    expect([elemento('mensagem').textContent, elemento('abertura').hidden]).toEqual(['Você ainda não tem acesso a nenhum projeto. Fale com a equipe.', true]);
    vi.resetModules();
    const outra = await abrir([daPessoa('0a1b2c3d', 'pronta')]);
    outra.respostas['GET salas'] = { status: 503, dados: { erro: 'Não foi possível consultar.' } };
    await passar(10_000);
    expect([outra.elemento('aviso').textContent, outra.linhas().length]).toEqual(['Não foi possível consultar.', 1]);
    expect([linhas().length, respostas]).toEqual([0, {}]);
  });

  it('"Sair" encerra a sessão e leva à entrada; se não der, diz', async () => {
    const { elemento, local, respostas } = await abrir([], {}, { 'DELETE sessao': { status: 503, dados: { erro: 'Sem banco.' } } });
    const [, , sair, erro] = elemento('cabecalho').children;
    sair!.emitir('click');
    await passar();
    expect([erro!.textContent, sair!.disabled, local.replace.mock.calls]).toEqual(['Sem banco.', false, []]);
    respostas['DELETE sessao'] = { status: 204 };
    sair!.emitir('click');
    await passar();
    expect(local.replace).toHaveBeenCalledExactlyOnceWith('/_plataforma/entrar.html');
  });

  it('dentro do preview, não desenha: volta a pedir a aplicação', async () => {
    const pagina = montarPagina(lerPublico('inicio.html'), () => ({ status: 204 }));
    pagina.janela.parent = new NoFalso('window');
    await import('../../public/inicio.js');
    await passar(1000);
    expect([pagina.pedidos, pagina.local.replace.mock.calls]).toEqual([[], [['/']]]);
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
