import { mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { executarProcesso } from '../src/comando.js';
import { lerReceita } from '../src/receita.js';

const receita = {
  imagemBase: 'images:ubuntu/24.04',
  preparo: ['apt-get update'],
  variaveis: { AMBIENTE: 'Development' },
  servicos: ['docker compose up -d'],
  comando: 'npm run dev',
  porta: 5133,
  prontidao: { caminho: '/', status: 200, limiteSegundos: 60 },
};

const pastas: string[] = [];

function arquivo(conteudo: unknown): string {
  const pasta = mkdtempSync(join(tmpdir(), 'api-receita-'));
  pastas.push(pasta);
  const caminho = join(pasta, 'receita.json');
  writeFileSync(caminho, typeof conteudo === 'string' ? conteudo : JSON.stringify(conteudo));
  return caminho;
}

function recusa(conteudo: unknown, campo: string): void {
  const caminho = arquivo(conteudo);
  expect(() => lerReceita(caminho)).toThrow(`"${campo}"`);
  expect(() => lerReceita(caminho)).toThrow(caminho);
}

afterEach(() => {
  for (const pasta of pastas.splice(0)) rmSync(pasta, { recursive: true, force: true });
});

describe('lerReceita', () => {
  it('lê a receita do primeiro projeto', () => {
    const r = lerReceita('receitas/atividades-juridicas.json');
    expect(r.porta).toBe(5133);
    expect(r.prontidao).toEqual({ caminho: '/conta/entrar', status: 200, limiteSegundos: 600 });
    expect(r.variaveis.ASPNETCORE_URLS).toBe('http://0.0.0.0:5133');
  });

  it('a espera pelo banco do primeiro projeto desiste em 120 s e mostra o registro dele', async () => {
    const espera = lerReceita('receitas/atividades-juridicas.json').servicos.find((c) => c.includes('pg_isready'))!;
    const pasta = mkdtempSync(join(tmpdir(), 'api-espera-'));
    pastas.push(pasta);
    // Só estes programas ficam no PATH: o docker de verdade não é alcançado.
    const programa = (nome: string, corpo: string) =>
      writeFileSync(join(pasta, nome), `#!/bin/bash\n${corpo}\n`, { mode: 0o755 });
    for (const nome of ['bash', 'sleep']) symlinkSync(`/bin/${nome}`, join(pasta, nome));
    programa('docker', 'if [[ "$*" == *logs* ]]; then echo "registro: $*"; else echo recusado >&2; exit 2; fi');
    programa('timeout', 'echo "$*" >"${0%/*}/prazo"; while [[ "$1" != bash ]]; do shift; done; exec /usr/bin/timeout 0.3 "$@"');
    const resultado = await executarProcesso('/bin/bash', ['-c', espera], { PATH: pasta });
    expect(resultado.codigo).toBe(1);
    expect(resultado.erro).toBe('O banco não respondeu em 120 s. Fim do registro dele:\nregistro: compose logs --tail 40 banco\n');
    expect(readFileSync(join(pasta, 'prazo'), 'utf8')).toMatch(/ 120 bash /);

    programa('docker', 'exit 0');
    expect(await executarProcesso('/bin/bash', ['-c', espera], { PATH: pasta })).toMatchObject({ codigo: 0, erro: '' });
  }, 10_000);

  it('devolve todos os campos, aceitando listas e variáveis vazias', () => {
    const vazia = { ...receita, preparo: [], servicos: [], variaveis: {} };
    expect(lerReceita(arquivo(receita))).toEqual(receita);
    expect(lerReceita(arquivo(vazia))).toEqual(vazia);
  });

  it.each(['imagemBase', 'preparo', 'variaveis', 'servicos', 'comando', 'porta', 'prontidao'])(
    'recusa a falta do campo %s, citando o campo e o caminho',
    (campo) => recusa({ ...receita, [campo]: undefined }, campo),
  );

  it.each([
    ['imagemBase', ''],
    ['comando', 10],
    ['preparo', 'apt-get update'],
    ['preparo', ['apt-get update', 1]],
    ['servicos', {}],
    ['servicos', ['']],
    ['variaveis', ['A=1']],
    ['porta', '5133'],
    ['porta', 0],
    ['porta', 65536],
    ['porta', 80.5],
    ['prontidao', '/'],
  ])('recusa o campo %s com o valor %j', (campo, valor) => recusa({ ...receita, [campo]: valor }, campo));

  it('recusa variável que não é texto, citando a variável', () => {
    recusa({ ...receita, variaveis: { PORTA: 5133 } }, 'variaveis.PORTA');
  });

  it.each([
    ['caminho', undefined],
    ['caminho', ''],
    ['status', '200'],
    ['status', 99],
    ['status', 600],
    ['limiteSegundos', undefined],
    ['limiteSegundos', 0],
    ['limiteSegundos', 1.5],
  ])('recusa prontidao.%s com o valor %j', (campo, valor) => {
    recusa({ ...receita, prontidao: { ...receita.prontidao, [campo]: valor } }, `prontidao.${campo}`);
  });

  it('recusa arquivo inexistente, JSON inválido e conteúdo que não é objeto, citando o caminho', () => {
    const ausente = join(tmpdir(), 'nao-existe', 'receita.json');
    expect(() => lerReceita(ausente)).toThrow(`Não foi possível ler o arquivo da receita: ${ausente}`);
    const invalida = arquivo('{ "porta": ');
    expect(() => lerReceita(invalida)).toThrow(`O arquivo da receita não é um JSON válido: ${invalida}`);
    const lista = arquivo('[]');
    expect(() => lerReceita(lista)).toThrow(`O arquivo da receita deve conter um objeto JSON: ${lista}`);
  });
});
