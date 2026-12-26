import { mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Captura } from '../../agente/src/captura.ts';
import { Imagens, type TelaPedida } from '../../agente/src/imagens.ts';
import { LIMITES_DOS_PONTOS, Pontos, type PedidoDaSala } from '../../agente/src/pontos.ts';

const SEGREDO = 'valor-de-teste-inventado';
const CLIENTES: TelaPedida = { caminho: '/clientes', largura: 'computador' };
const NO_CELULAR: TelaPedida = { caminho: '/clientes', largura: 'celular' };

let pasta: string;
let pontos: Pontos;
let pedidos: PedidoDaSala[];
let versao: string;
let tela: ReturnType<typeof vi.fn<Captura['tela']>>;
let imagens: Imagens;
let registro: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  pasta = mkdtempSync(join(tmpdir(), 'api-imagens-'));
  pedidos = [{ texto: 'mais um telefone' }];
  versao = 'velha';
  tela = vi.fn<Captura['tela']>(async (caminho, largura) => Buffer.from(`${versao} ${caminho} ${largura}`));
  pontos = new Pontos({ pasta, pedidos: () => pedidos, segredos: [SEGREDO], avisar: () => {} });
  imagens = new Imagens({ pasta, captura: { tela }, pontos, segredos: [SEGREDO] });
  registro = vi.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  rmSync(pasta, { recursive: true, force: true });
});

const nuncaDesiste = () => new AbortController().signal;
/** Uma publicação que dá certo. */
async function publicar(telas: TelaPedida[], commit = 'c1') {
  versao = 'velha';
  const mudanca = imagens.comecar(telas);
  await mudanca.antes?.(nuncaDesiste());
  versao = 'nova';
  return mudanca.terminar(commit, 'Segundo telefone');
}
const lida = (...argumentos: Parameters<Imagens['ler']>) => imagens.ler(...argumentos)?.toString();

