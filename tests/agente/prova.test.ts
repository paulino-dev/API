import { once } from 'node:events';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { criarServidorDaProva, Prova } from '../../agente/src/prova.ts';

let raiz: string;
let rascunho: string;
const publicador = { publicar: vi.fn(), desfazer: vi.fn() };
const captura = { ler: vi.fn(), lerComo: vi.fn() };
let servidor: Server;
let url: string;

beforeEach(async () => {
  raiz = mkdtempSync(join(tmpdir(), 'prova-'));
  rascunho = join(raiz, 'rascunho');
  mkdirSync(join(rascunho, '.git'), { recursive: true });
  writeFileSync(join(rascunho, 'tela.txt'), 'Bem-vindo. Bem-vindo de novo.');
  writeFileSync(join(rascunho, '.git/config'), 'Bem-vindo');
  writeFileSync(join(raiz, 'fora.txt'), 'Bem-vindo');
  publicador.publicar.mockReset().mockResolvedValue({ situacao: 'publicada' });
  publicador.desfazer.mockReset().mockResolvedValue({ situacao: 'desfeita', commit: 'c1' });
  captura.ler.mockReset().mockResolvedValue({ status: 200, texto: 'Olá', vazia: false });
  captura.lerComo.mockReset().mockResolvedValue({ status: 200, texto: 'Olá', vazia: false });
  const prova = new Prova({ rascunho, publicador, captura, limpar: (texto) => texto.replaceAll('segredo-x', '***') });
  servidor = criarServidorDaProva(prova, 'token');
  servidor.listen(0, '127.0.0.1');
  await once(servidor, 'listening');
  url = `http://127.0.0.1:${(servidor.address() as AddressInfo).port}`;
});
afterEach(() => {
  servidor.closeAllConnections();
  servidor.close();
  vi.restoreAllMocks();
  rmSync(raiz, { recursive: true, force: true });
});

async function pedir(rota: string, corpo: unknown = {}, token = 'token') {
  const resposta = await fetch(`${url}/prova/${rota}`, { method: 'POST', body: JSON.stringify(corpo), headers: { authorization: `Bearer ${token}` } });
  return { status: resposta.status, dados: await resposta.json() as any };
}
const mudanca = { arquivo: 'tela.txt', de: 'Bem-vindo', para: 'Olá $& você' };

it('exige o token, e só tem as rotas da prova', async () => {
  expect((await pedir('ler', { caminho: '/' }, 'outro')).status).toBe(401);
  const chamar = (caminho: string, method = 'GET') => fetch(url + caminho, { method, headers: { authorization: 'Bearer token' } });
  expect((await chamar('/saude')).status).toBe(200);
  for (const caminho of ['/eventos', '/pedidos', '/interromper', '/anotacoes']) expect((await chamar(caminho)).status).toBe(404);
  expect((await chamar('/prova/ler')).status).toBe(405);
});

it('publica trocando o texto em todo o arquivo, sem interpretar o novo', async () => {
  expect(await pedir('publicar', mudanca)).toEqual({ status: 200, dados: { situacao: 'publicada' } });
  expect(readFileSync(join(rascunho, 'tela.txt'), 'utf8')).toBe('Olá $& você. Olá $& você de novo.');
  expect(publicador.publicar).toHaveBeenCalledOnce();
});

it('o texto que não existe no arquivo não é publicado', async () => {
  expect(await pedir('publicar', { ...mudanca, de: 'Adeus' })).toEqual({ status: 422, dados: { erro: expect.stringContaining('não tem o texto') } });
  expect(publicador.publicar).not.toHaveBeenCalled();
});

it.each(['../fora.txt', '/etc/hostname', '.git/config', 'atalho.txt', 'pasta/../../fora.txt', 'nao-existe.txt', '.', 'a\\b', 'pasta-atalho/fora.txt'])(
  'recusa o arquivo %j', async (arquivo) => {
    symlinkSync(join(raiz, 'fora.txt'), join(rascunho, 'atalho.txt'));
    symlinkSync(raiz, join(rascunho, 'pasta-atalho'));
    expect((await pedir('publicar', { ...mudanca, arquivo })).status).toBe(422);
    expect(readFileSync(join(raiz, 'fora.txt'), 'utf8')).toBe('Bem-vindo');
    expect(readFileSync(join(rascunho, '.git/config'), 'utf8')).toBe('Bem-vindo');
    expect(publicador.publicar).not.toHaveBeenCalled();
  });

it('recusa o arquivo que é ou ficaria grande demais', async () => {
  writeFileSync(join(rascunho, 'tela.txt'), 'a'.repeat(2_000_001));
  expect((await pedir('publicar', { ...mudanca, de: 'a', para: 'b' })).dados.erro).toContain('grande');
  writeFileSync(join(rascunho, 'tela.txt'), 'a'.repeat(1_000_000));
  expect((await pedir('publicar', { ...mudanca, de: 'a', para: 'b'.repeat(500) })).dados.erro).toContain('grande');
  expect(statSync(join(rascunho, 'tela.txt')).size).toBe(1_000_000);
});

