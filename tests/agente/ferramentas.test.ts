import { describe, expect, it, vi } from 'vitest';
import { criarFerramentas, definirFerramentas, type Aviso } from '../../agente/src/ferramentas.ts';
import type { MudancaEmAndamento, TelaPedida } from '../../agente/src/imagens.ts';
import type { PontoAfetado } from '../../agente/src/pontos.ts';
import type { Publicador } from '../../agente/src/publicacao.ts';

type Conteudo = { type: string; text?: string; data?: string; mimeType?: string };

function preparar({ publicador = {}, tela = async () => Buffer.from('png'), saida = 'linha', perfis = () => ['Diretor', 'Cliente'], apoio, numero = 3, afetados = () => [], conferir = (telas) => telas }: {
  numero?: number; afetados?: () => PontoAfetado[]; conferir?: (telas: TelaPedida[]) => TelaPedida[];
  publicador?: Record<string, unknown>; tela?: () => Promise<Buffer>; saida?: string; perfis?: () => string[]; apoio?: { nome: string }[];
} = {}) {
  const avisos: Aviso[] = [];
  const captura = { tela: vi.fn(tela) };
  const executar = vi.fn(async () => ({ codigo: 0, saida }));
  const antes = async () => {};
  const terminar = vi.fn<MudancaEmAndamento['terminar']>(async () => (avisos.push('guardada' as Aviso), numero || undefined));
  const mudancas = {
    conferir: vi.fn(conferir), comecar: vi.fn((telas: TelaPedida[]): MudancaEmAndamento => ({ ...(telas.length > 0 && { antes }), terminar })), desfeita: vi.fn(afetados),
  };
  const ferramentas = definirFerramentas(publicador as unknown as Publicador, captura, perfis, (a) => avisos.push(a), mudancas, executar, apoio);
  async function usar(nome: string, entrada: object = {}) {
    const ferramenta = ferramentas.find((f) => f.name === nome)!;
    const resultado = await ferramenta.handler(entrada as never, undefined);
    const conteudo = resultado.content as Conteudo[];
    return { conteudo, texto: conteudo.map((c) => c.text ?? '').join('\n'), erro: resultado.isError ?? false };
  }
  return { usar, avisos, captura, mudancas, antes, terminar, executar, nomes: ferramentas.map((f) => f.name) };
}
const devolve = (valor: unknown) => vi.fn(async () => valor);
const lanca = (mensagem: string) => vi.fn(async () => { throw new Error(mensagem); });

