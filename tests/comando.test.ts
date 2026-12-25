import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, describe, expect, it, vi } from 'vitest';
import { executarEmGrupo, executarProcesso, gravarSaida } from '../src/comando.js';

const node = (codigo: string, ...argumentos: string[]) =>
  executarProcesso(process.execPath, ['-e', codigo, ...argumentos]);

describe('executarProcesso', () => {
  it('devolve código 0 com a saída e a saída de erro', async () => {
    const resultado = await node('process.stdout.write("fora"); process.stderr.write("aviso")');
    expect(resultado).toEqual({ codigo: 0, saida: 'fora', erro: 'aviso' });
  });

  it('devolve o código de saída sem lançar', async () => {
    const resultado = await node('process.stderr.write("quebrou"); process.exit(3)');
    expect(resultado).toEqual({ codigo: 3, saida: '', erro: 'quebrou' });
  });

  it('descreve em `erro` um programa inexistente', async () => {
    const resultado = await executarProcesso('programa-que-nao-existe-api', []);
    expect(resultado.codigo).not.toBe(0);
    expect(resultado.erro).toContain('programa-que-nao-existe-api');
    expect(resultado.erro).toContain('ENOENT');
  });

  it('descreve em `erro` a morte por sinal', async () => {
    const resultado = await node('process.kill(process.pid, "SIGKILL")');
    expect(resultado.codigo).not.toBe(0);
    expect(resultado.erro).toContain('SIGKILL');
  });

  it('não lança quando o processo nem chega a ser criado', async () => {
    const resultado = await node('', 'com\0nulo');
    expect(resultado.codigo).not.toBe(0);
    expect(resultado.erro).not.toBe('');
  });

  it('fecha a entrada do processo, para nenhum comando esperar por ela', async () => {
    const resultado = await node(
      'process.stdin.on("end", () => process.stdout.write("fim")); process.stdin.resume()',
    );
    expect(resultado.saida).toBe('fim');
  });

  it('não interpreta os argumentos por um shell', async () => {
    const resultado = await node('process.stdout.write(process.argv[1])', '$HOME; echo x && *');
    expect(resultado.saida).toBe('$HOME; echo x && *');
  });

  it('soma o ambiente recebido ao da plataforma', async () => {
    const codigo = 'process.stdout.write(JSON.stringify([process.env.API_TESTE, process.env.PATH]))';
    const resultado = await executarProcesso(process.execPath, ['-e', codigo], { API_TESTE: 'valor' });
    expect(JSON.parse(resultado.saida)).toEqual(['valor', process.env.PATH]);
    expect(process.env.API_TESTE).toBeUndefined();
  });

  it('encerra o processo que passa do limite, com a saída parcial e a explicação', async () => {
    const codigo = 'process.on("SIGTERM", () => {}); process.stdout.write(String(process.pid)); setInterval(() => {}, 1000)';
    const resultado = await executarProcesso(process.execPath, ['-e', codigo], undefined, 1000);
    expect(resultado.codigo).not.toBe(0);
    expect(resultado.erro).toContain('não terminou em 1 s');
    expect(resultado.saida).toMatch(/^\d+$/);
    expect(() => process.kill(Number(resultado.saida), 0)).toThrow('ESRCH');
  });

  it('aceita um limite com fração de milissegundo, como o que sobra de um prazo', async () => {
    const limiteMs = 60_000.2451171875;
    expect(await executarProcesso(process.execPath, ['-e', 'process.stdout.write("ok")'], undefined, limiteMs)).toEqual({ codigo: 0, saida: 'ok', erro: '' });
    const destino = join(mkdtempSync(join(tmpdir(), 'api-limite-')), 'saida');
    expect((await gravarSaida(process.execPath, ['-e', ''], destino, { bytes: 10, ms: limiteMs })).codigo).toBe(0);
    rmSync(join(destino, '..'), { recursive: true });
  });

  it.each([0, -0.4, -3, 0.2])('com %s ms de limite, encerra logo, em vez de ficar sem limite', async (limiteMs) => {
    const parado = 'setTimeout(() => {}, 5000)';
    const inicio = performance.now();
    expect((await executarProcesso(process.execPath, ['-e', parado], undefined, limiteMs)).erro).toContain('não terminou em 1 ms');
    const pasta = mkdtempSync(join(tmpdir(), 'api-limite-'));
    expect((await gravarSaida(process.execPath, ['-e', parado], join(pasta, 'saida'), { bytes: 10, ms: limiteMs })).erro).toContain('não terminou em 1 ms');
    rmSync(pasta, { recursive: true });
    expect(performance.now() - inicio).toBeLessThan(3000);
  });

  it('a mensagem do limite não mostra fração', async () => {
    const { erro } = await executarProcesso(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], undefined, 1002.2451171875);
    expect(erro).toContain('não terminou em 1 s e foi encerrado');
  });

  it('os segredos do .env não passam para o processo, a não ser quando pedidos', async () => {
    const segredos = { API_BANCO: 'a', API_SENHA: 'b', API_BANCO_SENHA: 'c', GITHUB_TOKEN: 'd', ANTHROPIC_API_KEY: 'e' };
    for (const [nome, valor] of Object.entries(segredos)) vi.stubEnv(nome, valor);
    const codigo = `process.stdout.write(JSON.stringify([${JSON.stringify(Object.keys(segredos))}.map((n) => process.env[n] ?? null), process.env.PATH]))`;
    const vazio = [[null, null, null, null, null], process.env.PATH];
    expect(JSON.parse((await executarProcesso(process.execPath, ['-e', codigo])).saida)).toEqual(vazio);
    const pasta = mkdtempSync(join(tmpdir(), 'api-limite-'));
    await gravarSaida(process.execPath, ['-e', codigo], join(pasta, 'saida'), { bytes: 10_000, ms: 10_000 });
    expect(JSON.parse(readFileSync(join(pasta, 'saida'), 'utf8'))).toEqual(vazio);
    rmSync(pasta, { recursive: true });
    const pedido = await executarProcesso(process.execPath, ['-e', codigo], { GITHUB_TOKEN: 'pedido' });
    expect(JSON.parse(pedido.saida)[0]).toEqual([null, null, null, 'pedido', null]);
    vi.unstubAllEnvs();
  });

  it('aceita saídas maiores que o limite padrão do execFile', async () => {
    const resultado = await node('process.stdout.write("a".repeat(4 * 1024 * 1024))');
    expect(resultado.codigo).toBe(0);
    expect(resultado.saida).toHaveLength(4 * 1024 * 1024);
  });
});

