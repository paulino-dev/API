import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { fileURLToPath } from 'node:url';
import { expect, it } from 'vitest';

/** Um processo de verdade, para que o sinal também seja. */
async function subir(corpo: string) {
  const modulo = fileURLToPath(new URL('../src/encerramento.ts', import.meta.url));
  const processo = spawn(process.execPath, ['--import', 'tsx', '--input-type=module', '-e', `
    import { createServer } from 'node:http';
    import { once } from 'node:events';
    import { encerrarComSinal } from ${JSON.stringify(modulo)};
    const servidor = createServer((_req, res) => res.write('aberta')).listen(0, '127.0.0.1');
    await once(servidor, 'listening');
    const dizer = (texto) => console.log(texto);
    const portao = { encerrar: async () => { dizer('contas'); } };
    const espelho = { parar: async () => { dizer('envios'); } };
    const fila = { parar: async () => { dizer('issues'); } };
    const preparos = { parar: async () => { dizer('preparos'); } };
    const banco = { fechar: async () => { dizer('banco'); } };
    const pararPrazos = () => dizer('prazos');
    const conexoes = { pararTodas: () => dizer('conexões') };
    ${corpo}
    encerrarComSinal({ pararPrazos, servidor, conexoes, portao, espelho, fila, preparos, banco, prazoMs: 500 });
    const res = await fetch('http://127.0.0.1:' + servidor.address().port); // uma tela aberta não segura a saída
    res.text().catch(() => {});
    dizer('pronto');
  `], { stdio: ['ignore', 'pipe', 'pipe'] });
  let lido = '';
  for (const saida of [processo.stdout, processo.stderr]) saida.setEncoding('utf8').on('data', (p: string) => (lido += p));
  while (!lido.includes('pronto')) await Promise.race([once(processo.stdout, 'data'), once(processo, 'exit').then(() => { throw new Error(lido); })]);
  return { processo, lido: () => lido };
}

it.each(['SIGTERM', 'SIGINT'] as const)('%s: para os prazos, as conexões e os envios, grava as contas, fecha o banco e sai', async (sinal) => {
  const { processo, lido } = await subir('');
  processo.kill(sinal);
  processo.kill(sinal); // o terminal e o npm mandam cada um o seu
  expect(await once(processo, 'exit')).toEqual([0, null]);
  const passos = lido().split('\n').filter(Boolean);
  expect(passos[1]).toBe('prazos');
  expect(passos.slice(2).sort()).toEqual(['banco', 'conexões', 'contas', 'envios', 'issues', 'preparos']);
  expect(passos.at(-1)).toBe('banco');
}, 20_000);

it('sai mesmo que o banco não feche e que as contas falhem', async () => {
  const { processo, lido } = await subir(`
    portao.encerrar = async () => { throw new Error('falhou'); };
    banco.fechar = () => new Promise(() => {});`);
  processo.kill('SIGTERM');
  const inicio = performance.now();
  expect(await once(processo, 'exit')).toEqual([1, null]);
  expect(performance.now() - inicio).toBeLessThan(5000);
  expect(lido()).toContain('falhou');
}, 20_000);

it.each(['espelho', 'fila'])('um envio preso ao GitHub não segura a saída nem impede de fechar o banco: %s', async (qual) => {
  const { processo, lido } = await subir(`${qual}.parar = () => new Promise(() => {});`);
  processo.kill('SIGTERM');
  const inicio = performance.now();
  expect(await once(processo, 'exit')).toEqual([0, null]);
  expect(performance.now() - inicio).toBeLessThan(5000);
  expect(lido()).toMatch(/contas[^]*banco/);
}, 20_000);

it.each([
  ['uma promessa rejeitada', "void Promise.reject(new Error('quebrou'))"],
  ['uma exceção', "setTimeout(() => { throw new Error('quebrou'); })"],
])('%s sem tratamento: registra onde foi, encerra em ordem e sai com 1', async (_caso, falhar) => {
  const { processo, lido } = await subir(`setTimeout(() => { ${falhar}; ${falhar}; }, 300);`);
  expect(await once(processo, 'exit')).toEqual([1, null]);
  expect(lido()).toMatch(/A plataforma vai parar por uma falha inesperada: Error: quebrou\n +at /);
  const passos = lido().split('\n').filter((linha) => ['prazos', 'conexões', 'contas', 'banco'].includes(linha));
  expect([passos[0], passos.at(-1), passos.length]).toEqual(['prazos', 'banco', 4]);
}, 20_000);

it('o registro da falha não mostra segredos, nem os do ambiente nem os que têm forma conhecida', async () => {
  const { processo, lido } = await subir(`
    process.env.API_SENHA = 'segredo-da-pessoa';
    setTimeout(() => { throw Object.assign(new Error('a segredo-da-pessoa b sk-ant-api03-abc_DEF c ghp_abc123 d github_pat_11A_b e postgres://u:clave@h/x f Basic eDp5'), { chave: 'na-propriedade' }); }, 300);`);
  await once(processo, 'exit');
  expect(lido()).toContain('a *** b *** c *** d *** e postgres://***@h/x f Basic ***');
  expect(lido()).not.toMatch(/segredo-da-pessoa|sk-ant|ghp_|github_pat|clave|eDp5|na-propriedade/);
}, 20_000);

it('sai com 1 mesmo que encerrar não termine, ou quebre logo no começo', async () => {
  for (const quebra of ['portao.encerrar = () => new Promise(() => {});', "servidor.close = () => { throw new Error('fechado'); };"]) {
    const { processo } = await subir(`${quebra} setTimeout(() => { throw new Error('quebrou'); }, 300);`);
    const inicio = performance.now();
    expect(await once(processo, 'exit')).toEqual([1, null]);
    expect(performance.now() - inicio).toBeLessThan(5000);
  }
}, 20_000);

it('a falha que chega durante um encerramento pedido não o repete, mas muda o código de saída', async () => {
  const { processo, lido } = await subir(`
    portao.encerrar = () => new Promise((resolver) => { setTimeout(() => { throw new Error('quebrou'); }); setTimeout(resolver, 200); });`);
  processo.kill('SIGTERM');
  expect(await once(processo, 'exit')).toEqual([1, null]);
  expect(lido().split('prazos')).toHaveLength(2);
  expect(lido()).toContain('quebrou');
}, 20_000);
