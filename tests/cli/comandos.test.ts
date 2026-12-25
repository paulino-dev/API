import { execFile } from 'node:child_process';
import { once } from 'node:events';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type AddressInfo } from 'node:net';
import { join, resolve } from 'node:path';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { criarEsquemaDeTeste, type EsquemaDeTeste } from '../apoio/banco-de-teste.js';
import { CHAVES, criarRaizDeTeste, DADOS } from '../apoio/projeto-de-teste.js';

vi.setConfig({ testTimeout: 60_000, hookTimeout: 30_000 }); // cada comando sobe um processo, e a máquina pode estar ocupada

const TSX = resolve('node_modules/tsx/dist/cli.mjs');
const IMPORTAR = 'src/cli/importar-projeto.ts';
const IMAGEM_BASE = 'src/cli/imagem-base.ts';
const PLATAFORMA = 'src/principal.ts';

const portaOcupada = createServer();
let raiz: string;
let esquema: EsquemaDeTeste | undefined;
beforeAll(async () => {
  raiz = criarRaizDeTeste();
  mkdirSync(join(raiz, 'vazia'));
  writeFileSync(join(raiz, 'config/projeto.json'), JSON.stringify(DADOS));
  esquema = await criarEsquemaDeTeste();
  portaOcupada.listen(0, '127.0.0.1');
  await once(portaOcupada, 'listening');
});
afterAll(async () => {
  portaOcupada.close();
  await esquema?.apagar();
  rmSync(raiz, { recursive: true, force: true });
});

/** Na raiz temporária, com o esquema de teste e um PATH vazio: o Incus e o git de verdade não são alcançados. */
async function rodar(programa: string, argumentos: string[] = [], chaves: Record<string, string> = {}) {
  const { url } = esquema!;
  const env = {
    PATH: join(raiz, 'vazia'), HOME: raiz, TMPDIR: raiz, API_BANCO: url, API_DADOS: join(raiz, 'dados'),
    API_PORTA: String((portaOcupada.address() as AddressInfo).port), // a plataforma para antes de tocar nas salas
    API_USUARIO: 'dono@exemplo.com', API_SENHA: 'senha inventada', ...chaves,
  };
  const resultado = await new Promise<{ codigo: unknown; saida: string; erro: string }>((resolver) => {
    execFile(process.execPath, [TSX, resolve(programa), ...argumentos], { cwd: raiz, env, timeout: 50_000 },
      (falha, saida, erro) => resolver({ codigo: falha ? falha.code : 0, saida, erro }));
  });
  for (const segredo of [...Object.values(CHAVES), url, new URL(url).password]) {
    expect(resultado.saida + resultado.erro).not.toContain(segredo);
  }
  return resultado;
}

// Uma sequência só, como na operação: cada passo depende do anterior.
it('sem projeto, a plataforma e a imagem base dizem como cadastrar; importado, os dois o encontram', async () => {
  const [semProjeto, semLista] = await Promise.all([rodar(PLATAFORMA), rodar(IMAGEM_BASE)]);
  expect(semProjeto).toMatchObject({ codigo: 1, erro: expect.stringContaining('npm run importar-projeto') });
  expect(semLista).toMatchObject({ codigo: 1, erro: expect.stringContaining('npm run importar-projeto') });

  const semChaves = await rodar(IMPORTAR);
  expect(semChaves).toMatchObject({ codigo: 1, saida: '', erro: expect.stringContaining('GITHUB_TOKEN') });

  const importado = await rodar(IMPORTAR, [], { GITHUB_TOKEN: CHAVES.github, ANTHROPIC_API_KEY: CHAVES.anthropic });
  expect(importado).toMatchObject({ codigo: 0, erro: '', saida: expect.stringContaining('"loja" importado') });

  const [repetido, semId, desconhecido, comId, plataforma] = await Promise.all([
    rodar(IMPORTAR), rodar(IMAGEM_BASE), rodar(IMAGEM_BASE, ['outro']), rodar(IMAGEM_BASE, ['loja']), rodar(PLATAFORMA),
  ]);
  expect(repetido).toMatchObject({ codigo: 0, erro: '', saida: expect.stringContaining('já existe') });
  expect(semId).toMatchObject({ codigo: 1, erro: expect.stringMatching(/npm run imagem-base -- <id>[^]*loja/) });
  expect(desconhecido).toMatchObject({ codigo: 1, erro: expect.stringMatching(/"outro"[^]*loja/) });
  expect(comId).toMatchObject({ codigo: 1, erro: expect.stringContaining('"incus"') });
  expect(plataforma).toMatchObject({ codigo: 1, erro: expect.stringContaining('já está em uso') });
});