describe('gravarSaida', () => {
  const pasta = mkdtempSync(join(tmpdir(), 'api-comando-'));
  afterAll(() => rmSync(pasta, { recursive: true, force: true }));
  let quantos = 0;
  const novo = () => join(pasta, `saida-${++quantos}`);
  const gravar = (codigo: string, destino: string, { bytes = 1000, ms = 10_000 } = {}) =>
    gravarSaida(process.execPath, ['-e', codigo], destino, { bytes, ms });

  it('grava os bytes como vieram, num arquivo só do dono', async () => {
    const destino = novo();
    expect(await gravar('process.stdout.write(Buffer.from([0xe7, 0, 0xff, 10])); process.stderr.write("aviso")', destino))
      .toEqual({ codigo: 0, saida: '', erro: 'aviso' });
    expect([...readFileSync(destino)]).toEqual([0xe7, 0, 0xff, 10]);
    expect(statSync(destino).mode & 0o777).toBe(0o600);
  });

  it('para no limite de tamanho, mesmo que o processo não pare nunca de escrever', async () => {
    const destino = novo();
    const { codigo, erro } = await gravar('const p = Buffer.alloc(65536); const f = () => process.stdout.write(p, f); f()', destino);
    expect(codigo).not.toBe(0);
    expect(erro).toContain('passou de 1000 bytes');
    expect(statSync(destino).size).toBeLessThanOrEqual(1000);
    expect((await gravar('process.stdout.write("x".repeat(1000))', novo())).codigo).toBe(0);
  });

  it('para no prazo', async () => {
    const { codigo, erro } = await gravar('process.on("SIGTERM", () => {}); setInterval(() => {}, 1000)', novo(), { ms: 500 });
    expect(codigo).not.toBe(0);
    expect(erro).toContain('não terminou em 500 ms');
  });

  it('devolve a falha do processo, com o fim da saída de erro, e a de não existir', async () => {
    expect(await gravar('process.stderr.write("x".repeat(1e6) + "quebrou"); process.exitCode = 3', novo()))
      .toMatchObject({ codigo: 3, erro: expect.stringMatching(/^x{1,20000}quebrou$/) });
    expect(await gravarSaida('programa-que-nao-existe-api', [], novo(), { bytes: 1, ms: 1000 }))
      .toMatchObject({ codigo: 1, erro: expect.stringContaining('ENOENT') });
  });

  it('não escreve num arquivo que já existe, nem por um link', async () => {
    const [alvo, link] = [novo(), novo()];
    writeFileSync(alvo, 'antes');
    symlinkSync(alvo, link);
    symlinkSync(join(pasta, 'inexistente'), join(pasta, 'solto'));
    for (const destino of [alvo, link, join(pasta, 'solto')]) {
      expect(await gravar('process.stdout.write("depois")', destino)).toMatchObject({ codigo: 1, erro: expect.stringContaining('EEXIST') });
    }
    expect(readFileSync(alvo, 'utf8')).toBe('antes');
    expect(existsSync(join(pasta, 'inexistente'))).toBe(false);
  });
});