describe('imagens de uma mudança', () => {
  it('guarda cada tela antes e depois, com o usuário e a página como estão naquela versão', async () => {
    expect(await publicar([CLIENTES, NO_CELULAR])).toBe(1);
    expect(pontos.mudancas).toEqual([{
      numero: 1, commit: 'c1', resumo: 'Segundo telefone', pedido: 'mais um telefone', desfeita: false,
      telas: [{ ...CLIENTES, antes: true, depois: true }, { ...NO_CELULAR, antes: true, depois: true }],
    }]);
    expect([lida(1, 0, 'antes'), lida(1, 0, 'depois')]).toEqual(['velha /clientes computador', 'nova /clientes computador']);
    expect(lida(1, 1, 'depois')).toBe('nova /clientes celular');
    expect(tela).toHaveBeenCalledWith('/clientes', 'computador', { fiel: true });
    for (const [mudanca, posicao] of [[1, 2], [2, 0]] as const) expect(lida(mudanca, posicao, 'antes')).toBeUndefined();
  });

  it('sem telas, não há o que fazer antes, e a mudança é guardada', async () => {
    expect(imagens.comecar([]).antes).toBeUndefined();
    expect(await publicar([])).toBe(1);
    expect(tela).not.toHaveBeenCalled();
  });

  it('leva o pedido que estava em andamento quando a publicação começou, e quem o escreveu', async () => {
    pedidos.push({ texto: 'e um botão verde', autor: 'Bia' });
    const mudanca = imagens.comecar([]);
    pedidos.push({ texto: 'outro assunto' });
    await mudanca.terminar('c1', 'Botão');
    expect(pontos.mudancas[0]).toMatchObject({ pedido: 'e um botão verde', pedidoDe: 'Bia' });
  });

  it('a falha de uma captura só tira aquela imagem, e o motivo no log não traz segredo', async () => {
    tela.mockImplementation(async (caminho) => {
      if ((caminho === '/nova') === (versao === 'velha')) throw new Error(`falhou com ${SEGREDO}`);
      return Buffer.from('png');
    });
    await publicar([{ ...CLIENTES, caminho: '/nova' }, CLIENTES]);
    expect(pontos.mudancas[0]!.telas.map(({ antes, depois }) => [antes, depois])).toEqual([[false, true], [true, false]]);
    expect(lida(1, 0, 'antes')).toBeUndefined();
    expect(registro).toHaveBeenCalled();
    expect(JSON.stringify(registro.mock.calls)).not.toContain(SEGREDO);
  });

  it('acima de 5 MB, conta como falha', async () => {
    tela.mockImplementation(async () => Buffer.alloc(LIMITES_DOS_PONTOS.bytesDaImagem + (versao === 'nova' ? 1 : 0)));
    await publicar([CLIENTES]);
    expect(pontos.mudancas[0]!.telas).toEqual([{ ...CLIENTES, antes: true, depois: false }]);
  });

  it('o que chega depois de acabar o tempo do "antes" não vale: já pode ser a versão nova', async () => {
    const lenta = Promise.withResolvers<Buffer>();
    tela.mockResolvedValueOnce(Buffer.from('a tempo')).mockReturnValueOnce(lenta.promise);
    const parada = new AbortController();
    const mudanca = imagens.comecar([CLIENTES, NO_CELULAR, { ...CLIENTES, caminho: '/outra' }]);
    const antes = mudanca.antes!(parada.signal);
    await vi.waitFor(() => expect(tela).toHaveBeenCalledTimes(2));
    parada.abort();
    await antes;
    lenta.resolve(Buffer.from('tarde'));
    await new Promise((resolver) => setImmediate(resolver));
    expect(tela).toHaveBeenCalledTimes(2);
    await mudanca.terminar('c1', 'x');
    expect(pontos.mudancas[0]!.telas.map(({ antes: ha }) => ha)).toEqual([true, false, false]);
  });

  it('o "depois" espera até 45 s, e a mudança é guardada sem ele', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const mudanca = imagens.comecar([CLIENTES]);
    tela.mockReturnValue(new Promise(() => {}));
    let numero: number | undefined;
    const fim = mudanca.terminar('c1', 'x').then((n) => (numero = n));
    await vi.advanceTimersByTimeAsync(44_999);
    expect(numero).toBeUndefined();
    await vi.advanceTimersByTimeAsync(1);
    await fim;
    expect(pontos.mudancas[0]!.telas).toEqual([{ ...CLIENTES, antes: false, depois: false }]);
  });

  it('com o pedido interrompido, para de capturar e guarda a mudança na hora', async () => {
    tela.mockReturnValue(new Promise(() => {}));
    const mudanca = imagens.comecar([CLIENTES]);
    const antes = mudanca.antes!(nuncaDesiste());
    imagens.desistir();
    await antes;
    expect(await mudanca.terminar('c1', 'x')).toBe(1);
    expect(tela).toHaveBeenCalledOnce();
    versao = 'nova';
    tela.mockResolvedValue(Buffer.from('png'));
    await publicar([CLIENTES], 'c2'); // a seguinte não é afetada
    expect(pontos.mudancas[1]!.telas).toEqual([{ ...CLIENTES, antes: true, depois: true }]);
  });

  it('depois de 200 mudanças com imagem, não há novas; uma sem imagem não conta', async () => {
    const guardar = (vezes: number, antes: boolean) => {
      for (let i = 0; i < vezes; i++) pontos.publicada({ commit: 'c', resumo: 'r', pedido: 'p', telas: [{ ...CLIENTES, antes, depois: false }] });
    };
    guardar(199, true);
    guardar(5, false);
    await publicar([CLIENTES]);
    expect(pontos.mudancas.at(-1)!.telas[0]).toMatchObject({ antes: true, depois: true });
    tela.mockClear();
    await publicar([CLIENTES]);
    expect(tela).not.toHaveBeenCalled();
    expect(pontos.mudancas.at(-1)!.telas).toEqual([{ ...CLIENTES, antes: false, depois: false }]);
  });

  it('sem poder gravar a imagem, a mudança fica sem ela; sem poder gravar a mudança, não lança', async () => {
    writeFileSync(join(pasta, 'imagens'), 'um arquivo no lugar da pasta');
    expect(await publicar([CLIENTES])).toBe(1);
    expect(pontos.mudancas[0]!.telas).toEqual([{ ...CLIENTES, antes: false, depois: false }]);
    vi.spyOn(pontos, 'publicada').mockImplementation(() => { throw new Error('disco cheio'); });
    expect(await publicar([CLIENTES])).toBeUndefined();
    expect(registro).toHaveBeenCalledWith(expect.any(String), 'disco cheio');
  });

  it('a imagem apagada do disco é como se não existisse', async () => {
    await publicar([CLIENTES]);
    for (const nome of readdirSync(join(pasta, 'imagens'))) rmSync(join(pasta, 'imagens', nome));
    expect(imagens.ler(1, 0, 'antes')).toBeUndefined();
  });

  it('confere as telas pedidas antes de publicar', () => {
    expect(imagens.conferir([{ ...CLIENTES, caminho: ' /clientes\n' }, NO_CELULAR, CLIENTES])).toEqual([CLIENTES, NO_CELULAR, CLIENTES]);
    expect(() => imagens.conferir([CLIENTES, CLIENTES, CLIENTES, CLIENTES])).toThrow(/3 telas/);
    for (const caminho of ['clientes', ' ', '//fora.com', '/\\fora.com', '/a b', `/x?t=${SEGREDO}`]) expect(() => imagens.conferir([{ ...CLIENTES, caminho }])).toThrow(/caminho/);
  });
});
