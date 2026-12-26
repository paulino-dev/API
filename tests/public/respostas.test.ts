// Quem lê o status fora de `pedir` também só o leva a sério se a resposta for da plataforma, e não do túnel.
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { lerPublico, montarPagina, NoFalso } from '../apoio/pagina-falsa.js';

type Resposta = { status?: number; dados?: unknown; texto?: string };
const HTML = '<!DOCTYPE html><p>túnel</p>';
const DO_TUNEL: [string, Resposta][] = [
  ['404 do túnel', { status: 404, texto: HTML }], ['401 em HTML', { status: 401, texto: HTML }], ['200 da página de aviso', { status: 200, texto: HTML }],
];
const RECUSA = { status: 404, dados: { erro: 'Não encontrado.' } };

beforeEach(() => {
  vi.resetModules();
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});
const passar = (ms = 0) => vi.advanceTimersByTimeAsync(ms);

const PAUSADA = '<p id="estado"></p><button id="continuar"></button><p id="erro"></p>';
async function abrirPausada(responder: () => Resposta) {
  const pagina = montarPagina(PAUSADA, responder);
  pagina.documento.body.dataset = { sala: '0a1b2c3d', estado: 'pausada' };
  await import('../../public/pausada.js');
  return pagina;
}

it.each(DO_TUNEL)('página da pausada, %s: não recarrega, nem ao conferir nem ao continuar', async (_caso, resposta) => {
  const { elemento, local } = await abrirPausada(() => resposta);
  await passar(5000);
  elemento('continuar').emitir('click');
  await passar();
  expect(local.reload).not.toHaveBeenCalled();
  expect([elemento('erro').textContent, elemento('continuar').disabled]).toEqual(['A plataforma não respondeu. Tente de novo.', false]);
});

it('página da pausada: recarrega com o 404 da plataforma, e depois de retomar', async () => {
  const { local } = await abrirPausada(() => RECUSA);
  await passar(5000);
  expect(local.reload).toHaveBeenCalledOnce();
  vi.resetModules();
  const outra = await abrirPausada(() => ({ status: 204 }));
  outra.elemento('continuar').emitir('click');
  await passar();
  expect(outra.local.reload).toHaveBeenCalledOnce();
});

it.each(DO_TUNEL)('dentro da aplicação, %s: não a recarrega, e continua conferindo', async (_caso, resposta) => {
  let atual: Resposta = resposta;
  const { local, pedidos } = montarPagina('', () => atual);
  await import('../../public/preview.js');
  await passar(2000);
  expect([pedidos.length, local.reload.mock.calls.length]).toEqual([1, 0]);
  atual = RECUSA;
  await passar(2000);
  expect([pedidos.length, local.reload.mock.calls.length]).toEqual([2, 1]);
});

it.each(DO_TUNEL)('entrada, %s: não leva a lugar nenhum e diz que não há conexão', async (_caso, resposta) => {
  let atual: Resposta = resposta;
  const { elemento, local } = montarPagina(lerPublico('entrar.html'), () => atual);
  elemento('senha').select = () => {};
  await import('../../public/entrar-na-plataforma.js');
  elemento('formulario').emitir('submit');
  await passar();
  expect(local.replace).not.toHaveBeenCalled();
  expect(elemento('erro').textContent).toBe('Sem conexão com a plataforma. Tente de novo.');
  atual = { status: 401, dados: { erro: 'E-mail ou senha incorretos.' } };
  elemento('formulario').emitir('submit');
  await passar();
  expect(elemento('erro').textContent).toBe('E-mail ou senha incorretos.');
  atual = { dados: { nome: 'Ana' } };
  elemento('formulario').emitir('submit');
  await passar();
  expect(local.replace).toHaveBeenCalledOnce();
});

it.each(DO_TUNEL)('aviso de uso, %s: não conta como recebido, e é repetido', async (_caso, resposta) => {
  const { janela, usos } = montarPagina('', () => resposta);
  const { acompanharUso } = await import('../../public/uso.js');
  acompanharUso(janela, () => '0a1b2c3d');
  janela.emitir('keydown');
  await passar(5000);
  janela.emitir('keydown');
  expect(usos()).toHaveLength(2);
});

it.each([...DO_TUNEL, ['202 da plataforma', { status: 202, texto: '' }] as [string, Resposta], ['409 da plataforma', { status: 409, dados: { erro: 'O agente está ocupado.' } }] as [string, Resposta]])(
  'chat, envio com %s', async (_caso, resposta) => {
    const { elemento } = montarPagina(lerPublico('sala.html'), () => resposta);
    const fontes: NoFalso[] = [];
    class FonteFalsa extends NoFalso { constructor() { super('fonte'); fontes.push(this); } }
    vi.stubGlobal('EventSource', FonteFalsa);
    vi.stubGlobal('ResizeObserver', class { observe() {} });
    vi.stubGlobal('matchMedia', () => ({ matches: false }));
    vi.stubGlobal('requestAnimationFrame', (desenhar: () => void) => setTimeout(desenhar));
    for (const id of ['campo', 'enviar']) Object.assign(elemento(id), { value: '', style: {}, classList: { toggle() {} } });
    const { criarChat } = await import('../../public/chat.js');
    const conferirSala = vi.fn();
    const chat = criarChat({ agora: Date.now, conferirSala, aoPublicar() {}, aoTerminar() {}, aoEntrar() {}, aoMudarPontos() {}, aoMudarAndamento() {} });
    chat.acompanhar('0a1b2c3d');
    fontes[0]!.onopen();
    await passar(1000);
    elemento('campo').value = 'Mude o título';
    elemento('campo').emitir('input');
    await passar(1000);
    elemento('formulario').emitir('submit');
    await passar(100);
    // A recusa da plataforma vale na hora; sem resposta dela, espera o evento, porque o pedido pode ter chegado.
    const recusado = resposta.status === 409;
    expect(chat.aviso()).toBe(recusado ? 'O agente está ocupado.' : '');
    expect(conferirSala).toHaveBeenCalledTimes(recusado ? 1 : 0);
    await passar(4000);
    const doTunel = resposta.texto === HTML;
    if (!recusado) expect(chat.aviso()).toBe(doTunel ? 'Não foi possível enviar. Confira a conexão e tente de novo.' : '');
  });
