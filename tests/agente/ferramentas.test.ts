import { describe, expect, it, vi } from 'vitest';
import { criarFerramentas, definirFerramentas, type Aviso } from '../../agente/src/ferramentas.ts';
import type { Publicador } from '../../agente/src/publicacao.ts';

type Conteudo = { type: string; text?: string; data?: string; mimeType?: string };

function preparar({ publicador = {}, tela = async () => Buffer.from('png'), saida = 'linha', perfis = () => ['Diretor', 'Cliente'], apoio }: {
  publicador?: Record<string, unknown>; tela?: () => Promise<Buffer>; saida?: string; perfis?: () => string[]; apoio?: { nome: string }[];
} = {}) {
  const avisos: Aviso[] = [];
  const captura = { tela: vi.fn(tela) };
  const executar = vi.fn(async () => ({ codigo: 0, saida }));
  const ferramentas = definirFerramentas(publicador as unknown as Publicador, captura, perfis, (a) => avisos.push(a), executar, apoio);
  async function usar(nome: string, entrada: object = {}) {
    const ferramenta = ferramentas.find((f) => f.name === nome)!;
    const resultado = await ferramenta.handler(entrada as never, undefined);
    const conteudo = resultado.content as Conteudo[];
    return { conteudo, texto: conteudo.map((c) => c.text ?? '').join('\n'), erro: resultado.isError ?? false };
  }
  return { usar, avisos, captura, executar, nomes: ferramentas.map((f) => f.name) };
}
const devolve = (valor: unknown) => vi.fn(async () => valor);
const lanca = (mensagem: string) => vi.fn(async () => { throw new Error(mensagem); });

