import { execFile, spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type AddressInfo } from 'node:net';
import { join, resolve } from 'node:path';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { criarEsquemaDeTeste, type EsquemaDeTeste } from '../apoio/banco-de-teste.js';
import { erroEnorme } from '../apoio/chaves-inventadas.js';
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

/** A raiz temporária, o esquema de teste e um PATH vazio: o Incus e o git de verdade não são alcançados. */
const ambiente = () => ({
  PATH: join(raiz, 'vazia'), HOME: raiz, TMPDIR: raiz, API_BANCO: esquema!.url, API_DADOS: join(raiz, 'dados'),
  API_USUARIO: 'dono@exemplo.com', API_SENHA: 'senha inventada',
});

async function rodar(programa: string, argumentos: string[] = [], chaves: Record<string, string> = {}) {
  const { url } = esquema!;
  // Com a porta ocupada, a plataforma para antes de tocar nas salas.
  const env = { ...ambiente(), API_PORTA: String((portaOcupada.address() as AddressInfo).port), ...chaves };
  const resultado = await new Promise<{ codigo: unknown; saida: string; erro: string }>((resolver) => {
    execFile(process.execPath, [TSX, resolve(programa), ...argumentos], { cwd: raiz, env, timeout: 50_000 },
      (falha, saida, erro) => resolver({ codigo: falha ? falha.code : 0, saida, erro }));
  });
  for (const segredo of [...Object.values(CHAVES), url, new URL(url).password]) {
    expect(resultado.saida + resultado.erro).not.toContain(segredo);
  }
  return resultado;
}

/** Sobe numa porta livre, pede a tela de entrada e para. */
async function subirPlataforma() {
  const livre = createServer().listen(0, '127.0.0.1');
  await once(livre, 'listening');
  const { port } = livre.address() as AddressInfo;
  await new Promise((resolver) => livre.close(resolver));
  const processo = spawn(process.execPath, ['--import', import.meta.resolve('tsx'), resolve(PLATAFORMA)], {
    cwd: raiz, env: { ...ambiente(), API_PORTA: String(port) },
  });
  let saida = '';
  let erro = '';
  processo.stdout.on('data', (dados) => (saida += dados));
  processo.stderr.on('data', (dados) => (erro += dados));
  const fim = once(processo, 'close');
  try {
    await vi.waitFor(() => expect(saida, erro).toContain('plataforma ouvindo'), 40_000);
    const { status } = await fetch(`http://127.0.0.1:${port}/_plataforma/entrar.html`);
    await vi.waitFor(() => expect(erro).toContain('retomar a conversa'), 10_000); // o último passo da subida, sem o Incus
    expect(processo.exitCode).toBeNull();
    return { status, erro };
  } finally {
    processo.kill();
    await fim;
  }
}