it('recusa pedidos fora do formato', async () => {
  for (const [rota, corpo] of [
    ['publicar', { ...mudanca, de: '' }], ['publicar', { ...mudanca, para: 1 }], ['publicar', { ...mudanca, de: 'x'.repeat(501) }], ['publicar', null],
    ['entrar', { usuario: -1 }], ['entrar', { usuario: '0' }], ['ler', {}], ['ler', { caminho: 'x'.repeat(2001) }], ['ler', { caminho: '/', semEntrar: 'sim' }],
  ] as const) expect((await pedir(rota, corpo)).status, `${rota} ${JSON.stringify(corpo)}`).toBe(400);
});

it('o resultado da publicação que não deu certo vai sem segredos e limitado', async () => {
  publicador.publicar.mockResolvedValue({ situacao: 'nao-subiu', registro: `segredo-x ${'l'.repeat(20_000)}\n${'l'.repeat(7500)}`, voltou: true });
  const { dados } = await pedir('publicar', mudanca);
  expect(dados).toMatchObject({ situacao: 'nao-subiu', voltou: true });
  expect(dados.registro.length).toBeLessThanOrEqual(8000);
  expect(dados.registro).toBe('l'.repeat(7500));
  publicador.publicar.mockRejectedValue(new Error('git com segredo-x'));
  writeFileSync(join(rascunho, 'tela.txt'), 'Bem-vindo');
  expect(await pedir('publicar', mudanca)).toEqual({ status: 422, dados: { erro: 'git com ***' } });
});

it('o corte não deixa o fim de uma senha de demonstração, que a plataforma não reconheceria', async () => {
  const senha = 'senha com espaço-de-mentira';
  const casos = [['', `\n${'l'.repeat(7990)}`], ['a\n', ` x\n${'l\n'.repeat(3990)}`],
    // Em qualquer ponto da linha cortada, também a 500 caracteres do corte.
    ...Array.from({ length: 40 }, (_, i) => ['x'.repeat(9000), `${'x'.repeat(480 + i)}\n${'l'.repeat(7480 - i)}`])] as const;
  for (const [antes, depois] of casos) {
    publicador.publicar.mockResolvedValue({ situacao: 'nao-compila', erros: antes + senha + depois });
    writeFileSync(join(rascunho, 'tela.txt'), 'Bem-vindo');
    const { erros } = (await pedir('publicar', mudanca)).dados;
    expect(erros).toMatch(/^l+/);
    expect(erros).not.toContain('mentira');
  }
});

it('uma linha só, maior que o limite, não é mostrada pela metade', async () => {
  publicador.publicar.mockResolvedValue({ situacao: 'nao-compila', erros: `${'x'.repeat(600)}senha-inventada-9${'l'.repeat(7490)}` });
  expect((await pedir('publicar', mudanca)).dados.erros).toBe('(A saída é uma linha só, grande demais para mostrar.)');
});

it('desfaz', async () => {
  expect(await pedir('desfazer')).toEqual({ status: 200, dados: { situacao: 'desfeita' } });
});

it('entra com o usuário pedido, e lê o caminho pedido', async () => {
  expect((await pedir('entrar', { usuario: 1 })).dados).toEqual({ status: 200, texto: 'Olá', vazia: false });
  expect(captura.lerComo).toHaveBeenCalledWith(1);
  await pedir('ler', { caminho: '/x', semEntrar: true });
  expect(captura.ler).toHaveBeenCalledWith('/x', { semEntrar: true });
  captura.lerComo.mockRejectedValue(new Error('o login de demonstração não foi aceito.'));
  expect(await pedir('entrar', { usuario: 0 })).toEqual({ status: 422, dados: { erro: 'o login de demonstração não foi aceito.' } });
});

it('diz quando a página ainda estava carregando', async () => {
  captura.ler.mockResolvedValue({ status: 200, texto: 'x', vazia: false, carregando: true });
  expect((await pedir('ler', { caminho: '/' })).dados).toEqual({ status: 200, texto: 'x', vazia: false, carregando: true });
});

it.each([
  ['sobreposição', { sobreposicao: 'vite-error-overlay' }, 'vite-error-overlay'],
  ['ASP.NET', { texto: 'An unhandled exception occurred while processing the request.\nInvalidOperationException' }, 'An unhandled exception occurred'],
  ['PHP', { texto: 'Fatal error: Uncaught Error: Call to undefined' }, 'Fatal error: Uncaught'],
  ['PHP, sintaxe', { texto: 'Parse error: syntax error, unexpected' }, 'Parse error: syntax error'],
  ['Python', { texto: 'x\nTraceback (most recent call last)\n' }, 'Traceback (most recent call last)'],
  ['Node', { texto: 'Cannot GET /' }, 'Cannot GET /'],
])('reconhece a tela de erro: %s', async (_qual, lida, telaDeErro) => {
  captura.ler.mockResolvedValue({ status: 200, texto: 'x', vazia: false, ...lida });
  expect((await pedir('ler', { caminho: '/' })).dados).toMatchObject({ telaDeErro });
});