describe('ferramentas do agente', () => {
  it('são cinco, num servidor chamado sala', () => {
    expect(preparar().nomes).toEqual(['publicar', 'desfazer', 'capturar_tela', 'entrar_na_aplicacao', 'ver_registro']);
    const servidor = criarFerramentas({} as Publicador, { tela: async () => Buffer.from('') }, () => [], () => {}, { conferir: (telas) => telas, comecar: () => ({ terminar: async () => 1 }), desfeita: () => [] }, []);
    expect(servidor).toMatchObject({ type: 'sdk', name: 'sala' });
  });

  it('publicar com sucesso avisa o cliente antes de capturar o "depois", e devolve o número da mudança', async () => {
    const publicar = devolve({ situacao: 'publicada', commit: 'c9' });
    const { usar, avisos, mudancas, antes, terminar } = preparar({ publicador: { publicar }, conferir: () => [{ caminho: '/clientes', largura: 'celular' }] });
    const telas: TelaPedida[] = [{ caminho: '/clientes', largura: 'celular' }];
    const { erro, texto } = await usar('publicar', { resumo: 'Troca o título', telas: [{ caminho: ' /clientes ', largura: 'celular' }] });
    expect(mudancas.comecar).toHaveBeenCalledWith(telas);
    expect(publicar).toHaveBeenCalledWith('Troca o título', { aoVoltar: expect.any(Function), antesDeTrocar: antes });
    expect(terminar).toHaveBeenCalledWith('c9', 'Troca o título');
    expect(avisos).toEqual(['publicando', 'publicada', 'conferindo', 'guardada']);
    expect(texto).toBe('Publicado como mudança 3. A mudança já está na tela do cliente.');
    expect(erro).toBe(false);
  });

  it('sem telas, também publica; e sem poder guardar a mudança, a publicação vale do mesmo jeito', async () => {
    const { usar, avisos } = preparar({ publicador: { publicar: devolve({ situacao: 'publicada', commit: 'c9' }) }, numero: 0 });
    const { texto, erro } = await usar('publicar', { resumo: 'x' });
    expect(erro).toBe(false);
    expect(texto).toMatch(/^Publicado\. A mudança já está na tela do cliente\.[^]*sem número[^]*não publique de novo[^]*só como texto/);
    expect(avisos).toEqual(['publicando', 'publicada', 'guardada']); // nada a conferir
  });

  it('com telas que não servem, nada é publicado', async () => {
    const publicar = devolve({ situacao: 'publicada', commit: 'c9' });
    const { usar, avisos } = preparar({ publicador: { publicar }, conferir: () => { throw new Error('Informe no máximo 3 telas.'); } });
    const { texto, erro } = await usar('publicar', { resumo: 'x', telas: [] });
    expect([erro, avisos]).toEqual([true, []]);
    expect(texto).toMatch(/nada foi publicado[^]*máximo 3 telas/i);
    expect(publicar).not.toHaveBeenCalled();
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

  it('desfazer guarda o commit que saiu e diz os pontos afetados', async () => {
    const ponto = { numero: 2, titulo: 'Telefone', descricao: 'd', frase: 'f', mudancas: [1], situacao: 'rascunho' as const };
    const { usar, mudancas } = preparar({
      publicador: { desfazer: devolve({ situacao: 'desfeita', commit: 'c2' }) }, afetados: () => [{ ponto, restam: [] }],
    });
    const { texto } = await usar('desfazer');
    expect(mudancas.desfeita).toHaveBeenCalledWith('c2');
    expect(texto).toMatch(/^Desfeito\.[^]*ponto 2/i);
  });

  it('se o desfazer não puder ser guardado, ele vale do mesmo jeito', async () => {
    const registro = vi.spyOn(console, 'error').mockImplementation(() => {});
    const { usar, avisos } = preparar({ publicador: { desfazer: devolve({ situacao: 'desfeita', commit: 'c1' }) }, afetados: () => { throw new Error('disco cheio'); } });
    expect(await usar('desfazer')).toMatchObject({ erro: false, texto: expect.stringMatching(/^Desfeito[^]*não foi possível guardar[^]*`ver_pontos`[^]*`alterar_ponto`[^]*`remover_ponto`/) });
    expect(avisos).toEqual(['desfazendo', 'desfeita']);
    expect(registro).toHaveBeenCalledWith(expect.any(String), 'disco cheio');
    registro.mockRestore();
  });

  it('desfazer com sucesso gera `desfeita`', async () => {
    const { usar, avisos } = preparar({ publicador: { desfazer: devolve({ situacao: 'desfeita', commit: 'c1' }) } });
    expect((await usar('desfazer')).erro).toBe(false);
    expect(avisos).toEqual(['desfazendo', 'desfeita']);
  });

  it.each([
    ['nada-a-desfazer', /não há/i], ['falhou', /continua/], ['fora-do-ar', /não está respondendo[^]*avise o cliente/i],
  ])('desfazer: %s não gera `desfeita`', async (resultado, contem) => {
    const { usar, avisos, mudancas } = preparar({ publicador: { desfazer: devolve({ situacao: resultado }) } });
    expect((await usar('desfazer')).texto).toMatch(contem);
    expect(mudancas.desfeita).not.toHaveBeenCalled();
    expect(avisos).toEqual(['desfazendo']);
  });

  it.each([
    [{ volta: 'voltou' }, [{ voltou: true }]], [{ volta: 'nao-voltou', registro: 'linha' }, [{ voltou: false }]], [{ volta: 'nada-mudou' }, []],
  ])('publicação interrompida (%j): a conversa sabe da volta quando ela começa e como terminou', async (resultado, fim) => {
    const publicar = async (_resumo: string, { aoVoltar }: { aoVoltar: () => void }) => (aoVoltar(), { situacao: 'interrompida', ...resultado });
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
