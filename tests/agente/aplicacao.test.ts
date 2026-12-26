import { once } from 'node:events';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { setTimeout as esperar } from 'node:timers/promises';
import { describe, expect, it } from 'vitest';
import { CODIGO_DO_PRAZO, comandoDoRegistro, executar, responde, todosRespondem } from '../../agente/src/aplicacao.ts';

const pasta = tmpdir();

describe('executar', () => {
  it('junta saída e erro, usa a pasta e soma o ambiente', async () => {
    const { codigo, saida } = await executar('pwd; echo "$NOME" >&2; exit 3', { pasta: '/', ambiente: { NOME: 'ação' }, limiteMs: 5000 });
    expect(codigo).toBe(3);
    expect(saida).toBe('/\nação\n');
  });

  it('no prazo, encerra o grupo inteiro e devolve o que já havia', async () => {
    const inicio = performance.now();
    const { codigo, saida } = await executar('sleep 30 & echo $!; wait', { pasta, limiteMs: 200 });
    expect(performance.now() - inicio).toBeLessThan(3000);
    expect(codigo).toBe(CODIGO_DO_PRAZO);
    expect(saida).toContain('não terminou em 0.2 s');
    const pid = Number(saida.split('\n')[0]);
    await esperar(50);
    expect(() => process.kill(pid, 0)).toThrow(); // o neto também morreu
  });

  it('quem desiste encerra o grupo na hora, também se desistiu antes de começar', async () => {
    const inicio = performance.now();
    const desistencia = new AbortController();
    setTimeout(() => desistencia.abort(), 200);
    const { codigo, saida } = await executar('sleep 30 & echo $!; wait', { pasta, limiteMs: 20_000, desistir: desistencia.signal });
    expect(codigo).not.toBe(0);
    await esperar(50);
    expect(() => process.kill(Number(saida.split('\n')[0]), 0)).toThrow();
    expect((await executar('sleep 30', { pasta, limiteMs: 20_000, desistir: desistencia.signal })).codigo).not.toBe(0);
    expect(performance.now() - inicio).toBeLessThan(5000);
  });

  it('não espera por um processo que ficou em segundo plano', async () => {
    const inicio = performance.now();
    const { codigo, saida } = await executar('sleep 3 & echo pronto', { pasta, limiteMs: 10_000 });
    expect(performance.now() - inicio).toBeLessThan(2000);
    expect({ codigo, saida }).toEqual({ codigo: 0, saida: 'pronto\n' });
  });

  it('nunca rejeita', async () => {
    expect((await executar('true', { pasta: '/nao/existe', limiteMs: 1000 })).codigo).not.toBe(0);
    expect((await executar('true\0', { pasta, limiteMs: 1000 })).codigo).not.toBe(0);
    expect((await executar('kill -9 $$', { pasta, limiteMs: 1000 })).codigo).not.toBe(0);
  });
});

it('responde diz se a aplicação deu o status esperado, sem seguir redirecionamento', async () => {
  const servidor = createServer((req, res) => res.writeHead(req.url === '/entrar' ? 200 : 302, { location: '/entrar' }).end());
  servidor.listen(0, '127.0.0.1');
  await once(servidor, 'listening');
  const { port } = servidor.address() as AddressInfo;
  expect(await responde(port, { caminho: '/entrar', status: 200 })).toBe(true);
  expect(await responde(port, { caminho: '/', status: 200 })).toBe(false);
  servidor.close();
  await once(servidor, 'close');
  expect(await responde(port, { caminho: '/entrar', status: 200 })).toBe(false);
});

it('todosRespondem: a aplicação e cada processo de apoio, que só precisa aceitar a conexão', async () => {
  const [aplicacao, apoio] = [createServer((_req, res) => res.end()), createServer((_req, res) => res.writeHead(500).end())];
  const portas = [];
  for (const servidor of [aplicacao, apoio]) {
    servidor.listen(0, '127.0.0.1');
    await once(servidor, 'listening');
    portas.push((servidor.address() as AddressInfo).port);
  }
  const receita = { porta: portas[0]!, prontidao: { caminho: '/', status: 200 }, apoio: [{ porta: portas[1]! }] };
  expect(await todosRespondem(receita)).toBe(true);
  apoio.close();
  await once(apoio, 'close');
  expect(await todosRespondem(receita)).toBe(false);
  expect(await todosRespondem({ ...receita, apoio: undefined })).toBe(true);
  aplicacao.close();
});

it('o registro reúne a aplicação e os processos de apoio', () => {
  expect(comandoDoRegistro()).toBe('journalctl -u api-app');
  expect(comandoDoRegistro([{ nome: 'api' }, { nome: 'fila' }])).toBe('journalctl -u api-app -u api-app-api -u api-app-fila');
});
