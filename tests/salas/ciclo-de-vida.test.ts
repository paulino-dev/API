import { randomBytes } from 'node:crypto';
import { rmSync } from 'node:fs';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { abrirBanco, type Banco } from '../../src/banco/banco.js';
import { Projetos } from '../../src/projetos/projetos.js';
import { CicloDeVida } from '../../src/salas/ciclo-de-vida.js';
import type { Sala } from '../../src/salas/gerente.js';
import { Salas } from '../../src/salas/salas.js';
import { criarCifra } from '../../src/seguranca/cifra.js';
import type { Usuario } from '../../src/usuarios/usuarios.js';
import { criarEsquemaDeTeste, type EsquemaDeTeste } from '../apoio/banco-de-teste.js';
import { GerenteFalso, novaSala } from '../apoio/gerente-falso.js';
import { criarRaizDeTeste, DADOS } from '../apoio/projeto-de-teste.js';

vi.setConfig({ testTimeout: 30_000, hookTimeout: 30_000 });

const [A, B, C] = ['0000000a', '0000000b', '0000000c'];
const MINUTO = 60_000;
const DIA = 24 * 60 * MINUTO;
const INICIO = Date.parse('2026-12-25T12:00:00.000Z');

let raiz: string;
let esquema: EsquemaDeTeste | undefined;
let banco: Banco;
let projetos: Projetos;
let ana: Usuario;
beforeAll(async () => {
  raiz = criarRaizDeTeste();
  esquema = await criarEsquemaDeTeste();
  banco = await abrirBanco(esquema.url);
  projetos = new Projetos(banco, criarCifra(randomBytes(32)), raiz);
  await projetos.criar({ ...DADOS, id: 'demo', nome: 'Demonstração' });
  [ana] = (await banco.consultar<Usuario>(
    `INSERT INTO usuarios (nome, email, resumo_da_senha, papel) VALUES ('Ana', 'ana@exemplo.com', 'x', 'cliente')
     RETURNING id, nome, email, papel, ativo`,
  )) as [Usuario];
});
afterAll(async () => {
  await banco?.fechar();
  await esquema?.apagar();
  rmSync(raiz, { recursive: true, force: true });
});
let hora: number;
let registro: ReturnType<typeof vi.spyOn>;
beforeEach(async () => {
  await banco.consultar('TRUNCATE sessoes, salas');
  hora = INICIO;
  registro = vi.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

/** Todas usadas no INICIO, prontas e sem pedido em andamento, a não ser que se diga outra coisa. */
async function montar(estados: Record<string, Sala['estado']> = { [A]: 'pronta' }) {
  const gerente = new GerenteFalso(Object.entries(estados).map(([id, estado]) => novaSala({ id, estado })), { host: '10.77.0.9', porta: 80 });
  for (const id of Object.keys(estados)) {
    await banco.consultar(
      `INSERT INTO salas (id, projeto_id, usuario_id, branch, teto_usd, usada_em) VALUES ($1, 'demo', $2, 'main', 2.5, $3)`,
      [id, ana.id, new Date(INICIO)],
    );
  }
  const ocupadas = new Map<string, boolean | undefined>(Object.keys(estados).map((id) => [id, false]));
  const subir = () => {
    const salas = new Salas({ banco, projetos, gerente, limites: { ativas: 3, total: 8 }, pastaDeDados: '/dados' });
    const ciclo = new CicloDeVida({
      salas, gerente, banco, prazos: { pausaAposMin: 30, encerrarAposDias: 7 }, ocupada: (id) => ocupadas.get(id), agora: () => hora,
    });
    return { salas, ciclo };
  };
  return { gerente, ocupadas, subir, ...subir() };
}
const usadaEm = async (id: string) =>
  (await banco.consultar<{ usada: Date }>('SELECT usada_em AS usada FROM salas WHERE id = $1', [id]))[0]!.usada.getTime();
const log = () => registro.mock.calls.map((chamada: unknown[]) => chamada.join(' ')).join('\n');

describe('pausa', () => {
  it('com 29 minutos sem uso, não; com 31, sim', async () => {
    const { gerente, ciclo } = await montar();
    hora = INICIO + 29 * MINUTO;
    await ciclo.conferir();
    expect(gerente.pausadas).toEqual([]);
    hora = INICIO + 31 * MINUTO;
    await ciclo.conferir();
    expect(gerente.pausadas).toEqual([A]);
    await ciclo.conferir();
    expect(gerente.pausadas).toEqual([A]);
  });

  it('o pedido que dura mais que o prazo conta como uso até o fim', async () => {
    const { gerente, ocupadas, ciclo } = await montar();
    ocupadas.set(A, true);
    for (let minuto = 1; minuto <= 45; minuto++) {
      hora = INICIO + minuto * MINUTO;
      await ciclo.conferir();
    }
    ocupadas.set(A, false);
    hora = INICIO + (45 + 29) * MINUTO;
    await ciclo.conferir();
    expect(gerente.pausadas).toEqual([]);
    hora = INICIO + (45 + 30) * MINUTO;
    await ciclo.conferir();
    expect(gerente.pausadas).toEqual([A]);
  });

  it('sem saber se há um pedido em andamento, não pausa nem conta como uso, e tenta no minuto seguinte', async () => {
    const { gerente, ocupadas, ciclo } = await montar();
    ocupadas.set(A, undefined);
    hora = INICIO + 40 * MINUTO;
    await ciclo.conferir();
    expect(gerente.pausadas).toEqual([]);
    ocupadas.set(A, false);
    await ciclo.conferir();
    expect(gerente.pausadas).toEqual([A]);
  });

  it('o uso que chega durante a pausa traz a sala de volta', async () => {
    const { gerente, ciclo } = await montar();
    const pausar = gerente.pausar.bind(gerente);
    gerente.pausar = async (id) => {
      await pausar(id);
      hora += 200;
      ciclo.usou(id);
    };
    hora = INICIO + 31 * MINUTO;
    await ciclo.conferir();
    expect([gerente.pausadas, gerente.retomadas]).toEqual([[A], [A]]);
    expect(gerente.salas[0]!.estado).toBe('pronta');
    await ciclo.conferir();
    expect(gerente.pausadas).toEqual([A]);
  });

  it('a falha numa sala não impede as outras, e a mesma não é registrada a cada minuto', async () => {
    const { gerente, ciclo } = await montar({ [A]: 'pronta', [B]: 'pronta' });
    const pausar = gerente.pausar.bind(gerente);
    gerente.pausar = async (id) => {
      if (id === A) throw new Error('incus ocupado');
      return pausar(id);
    };
    hora = INICIO + 31 * MINUTO;
    await ciclo.conferir();
    await ciclo.conferir();
    expect(gerente.pausadas).toEqual([B]);
    expect(log().match(/incus ocupado/g)).toHaveLength(1);
  });

  it('com o Incus fora do ar, só registra', async () => {
    const { gerente, ciclo } = await montar();
    vi.spyOn(gerente, 'consultar').mockRejectedValueOnce(new Error('fora do ar'));
    hora = INICIO + 31 * MINUTO;
    await ciclo.conferir();
    expect(log()).toContain('fora do ar');
    await ciclo.conferir();
    expect(gerente.pausadas).toEqual([A]);
  });
});

describe('uso', () => {
  it('é gravado no máximo uma vez por minuto por sala, e o que não foi gravado também vale', async () => {
    const { gerente, ciclo } = await montar({ [A]: 'pronta', [B]: 'pausada' });
    const consultar = vi.spyOn(banco, 'consultar');
    for (const segundos of [0, 1, 30, 59]) {
      hora = INICIO + MINUTO + segundos * 1000;
      ciclo.usou(A);
      ciclo.usou(B);
    }
    await vi.waitFor(async () => expect(await usadaEm(A)).toBe(INICIO + MINUTO));
    expect(consultar.mock.calls.filter(([sql]) => sql.startsWith('UPDATE'))).toHaveLength(2);
    hora = INICIO + MINUTO + 59_000 + 30 * MINUTO - 1;
    await ciclo.conferir();
    expect(gerente.pausadas).toEqual([]);
    ciclo.usou(A);
    await vi.waitFor(async () => expect(await usadaEm(A)).toBe(hora));
  });

  it('com o banco fora do ar, registra e grava no próximo', async () => {
    const { ciclo } = await montar();
    hora = INICIO + MINUTO;
    vi.spyOn(banco, 'consultar').mockRejectedValueOnce(new Error('banco fora'));
    ciclo.usou(A);
    await vi.waitFor(() => expect(log()).toContain('banco fora'));
    hora += 1000;
    ciclo.usou(A);
    await vi.waitFor(async () => expect(await usadaEm(A)).toBe(hora));
  });
});

describe('encerramento por prazo', () => {
  it('7 dias depois do último uso, em qualquer estado, guardando antes o que mudou', async () => {
    const { gerente, ciclo } = await montar({ [A]: 'pausada', [B]: 'pronta', [C]: 'falhou' });
    hora = INICIO + 7 * DIA - 1000;
    await ciclo.conferir();
    expect(gerente.destruidas).toEqual([]);
    hora = INICIO + 7 * DIA;
    await ciclo.conferir();
    expect(gerente.destruidas.sort()).toEqual([A, B, C]);
    expect(gerente.guardadas.map(({ id }) => id).sort()).toEqual([A, B]);
    expect(await banco.consultar('SELECT 1 FROM salas WHERE encerrada_em IS NULL')).toEqual([]);
  });

  it('conta do último uso, e não da abertura nem da pausa', async () => {
    const { gerente, ciclo } = await montar();
    hora = INICIO + 3 * DIA;
    ciclo.usou(A);
    hora += 31 * MINUTO;
    await ciclo.conferir();
    expect(gerente.pausadas).toEqual([A]);
    hora = INICIO + 10 * DIA - MINUTO;
    await ciclo.conferir();
    expect(gerente.destruidas).toEqual([]);
    hora = INICIO + 10 * DIA;
    await ciclo.conferir();
    expect(gerente.destruidas).toEqual([A]);
  });

  it('vale o tempo com a plataforma desligada, mas nada é destruído nos primeiros minutos', async () => {
    const { gerente, subir } = await montar({ [A]: 'pausada' });
    hora = INICIO + 8 * DIA;
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    const { ciclo } = subir();
    const conferir = vi.spyOn(ciclo, 'conferir');
    const parar = ciclo.iniciar();
    const passar = async () => {
      hora += MINUTO;
      vi.advanceTimersByTime(MINUTO);
      await conferir.mock.results.at(-1)!.value;
    };
    for (let i = 0; i < 4; i++) await passar();
    expect([conferir.mock.calls.length, gerente.destruidas]).toEqual([4, []]);
    await passar();
    expect(gerente.destruidas).toEqual([A]);
    parar();
    vi.advanceTimersByTime(5 * MINUTO);
    expect(conferir).toHaveBeenCalledTimes(5);
  });

  it('sem conseguir guardar, não destrói: registra e tenta no dia seguinte, sem impedir as outras', async () => {
    const { gerente, ciclo } = await montar({ [A]: 'pausada', [B]: 'pausada' });
    const guardar = gerente.guardarAlteracoes.bind(gerente);
    const tentativas: string[] = [];
    gerente.guardarAlteracoes = async (id, destino) => {
      tentativas.push(id);
      if (id === A) throw new Error('git quebrou');
      return guardar(id, destino);
    };
    hora = INICIO + 7 * DIA;
    await ciclo.conferir();
    hora += DIA - 1000;
    await ciclo.conferir();
    expect(gerente.destruidas).toEqual([B]);
    expect(tentativas.sort()).toEqual([A, B]);
    expect(log()).toContain('git quebrou');
    gerente.guardarAlteracoes = guardar;
    hora += 1000;
    await ciclo.conferir();
    expect(gerente.destruidas).toEqual([B, A]);
  });

  it('a pronta que não pôde ser guardada ainda é pausada', async () => {
    const { gerente, ciclo } = await montar();
    gerente.guardarAlteracoes = async () => { throw new Error('git quebrou'); };
    hora = INICIO + 7 * DIA;
    await ciclo.conferir();
    await ciclo.conferir();
    expect([gerente.destruidas, gerente.pausadas]).toEqual([[], [A]]);
  });

  it('quem volta enquanto as alterações são guardadas fica com a sala', async () => {
    const { gerente, ciclo } = await montar({ [A]: 'pausada' });
    const guardar = gerente.guardarAlteracoes.bind(gerente);
    gerente.guardarAlteracoes = async (id, destino) => { ciclo.usou(id); return guardar(id, destino); };
    hora = INICIO + 7 * DIA;
    await ciclo.conferir();
    expect(gerente.destruidas).toEqual([]);
  });

  it('a instância sem dono no banco não é tocada', async () => {
    const { gerente, ciclo } = await montar({});
    gerente.salas = [novaSala({ id: A, criadaEm: '2020-01-01T00:00:00.000Z' }), novaSala({ id: B, estado: 'pausada' })];
    hora = INICIO + 30 * DIA;
    await ciclo.conferir();
    expect([gerente.pausadas, gerente.guardadas, gerente.destruidas]).toEqual([[], [], []]);
  });
});

it('uma conferência por vez', async () => {
  const { gerente, ciclo } = await montar();
  const consultar = vi.spyOn(gerente, 'consultar');
  hora = INICIO + 31 * MINUTO;
  await Promise.all([ciclo.conferir(), ciclo.conferir()]);
  expect(gerente.pausadas).toEqual([A]);
  const antes = consultar.mock.calls.length;
  await ciclo.conferir();
  expect(consultar.mock.calls.length).toBeGreaterThan(antes);
});