describe('ferramentas do agente', () => {
  it('são cinco, num servidor chamado sala', () => {
    expect(preparar().nomes).toEqual(['publicar', 'desfazer', 'capturar_tela', 'entrar_na_aplicacao', 'ver_registro']);
    const servidor = criarFerramentas({} as Publicador, { tela: async () => Buffer.from('') }, () => [], () => {}, []);
    expect(servidor).toMatchObject({ type: 'sdk', name: 'sala' });
  });

  it('publicar com sucesso gera `publicada`', async () => {
    const publicar = devolve({ situacao: 'publicada' });
    const { usar, avisos } = preparar({ publicador: { publicar } });
    const { erro } = await usar('publicar', { resumo: 'Troca o título' });
    expect(publicar).toHaveBeenCalledWith('Troca o título', expect.any(Function));
    expect(avisos).toEqual(['publicando', 'publicada']);
    expect(erro).toBe(false);
  });

  it.each([
    ['nao-compila', { situacao: 'nao-compila', erros: 'erro CS1002' }, /erro CS1002/, /voltou/],
    ['nao-subiu que voltou', { situacao: 'nao-subiu', registro: 'exceção X', voltou: true }, /versão anterior voltou[^]*exceção X/, /fora do ar/],
    ['nao-subiu que não voltou', { situacao: 'nao-subiu', registro: 'exceção X', voltou: false },
      /fora do ar[^]*continu[^]*publicada[^]*exceção X/, /versão anterior voltou/],
    ['sem-mudanca', { situacao: 'sem-mudanca' }, /nada/i, /voltou/],
  ])('publicar: %s chega ao agente e não gera `publicada`', async (_caso, resultado, contem, naoContem) => {
    const { usar, avisos } = preparar({ publicador: { publicar: devolve(resultado) } });
    const { texto } = await usar('publicar', { resumo: 'x' });
    expect(texto).toMatch(contem);
    expect(texto).not.toMatch(naoContem);
    expect(avisos).toEqual(['publicando']);
  });

  it('desfazer com sucesso gera `desfeita`', async () => {
    const { usar, avisos } = preparar({ publicador: { desfazer: devolve('desfeita') } });
    expect((await usar('desfazer')).erro).toBe(false);
    expect(avisos).toEqual(['desfazendo', 'desfeita']);
  });

  it.each([
    ['nada-a-desfazer', /não há/i], ['falhou', /continua/], ['fora-do-ar', /não está respondendo[^]*avise o cliente/i],
  ])('desfazer: %s não gera `desfeita`', async (resultado, contem) => {
    const { usar, avisos } = preparar({ publicador: { desfazer: devolve(resultado) } });
    expect((await usar('desfazer')).texto).toMatch(contem);
    expect(avisos).toEqual(['desfazendo']);
  });

  it.each([
    [{ volta: 'voltou' }, [{ voltou: true }]], [{ volta: 'nao-voltou', registro: 'linha' }, [{ voltou: false }]], [{ volta: 'nada-mudou' }, []],
  ])('publicação interrompida (%j): a conversa sabe da volta quando ela começa e como terminou', async (resultado, fim) => {
    const publicar = async (_resumo: string, aoVoltar: () => void) => (aoVoltar(), { situacao: 'interrompida', ...resultado });
    const { usar, avisos } = preparar({ publicador: { publicar } });
    expect((await usar('publicar', { resumo: 'x' })).erro).toBe(true);
    expect(avisos).toEqual(['publicando', 'voltando', ...fim]);
  });

  it.each([['publicar', { publicar: lanca('git quebrou') }], ['desfazer', { desfazer: lanca('git quebrou') }]])(
    '%s que lança vira texto para o agente', async (nome, publicador) => {
      const { usar, avisos } = preparar({ publicador });
      const { texto, erro } = await usar(nome, { resumo: 'x' });
      expect(erro).toBe(true);
      expect(texto).toContain('git quebrou');
      expect(avisos).toHaveLength(1);
    });

  it('capturar_tela devolve a imagem', async () => {
    const { usar, avisos, captura } = preparar();
    const { conteudo } = await usar('capturar_tela', { caminho: '/clientes', largura: 'celular' });
    expect(captura.tela).toHaveBeenCalledWith('/clientes', 'celular');
    expect(conteudo).toEqual([{ type: 'image', data: Buffer.from('png').toString('base64'), mimeType: 'image/png' }]);
    expect(avisos).toEqual(['conferindo']);
  });

  it('capturar_tela que falha devolve texto', async () => {
    const { usar } = preparar({ tela: async () => { throw new Error('navegador caiu'); } });
    const { conteudo, texto, erro } = await usar('capturar_tela', { caminho: '/', largura: 'computador' });
    expect(erro).toBe(true);
    expect(conteudo.every((c) => c.type === 'text')).toBe(true);
    expect(texto).toContain('navegador caiu');
  });

  it.each([[{}, 'Diretor'], [{ perfil: 'cliente' }, 'Cliente']])('entrar_na_aplicacao com %j entra como %s', async (entrada, perfil) => {
    const { usar, avisos } = preparar();
    const { texto, erro } = await usar('entrar_na_aplicacao', entrada);
    expect(erro).toBe(false);
    expect(avisos).toEqual([{ entrar: perfil }]);
    expect(texto).toMatch(/Entrar como/); // o caminho para o cliente, se não der certo
  });

  it('entrar_na_aplicacao com perfil que não existe diz quais há', async () => {
    const { usar, avisos } = preparar();
    const { texto, erro } = await usar('entrar_na_aplicacao', { perfil: 'Gerente' });
    expect([erro, avisos]).toEqual([true, []]);
    expect(texto).toMatch(/Diretor, Cliente/);
  });

  it.each([['sem usuários', () => []], ['arquivo ilegível', () => { throw new Error('ilegível'); }]])(
    'entrar_na_aplicacao, %s: explica e não avisa a tela', async (_caso, perfis) => {
      const { usar, avisos } = preparar({ perfis });
      expect((await usar('entrar_na_aplicacao')).erro).toBe(true);
      expect(avisos).toEqual([]);
    });

  it('ver_registro lê as últimas 60 linhas da aplicação', async () => {
    const { usar, executar } = preparar({ saida: 'fim do registro' });
    expect((await usar('ver_registro')).texto).toContain('fim do registro');
    expect(executar).toHaveBeenCalledWith('journalctl -u api-app -n 60 --no-pager -o cat', expect.objectContaining({ limiteMs: expect.any(Number) }));
  });

  it('ver_registro reúne os processos de apoio', async () => {
    const { usar, executar } = preparar({ apoio: [{ nome: 'api' }] });
    await usar('ver_registro');
    expect(executar).toHaveBeenCalledWith('journalctl -u api-app -u api-app-api -n 60 --no-pager -o cat', expect.anything());
  });
});
