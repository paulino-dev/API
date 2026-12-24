import { describe, expect, it } from 'vitest';
import { executarProcesso } from '../src/comando.js';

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

  it('aceita saídas maiores que o limite padrão do execFile', async () => {
    const resultado = await node('process.stdout.write("a".repeat(4 * 1024 * 1024))');
    expect(resultado.codigo).toBe(0);
    expect(resultado.saida).toHaveLength(4 * 1024 * 1024);
  });
});
