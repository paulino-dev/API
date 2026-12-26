import { randomBytes } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { EventoGuardado } from '../../agente/src/protocolo.ts';
import { abrirBanco, type Banco } from '../../src/banco/banco.js';
import { Chat } from '../../src/chat/chat.js';
import { ClienteDoAgente } from '../../src/chat/cliente-do-agente.js';
import { Projetos } from '../../src/projetos/projetos.js';
import { CicloDeVida } from '../../src/salas/ciclo-de-vida.js';
import type { Sala } from '../../src/salas/gerente.js';
import { Salas } from '../../src/salas/salas.js';
import { criarCifra } from '../../src/seguranca/cifra.js';
import type { Usuario } from '../../src/usuarios/usuarios.js';
import { criarEsquemaDeTeste, type EsquemaDeTeste } from '../apoio/banco-de-teste.js';
import { GerenteFalso, novaSala } from '../apoio/gerente-falso.js';
import { criarRaizDeTeste, DADOS } from '../apoio/projeto-de-teste.js';
import { ContasFalsas, ConversaFalsa, pedido, subirServico, TOKEN } from '../apoio/servico-falso.js';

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
  await banco.consultar('TRUNCATE sessoes, salas CASCADE');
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

  it.each([['ocupado', true], ['mudo, ou recém-ligado', undefined]])(
    'o agente %s adia a pausa, mas só até 2 horas depois do último uso, e não conta como uso', async (_caso, ocupada) => {
      const { gerente, ocupadas, ciclo } = await montar();
      ocupadas.set(A, ocupada);
      for (const minutos of [31, 60, 119]) {
        hora = INICIO + minutos * MINUTO;
        await ciclo.conferir();
      }
      expect([gerente.pausadas, await usadaEm(A)]).toEqual([[], INICIO]);
      hora = INICIO + 120 * MINUTO;
      await ciclo.conferir();
      expect([gerente.pausadas, await usadaEm(A)]).toEqual([[A], INICIO]);
    });

  it('também espera os primeiros minutos depois de a plataforma subir', async () => {
    const { gerente, subir } = await montar();
    hora = INICIO + 2 * DIA;
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    const { ciclo } = subir();
    const parar = ciclo.iniciar();
    hora += 5 * MINUTO - 1;
    await ciclo.conferir();
    expect(gerente.pausadas).toEqual([]);
    hora += 1;
    await ciclo.conferir();
    expect(gerente.pausadas).toEqual([A]);
    parar();
  });

  it('se ele fica livre antes disso, vale o prazo de sempre', async () => {
    const { gerente, ocupadas, ciclo } = await montar();
    ocupadas.set(A, undefined);
    hora = INICIO + 40 * MINUTO;
    await ciclo.conferir();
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

describe('com a conversa de verdade', () => {
  const fim = (n: number): EventoGuardado => (
    { n, quando: 'q', tipo: 'fim', situacao: 'concluido', custoUsd: 0, custoDaSalaUsd: 0, duracaoMs: 1 });
  const fechar: (() => unknown)[] = [];
  afterEach(async () => { for (const acao of fechar.splice(0)) await acao(); });

  async function comConversa() {
    const { gerente, subir } = await montar();
    const dados = mkdtempSync(join(tmpdir(), 'api-ciclo-'));
    const conversa = new ConversaFalsa();
    const servico = await subirServico(conversa);
    fechar.push(() => servico.parar(), () => rmSync(dados, { recursive: true, force: true }));
    const ligar = async () => {
      const { salas } = subir();
      const chat = new Chat({
        pastaDeDados: dados, contas: new ContasFalsas(), esperaDaReposicaoMs: 0, usou: (id) => ciclo.usou(id),
        conectar: () => new ClienteDoAgente(servico.endereco, TOKEN, { esperaInicialMs: 10, esperaMaximaMs: 40 }),
      });
      const ciclo = new CicloDeVida({
        salas, gerente, banco, prazos: { pausaAposMin: 30, encerrarAposDias: 7 }, ocupada: (id) => chat.ocupada(id), agora: () => hora,
      });
      const sala = novaSala({ id: A });
      chat.acompanhar(sala, servico.endereco);
      fechar.unshift(() => chat.encerrar(A));
      await vi.waitFor(() => expect(chat.ocupada(A)).toBeDefined());
      return { chat, ciclo, pedir: () => chat.pedir(sala, servico.endereco, 'oi') };
    };
    const conferirAte = async (ciclo: CicloDeVida, minutos: number, passo = 1) => {
      for (const alvo = INICIO + minutos * MINUTO; hora < alvo;) {
        hora = Math.min(alvo, hora + passo * MINUTO);
        await ciclo.conferir();
      }
    };
    return { gerente, conversa, ligar, conferirAte };
  }

  it('o pedido de 90 minutos não deixa a sala pausar, e a pessoa tem 30 minutos depois do fim', async () => {
    const { gerente, conversa, ligar, conferirAte } = await comConversa();
    const { chat, ciclo, pedir } = await ligar();
    await pedir();
    conversa.emitir(pedido(1));
    await vi.waitFor(() => expect(chat.ocupada(A)).toBe(true));
    await conferirAte(ciclo, 90);
    hora += 30_000; // entre duas conferências
    conversa.emitir(fim(2));
    await vi.waitFor(() => expect(chat.ocupada(A)).toBe(false));
    await conferirAte(ciclo, 120);
    expect(gerente.pausadas).toEqual([]);
    hora = INICIO + 120.5 * MINUTO;
    await ciclo.conferir();
    expect(gerente.pausadas).toEqual([A]);
  });

  it('o `pedido` que a VM inventa, sem `fim`, não segura a sala: pausa em 2 horas e acaba em 7 dias', async () => {
    const { gerente, conversa, ligar, conferirAte } = await comConversa();
    const { chat, ciclo } = await ligar();
    conversa.emitir(pedido(1));
    await vi.waitFor(() => expect(chat.ocupada(A)).toBe(true));
    await conferirAte(ciclo, 119);
    expect(gerente.pausadas).toEqual([]);
    await conferirAte(ciclo, 120);
    expect(gerente.pausadas).toEqual([A]);
    await conferirAte(ciclo, 7 * 24 * 60, 60);
    expect(gerente.destruidas).toEqual([A]);
  });

  it('o `fim` repetido ou inventado não renova nada', async () => {
    const { gerente, conversa, ligar, conferirAte } = await comConversa();
    const { chat, ciclo } = await ligar();
    for (let n = 1; n <= 29; n += 2) {
      await conferirAte(ciclo, n);
      conversa.emitir(pedido(n), fim(n + 1));
    }
    await vi.waitFor(() => expect(chat.ocupada(A)).toBe(false));
    await conferirAte(ciclo, 30);
    expect(gerente.pausadas).toEqual([A]);
  });

  it('a plataforma reiniciada no meio de um pedido não pausa a sala antes das 2 horas', async () => {
    const { gerente, conversa, ligar, conferirAte } = await comConversa();
    const antes = await ligar();
    await antes.pedir();
    conversa.emitir(pedido(1));
    await vi.waitFor(() => expect(antes.chat.ocupada(A)).toBe(true));
    await conferirAte(antes.ciclo, 20);
    antes.chat.encerrar(A);
    const { chat, ciclo } = await ligar();
    expect(chat.ocupada(A)).toBe(true);
    await conferirAte(ciclo, 119);
    expect(gerente.pausadas).toEqual([]);
    await conferirAte(ciclo, 120);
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

  it('diz por que a vencida não foi encerrada, até alguém a usar ou ela poder ser guardada', async () => {
    const { gerente, ciclo } = await montar({ [A]: 'pausada', [B]: 'pausada', [C]: 'pausada' });
    const guardar = gerente.guardarAlteracoes.bind(gerente);
    gerente.guardarAlteracoes = async () => { throw new Error('git quebrou'); };
    vi.spyOn(gerente, 'destruir').mockRejectedValue(new Error('incus quebrou'));
    const motivos = () => [A, B, C].map((id) => ciclo.porQueNaoGuardou(id));
    expect(motivos()).toEqual([undefined, undefined, undefined]);
    hora = INICIO + 7 * DIA;
    await ciclo.conferir();
    expect(motivos()).toEqual(Array(3).fill('git quebrou'));
    ciclo.usou(A);
    expect(motivos()).toEqual([undefined, 'git quebrou', 'git quebrou']);
    // Guardada, mas a VM não pôde ser removida: o aviso já não é verdade.
    gerente.guardarAlteracoes = guardar;
    hora += DIA;
    await ciclo.conferir();
    expect(motivos()).toEqual([undefined, undefined, undefined]);
  });

  it('com outra operação em andamento, tenta no minuto seguinte, e não no outro dia', async () => {
    const { gerente, salas, ciclo } = await montar({ [A]: 'pausada' });
    const demora = Promise.withResolvers<void>();
    const retomar = vi.spyOn(gerente, 'retomar').mockImplementation(async () => { await demora.promise; throw new Error('não voltou'); });
    const retomada = salas.retomar(ana, A).catch(() => {});
    await vi.waitFor(() => expect(retomar).toHaveBeenCalled());
    hora = INICIO + 7 * DIA;
    await ciclo.conferir();
    expect(gerente.guardadas).toEqual([]);
    demora.resolve();
    await retomada;
    hora += MINUTO;
    await ciclo.conferir();
    expect(gerente.destruidas).toEqual([A]);
  });

  it('a retomada pedida enquanto as alterações são guardadas espera a vez, e a sala fica', async () => {
    const { gerente, salas, ciclo } = await montar({ [A]: 'pausada' });
    const guardar = gerente.guardarAlteracoes.bind(gerente);
    let retomada: Promise<void> | undefined;
    for (const avisa of [true, false]) { // o aviso de uso chega antes; sem ele, basta a retomada estar na fila
      gerente.mudar(A, 'pausada');
      gerente.guardarAlteracoes = async (id, destino) => {
        if (avisa) ciclo.usou(id);
        retomada = salas.retomar(ana, id);
        await new Promise((resolver) => setTimeout(resolver, 50));
        expect(gerente.salas[0]!.estado).toBe('pausada');
        return guardar(id, destino);
      };
      hora += 8 * DIA;
      await ciclo.conferir();
      await retomada;
      expect(gerente.destruidas).toEqual([]);
      expect(gerente.salas[0]!.estado).toBe('pronta');
    }
    expect(gerente.retomadas).toEqual([A, A]);
  });

  it('a desligada também é encerrada, guardando o que mudou, e nunca é pausada', async () => {
    const { gerente, ciclo } = await montar({ [A]: 'desligada' });
    hora = INICIO + 3 * DIA;
    await ciclo.conferir();
    expect([gerente.pausadas, gerente.destruidas]).toEqual([[], []]);
    hora = INICIO + 7 * DIA;
    await ciclo.conferir();
    expect([gerente.guardadas.length, gerente.destruidas]).toEqual([1, [A]]);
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

it('cada conferência também arruma as VMs que ficaram ligadas', async () => {
  const { gerente, ciclo } = await montar();
  await ciclo.conferir();
  await ciclo.conferir();
  expect(gerente.arrumacoes).toBe(2);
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
