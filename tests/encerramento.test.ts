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
    const banco = { fechar: async () => { dizer('banco'); } };
    const pararPrazos = () => dizer('prazos');
    const conexoes = { pararTodas: () => dizer('conexões') };
    ${corpo}
    encerrarComSinal({ pararPrazos, servidor, conexoes, portao, banco, prazoMs: 500 });
    const res = await fetch('http://127.0.0.1:' + servidor.address().port); // uma tela aberta não segura a saída
    res.text().catch(() => {});
    dizer('pronto');
  `], { stdio: ['ignore', 'pipe', 'pipe'] });
  let lido = '';
  for (const saida of [processo.stdout, processo.stderr]) saida.setEncoding('utf8').on('data', (p: string) => (lido += p));
  while (!lido.includes('pronto')) await Promise.race([once(processo.stdout, 'data'), once(processo, 'exit').then(() => { throw new Error(lido); })]);
  return { processo, lido: () => lido };
}

it.each(['SIGTERM', 'SIGINT'] as const)('%s: para os prazos e as conexões, grava as contas, fecha o banco e sai', async (sinal) => {
  const { processo, lido } = await subir('');
  processo.kill(sinal);
  processo.kill(sinal); // o terminal e o npm mandam cada um o seu
  expect(await once(processo, 'exit')).toEqual([0, null]);
  const passos = lido().split('\n').filter(Boolean);
  expect(passos[1]).toBe('prazos');
  expect(passos.slice(2).sort()).toEqual(['banco', 'conexões', 'contas']);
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
