import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { executarProcesso } from '../../src/comando.js';
import type { Receita } from '../../src/receita.js';
import { AMBIENTE_DA_APLICACAO, enviarAmbienteDaAplicacao, montarAmbienteDaAplicacao } from '../../src/salas/ambiente-da-aplicacao.js';
import { incusFalso } from '../apoio/incus-falso.js';

const VALORES = {
  ASPAS: `"duplas" e 'simples'`,
  CIFRAO: '$HOME ${HOME} $(id) `id` $$ $',
  CERQUILHA: '# não é comentário #1',
  PONTAS: '  espaços e tabulação nas pontas\t ',
  ACENTOS: 'ação, coração, 日本, 🙂',
  BARRAS: '\\ \\\\ \\n \\" fim\\',
  IGUAL: 'A=1;B=2 && c | d > e < f * ? [x] {a,b} ~ ! %h %%',
  GRANDE: `é"$\\${'x'.repeat(4000)}`,
};
const receita = { variaveis: { DA_RECEITA: "d'água $HOME", TROCADA: 'da receita' } } as unknown as Receita;
const ESPERADO = { HOME: '/home/sala', DA_RECEITA: "d'água $HOME", TROCADA: 'do segredo', ...VALORES };

let pasta: string;
let arquivo: string;
beforeEach(() => {
  pasta = mkdtempSync(join(tmpdir(), 'api-ambiente-'));
  arquivo = join(pasta, 'app.env');
  writeFileSync(arquivo, montarAmbienteDaAplicacao(receita, { ...VALORES, TROCADA: 'do segredo' }));
});
afterEach(() => rmSync(pasta, { recursive: true, force: true }));

const lerAmbiente = (saida: string) => Object.fromEntries(saida.split('\0').filter(Boolean).map((par) => {
  const igual = par.indexOf('=');
  return [par.slice(0, igual), par.slice(igual + 1)];
}));

describe('o arquivo de ambiente da aplicação', () => {
  it.each(['C', 'C.UTF-8'])('os comandos da receita, que o leem pelo bash, recebem cada valor exato (%s)', async (idioma) => {
    const comando = `set -a; . ${arquivo} || exit 1; set +a\nexec /usr/bin/env -0`;
    const { codigo, saida, erro } = await executarProcesso('env', ['-i', `LC_ALL=${idioma}`, 'bash', '-c', comando]);
    expect([codigo, erro]).toEqual([0, '']);
    expect(lerAmbiente(saida)).toMatchObject(ESPERADO);
  });

  let comSystemd = false;
  beforeAll(async () => {
    comSystemd = existsSync(join(process.env.XDG_RUNTIME_DIR ?? homedir(), 'systemd/private'))
      && (await executarProcesso('systemd-run', ['--user', '--quiet', '--wait', '--collect', 'true'], undefined, 10_000)).codigo === 0;
  });
  it('a aplicação, que o recebe pelo systemd, também', async ({ skip }) => {
    if (!comSystemd) skip('sem o systemd do usuário nesta máquina');
    const { codigo, saida, erro } = await executarProcesso('systemd-run', [
      '--user', '--quiet', '--wait', '--collect', '--pipe', '--property', `EnvironmentFile=${arquivo}`, '/usr/bin/env', '-0',
    ], undefined, 20_000);
    expect([codigo, erro]).toEqual([0, '']);
    expect(lerAmbiente(saida)).toMatchObject(ESPERADO);
  });
});

describe('enviarAmbienteDaAplicacao', () => {
  it('chega por uma pasta do root, fica só para `sala`, e nenhum valor vai em argumento', async () => {
    const { cliente, instancias, chamadas, enviados } = incusFalso();
    instancias.set('sala-x', { status: 'Running', config: {} });
    await enviarAmbienteDaAplicacao(cliente, 'sala-x', receita, VALORES);
    expect(enviados).toEqual([expect.objectContaining({ conteudo: montarAmbienteDaAplicacao(receita, VALORES) })]);
    expect(existsSync(enviados[0]!.origem)).toBe(false);
    for (const valor of Object.values(VALORES)) expect(chamadas.flat().join('\n')).not.toContain(valor);

    // O que iria para a VM, com as pastas trocadas e sem mudar de dono.
    const comandos = chamadas.filter(([operacao]) => operacao === 'exec').map((argumentos) => argumentos.at(-1)!);
    const [srv, etc] = [join(pasta, 'srv'), join(pasta, 'etc')];
    for (const nova of [srv, etc]) mkdirSync(nova);
    const local = (texto: string) => texto.replaceAll('/srv/', `${srv}/`).replaceAll('/etc/', `${etc}/`).replaceAll(/-o (root|sala) -g \1 /g, '');
    const rodar = async (comando: string) => expect(await executarProcesso('bash', ['-c', local(comando)])).toEqual({ codigo: 0, saida: '', erro: '' });
    await rodar(comandos[0]!);
    const chegada = local(enviados[0]!.destino);
    expect(statSync(join(chegada, '..')).mode & 0o777).toBe(0o700);
    writeFileSync(chegada, 'A="1"\n');
    await rodar(comandos[1]!);
    expect(comandos[1]).toContain('-m 600 -o sala -g sala');
    expect(readFileSync(local(AMBIENTE_DA_APLICACAO), 'utf8')).toBe('A="1"\n');
    expect(statSync(local(AMBIENTE_DA_APLICACAO)).mode & 0o777).toBe(0o600);
    expect(existsSync(join(chegada, '..'))).toBe(false);
  });
});