describe('executarEmGrupo', () => {
  // Como o `git push`: quem fala com a rede é um neto, que não morre com o pai. Os pids são os nossos, anotados por eles.
  const COM_NETO = 'sleep 60 & echo $! > "$0"; echo saiu; echo avisou >&2; wait';
  const vivo = (pid: number) => {
    // O que já morreu e ninguém recolheu ainda aparece no /proc como zumbi.
    try { return !/^\d+ \(.*\) Z/.test(readFileSync(`/proc/${pid}/stat`, 'utf8')); } catch { return false; }
  };
  const pasta = mkdtempSync(join(tmpdir(), 'api-grupo-'));
  afterAll(() => rmSync(pasta, { recursive: true, force: true }));
  const lerPid = (arquivo: string) => vi.waitFor(() => {
    const pid = Number(readFileSync(arquivo, 'utf8'));
    expect(pid).toBeGreaterThan(0);
    return pid;
  }, 5000);

  it('responde como `executarProcesso`', async () => {
    const casos: Parameters<typeof executarProcesso>[] = [
      ['sh', ['-c', 'printf "$X"; printf aviso >&2; exit 3'], { X: 'ação' }], ['sh', ['-c', 'cat; printf "[$API_SENHA]"']],
      ['programa-que-nao-existe-api', []], ['sh', ['-c', 'kill -9 $$']], ['sh', ['com\0nulo']], ['sh', ['-c', 'exec sleep 60'], {}, 50],
    ];
    vi.stubEnv('API_SENHA', 'segredo');
    for (const caso of casos) expect(await executarEmGrupo(...caso)).toEqual(await executarProcesso(...caso));
    vi.unstubAllEnvs();
  });

  it('no prazo, termina também os que o programa criou', async () => {
    const arquivo = join(pasta, 'prazo');
    const resultado = await executarEmGrupo('sh', ['-c', COM_NETO, arquivo], {}, 500);
    expect(resultado).toEqual({ codigo: 1, saida: 'saiu\n', erro: expect.stringMatching(/^avisou\n.*não terminou em 500 ms/s) });
    const pid = await lerPid(arquivo);
    await vi.waitFor(() => expect(vivo(pid)).toBe(false));
  });

  it('quando a plataforma sai, nenhum fica para trás', async () => {
    const arquivo = join(pasta, 'saida');
    const modulo = fileURLToPath(new URL('../src/comando.ts', import.meta.url));
    const plataforma = spawn(process.execPath, ['--import', 'tsx', '--input-type=module', '-e', `
      import { executarEmGrupo } from ${JSON.stringify(modulo)};
      void executarEmGrupo('sh', ['-c', ${JSON.stringify(COM_NETO)}, ${JSON.stringify(arquivo)}]);
      process.stdin.once('data', () => process.exit());
    `], { stdio: ['pipe', 'ignore', 'inherit'] });
    const pid = await lerPid(arquivo);
    expect(vivo(pid)).toBe(true);
    plataforma.stdin.write('x');
    await once(plataforma, 'exit');
    await vi.waitFor(() => expect(vivo(pid)).toBe(false));
  }, 20_000);
});