// Uma sequência só, como na operação: cada passo depende do anterior.
it('sem projeto, a plataforma sobe e a imagem base diz como cadastrar; importado, ela o encontra', async () => {
  const [semProjeto, semLista] = await Promise.all([subirPlataforma(), rodar(IMAGEM_BASE)]);
  expect(semProjeto).toMatchObject({ status: 200, erro: expect.stringContaining('npm run importar-projeto') });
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

it('a mensagem de erro da imagem base não mostra as senhas de demonstração', async () => {
  const comIncus = join(raiz, 'com-incus');
  mkdirSync(comIncus);
  writeFileSync(join(comIncus, 'incus'), '#!/bin/sh\necho "falhou com senha-inventada" >&2\nexit 1\n', { mode: 0o755 });
  const { codigo, saida, erro } = await rodar(IMAGEM_BASE, ['loja'], { PATH: comIncus });
  expect(codigo).toBe(1);
  expect(erro).toContain('falhou com ***');
  expect(saida + erro).not.toContain('senha-inventada');
});

it('a mensagem enorme não prende o comando da imagem base, e a senha que o corte parte não aparece', async () => {
  const comIncus = join(raiz, 'com-erro-enorme');
  mkdirSync(comIncus);
  writeFileSync(join(comIncus, 'erro'), erroEnorme('senha-inventada'));
  writeFileSync(join(comIncus, 'incus'), `#!/bin/sh\n/bin/cat ${join(comIncus, 'erro')} >&2\nexit 1\n`, { mode: 0o755 });
  const { codigo, erro } = await rodar(IMAGEM_BASE, ['loja'], { PATH: comIncus }); // o prazo de `rodar` é o que falha se ele prender
  expect(codigo).toBe(1);
  expect(erro).toMatch(/a causa\n$/);
  expect(erro).not.toMatch(/senha|inventada/);
});

it('a mudança de teste que não serve é recusada antes de criar a VM', async () => {
  writeFileSync(join(raiz, 'mudanca.json'), JSON.stringify({ arquivo: '../fora', de: 'a', para: 'b', pagina: '/' }));
  const [fora, inexistente] = await Promise.all(['mudanca.json', 'nenhum.json'].map((arquivo) => rodar(IMAGEM_BASE, ['loja', arquivo])));
  expect(fora).toMatchObject({ codigo: 1, erro: expect.stringContaining('Na mudança de teste, "arquivo"') });
  expect(inexistente).toMatchObject({ codigo: 1, erro: expect.stringContaining('nenhum.json precisa ser um JSON') });
});

it.each(['SIGTERM', 'SIGHUP'] as const)('interrompida por %s, apaga a candidata que criou, e a imagem em uso não muda', async (sinal) => {
  const comIncus = join(raiz, `incus-que-demora-${sinal}`);
  mkdirSync(comIncus);
  const estado = join(comIncus, 'estado');
  const feitas = join(comIncus, 'feitas');
  // Guarda só a candidata: existe entre o \`launch\` e o \`delete\`.
  writeFileSync(join(comIncus, 'incus'), `#!/bin/bash
echo "$*" >> ${feitas}
case "$1" in
  query) case "$2" in
      */snapshots) echo '["/1.0/instances/api-base-loja/snapshots/pronta"]'; exit ;;
      */api-base-loja) echo '{"type":"virtual-machine","profiles":["api-sala"]}'; exit ;;
    esac
    [ -f ${estado} ] && candidata=',{"name":"api-nova-loja","status":"Stopped","config":{"user.api.imagem":"v2"}}'
    echo '[{"name":"api-base-loja","status":"Stopped","config":{}}'"$candidata"']' ;;
  launch) : > ${estado} ;;
  delete) printf '' ; /bin/rm -f ${estado} ;;
  exec) case "$*" in *apt-get*) exec /bin/sleep 30 ;; esac ;;
esac
`, { mode: 0o755 });
  const processo = spawn(process.execPath, ['--import', import.meta.resolve('tsx'), resolve(IMAGEM_BASE), 'loja'], { cwd: raiz, env: { ...ambiente(), PATH: comIncus } });
  let saida = '';
  for (const fluxo of [processo.stdout, processo.stderr]) fluxo.on('data', (dados) => (saida += dados));
  const fim = once(processo, 'close');
  await vi.waitFor(() => expect(saida).toContain('preparando a máquina de teste, 2 de'), 40_000);
  processo.kill(sinal);
  if (sinal === 'SIGHUP') { // o terminal que se fecha manda mais de um, e não recebe mais nada
    processo.stdout.destroy();
    processo.kill(sinal);
  }
  const [codigo] = await fim;
  expect(codigo, saida).toBe(1);
  expect(saida).toContain('A prova foi interrompida.'); // no stderr
  const comandos = readFileSync(feitas, 'utf8').split('\n').filter((linha) => !/^(query|exec)/.test(linha)).filter(Boolean);
  expect(comandos).toEqual([expect.stringMatching(/^launch .* api-nova-loja .*user\.api\.imagem=/), 'delete api-nova-loja --force']);
});
