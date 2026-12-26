import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ErroDeTrava, type Travas } from '../../src/banco/travas.js';
import { Trocas } from '../../src/preparo/troca.js';
import type { Receita } from '../../src/receita.js';
import { ClienteIncus } from '../../src/salas/incus.js';
import { incusFalso, type InstanciaFalsa } from '../apoio/incus-falso.js';
import { TELA_E_API } from '../apoio/receitas-de-exemplo.js';

const ANTIGA: Receita = { ...TELA_E_API, comando: 'antiga' };
const NOVA: Receita = { ...TELA_E_API, comando: 'nova' };

/** As do Postgres, em memória: duram mais que o processo que as pegou só até ele morrer. */
class TravasFalsas implements Travas {
  readonly perdidas = new Set<string>();
  readonly donos = new Map<string, { exclusiva: boolean; quantos: number }>();
  async comTrava<T>(chave: string, { compartilhada = false, esperaMs }: { compartilhada?: boolean; esperaMs: number }, acao: (conferir: () => Promise<void>) => Promise<T>): Promise<T> {
    const prazo = Date.now() + esperaMs;
    for (;;) {
      const dono = this.donos.get(chave);
      if (!dono || (compartilhada && !dono.exclusiva)) break;
      if (Date.now() >= prazo) throw new ErroDeTrava();
      await new Promise((resolver) => setTimeout(resolver, 1));
    }
    const dono = this.donos.get(chave) ?? { exclusiva: !compartilhada, quantos: 0 };
    dono.quantos++;
    this.donos.set(chave, dono);
    try {
      return await acao(async () => { if (this.perdidas.has(chave)) throw new Error('a reserva se perdeu'); });
    } finally {
      if (--dono.quantos === 0) this.donos.delete(chave);
    }
  }
}

let incus: ReturnType<typeof incusFalso>;
let travas: TravasFalsas;
let banco: { receita: Receita; imagem: string | null };

beforeEach(() => {
  incus = incusFalso();
  travas = new TravasFalsas();
  banco = { receita: ANTIGA, imagem: 'v1' };
  por('api-base-x', { 'user.api.imagem': 'v1' });
  por('api-nova-x', { 'user.api.imagem': 'v2' });
  por('sala-x-0a1b2c3d', { 'user.api.projeto': 'x', 'user.api.estado': 'pronta', 'user.api.imagem': 'v1' }, 'Running');
});
afterEach(() => vi.restoreAllMocks());

const por = (nome: string, config: Record<string, string> | null, status = 'Stopped', outros: Partial<InstanciaFalsa> = {}) =>
  void incus.instancias.set(nome, { status, config, ...outros });
const versaoDe = (nome: string) => incus.instancias.get(nome)?.config?.['user.api.imagem'];
const nomes = () => [...incus.instancias.keys()].filter((nome) => !nome.startsWith('sala-')).sort();

/**
 * Um processo que trabalha no mesmo Incus e no mesmo banco. `queda`: ele morre na mudança com este número, antes de ela
 * acontecer ou logo depois.
 */
function processo(queda?: { na: number; depois: boolean }) {
  let mudancas = 0;
  let morto = false;
  async function mudar<T>(fazer: () => T | Promise<T>): Promise<T> {
    if (morto) throw new Error('morto');
    morto = mudancas++ === queda?.na;
    if (morto && !queda!.depois) throw new Error('morto');
    const feito = await fazer();
    if (morto) throw new Error('morto');
    return feito;
  }
  const cliente = new ClienteIncus(async (programa, argumentos) => {
    const fazer = () => executarNoFalso(programa, argumentos);
    if (argumentos[0] !== 'query') return mudar(fazer);
    if (morto) throw new Error('morto');
    return fazer();
  });
  const executarNoFalso = (incus.cliente as unknown as { executor: (programa: string, argumentos: string[]) => Promise<never> }).executor;
  const trocas = new Trocas({
    incus: cliente, travas, intervaloMs: 1, prazoDaRemocaoMs: 30, esperaDaSalaMs: 200,
    projetos: {
      imagemEmUso: async (id) => { if (morto) throw new Error('morto'); return id === 'x' ? banco.imagem : undefined; },
      guardarReceita: (_id, receita, imagem) => mudar(() => { banco = { receita: receita as Receita, imagem: imagem! }; }),
      guardarImagem: (_id, _receita, imagem) => mudar(() => { banco.imagem = imagem; }),
    },
  });
  return { trocas, feitas: () => mudancas };
}
const calar = () => [vi.spyOn(console, 'error').mockImplementation(() => {}), vi.spyOn(console, 'warn').mockImplementation(() => {})];

describe('trocar', () => {
  it('põe a candidata em uso com a receita dela e apaga a que saiu, sem tocar nas salas', async () => {
    const sala = structuredClone(incus.instancias.get('sala-x-0a1b2c3d'));
    await processo().trocas.trocar('x', NOVA, 'v2');
    expect(banco).toEqual({ receita: NOVA, imagem: 'v2' });
    expect(nomes()).toEqual(['api-base-x']);
    expect(versaoDe('api-base-x')).toBe('v2');
    expect(incus.instancias.get('sala-x-0a1b2c3d')).toEqual(sala);
    expect(incus.chamadas.filter((chamada) => chamada[0] !== 'query' && chamada.join(' ').includes('sala-x'))).toEqual([]);
  });

  it('a primeira imagem do projeto, e a que não tem versão por ser de antes disto', async () => {
    banco.imagem = null;
    por('api-base-x', {}, 'Stopped', { snapshots: ['pronta'] });
    await processo().trocas.trocar('x', NOVA, 'v2');
    expect([versaoDe('api-base-x'), nomes()]).toEqual(['v2', ['api-base-x']]);
    incus.instancias.delete('api-base-x');
    por('api-nova-x', { 'user.api.imagem': 'v3' });
    await processo().trocas.trocar('x', NOVA, 'v3');
    expect([versaoDe('api-base-x'), banco.imagem]).toEqual(['v3', 'v3']);
  });

  it('só a imagem: a receita continua a que era', async () => {
    await processo().trocas.trocarImagem('x', ANTIGA, 'v2');
    expect(banco).toEqual({ receita: ANTIGA, imagem: 'v2' });
    expect(versaoDe('api-base-x')).toBe('v2');
  });

  it('sem candidata pronta, não mexe em nada', async () => {
    for (const nova of [undefined, { status: 'Running', config: { 'user.api.imagem': 'v2' } }, { status: 'Stopped', config: {} as Record<string, string> }]) {
      incus.instancias.delete('api-nova-x');
      if (nova) por('api-nova-x', nova.config, nova.status);
      calar();
      await expect(processo().trocas.trocar('x', NOVA, 'v2')).rejects.toThrow('Não há uma imagem nova pronta');
      expect([versaoDe('api-base-x'), banco.imagem]).toEqual(['v1', 'v1']);
    }
  });

  it('só promove a candidata que passou na prova', async () => {
    por('api-nova-x', { 'user.api.imagem': 'outra' });
    await expect(processo().trocas.trocar('x', NOVA, 'v2')).rejects.toThrow('não é a que passou na prova');
    expect([versaoDe('api-base-x'), banco.imagem]).toEqual(['v1', 'v1']);
    expect(incus.chamadas.some(([operacao]) => operacao === 'config' || operacao === 'rename')).toBe(false);
  });

  it('se a reserva se perdeu, não troca nem apaga nada, que pode ser de outro', async () => {
    calar();
    por('api-base-x', { 'user.api.imagem': 'v1' });
    incus.instancias.delete('api-nova-x');
    const { trocas } = processo();
    await expect(trocas.naVez('x', async () => {
      por('api-nova-x', { 'user.api.imagem': 'v2' });
      travas.perdidas.add('preparo:x');
      await trocas.trocar('x', NOVA, 'v2');
    })).rejects.toThrow('a reserva se perdeu');
    expect([nomes(), banco.imagem]).toEqual([['api-base-x', 'api-nova-x'], 'v1']);
    expect(incus.chamadas.every(([operacao]) => operacao === 'query')).toBe(true);
  });

  it('se a trava da imagem se perde antes de gravar, a de antes volta', async () => {
    calar();
    const { trocas } = processo();
    let conferidas = 0;
    vi.spyOn(travas.perdidas, 'has').mockImplementation((chave) => chave === 'imagem:x' && ++conferidas > 1);
    await expect(trocas.trocar('x', NOVA, 'v2')).rejects.toThrow('a reserva se perdeu');
    expect([versaoDe('api-base-x'), banco.imagem, nomes()]).toEqual(['v1', 'v1', ['api-base-x']]);
  });

  it('se o banco recusa a receita, a imagem de antes volta e a candidata é apagada', async () => {
    const { trocas } = processo();
    const recusar = vi.fn(async () => { throw new Error('receita recusada'); });
    (trocas as unknown as { d: { projetos: object } }).d.projetos = { imagemEmUso: async () => banco.imagem, guardarReceita: recusar };
    await expect(trocas.trocar('x', NOVA, 'v2')).rejects.toThrow('receita recusada');
    expect([versaoDe('api-base-x'), nomes(), banco.receita]).toEqual(['v1', ['api-base-x'], ANTIGA]);
  });

  it('se a que saiu não puder ser apagada, a troca vale, e ela sai na próxima vez', async () => {
    calar();
    incus = incusFalso(([operacao]) => (operacao === 'delete' ? { codigo: 1, saida: '', erro: 'ocupada' } : undefined));
    por('api-base-x', { 'user.api.imagem': 'v1' });
    por('api-nova-x', { 'user.api.imagem': 'v2' });
    por('sala-x-0a1b2c3d', { 'user.api.projeto': 'x', 'user.api.imagem': 'v1' }, 'Frozen');
    const sala = structuredClone(incus.instancias.get('sala-x-0a1b2c3d'));
    await processo().trocas.trocar('x', NOVA, 'v2');
    expect([versaoDe('api-base-x'), nomes(), banco]).toEqual(['v2', ['api-base-x', 'api-velha-x'], { receita: NOVA, imagem: 'v2' }]);
    expect(incus.instancias.get('sala-x-0a1b2c3d')).toEqual(sala);
    const instancias = [...incus.instancias];
    incus = incusFalso();
    for (const [nome, instancia] of instancias) incus.instancias.set(nome, instancia);
    await processo().trocas.terminarTrocas();
    expect(nomes()).toEqual(['api-base-x']);
  });
});

describe('queda no meio da troca', () => {
  const RECEITAS: Record<string, Receita> = { v1: ANTIGA, v2: NOVA };
  const PASSOS = 5; // marcar, tirar do nome, gravar, pôr no nome e apagar
  const quedas = Array.from({ length: PASSOS }, (_, na) => [{ na, depois: false }, { na, depois: true }]).flat();

  it('a troca tem os passos que as quedas cobrem', async () => {
    const { trocas, feitas } = processo();
    await trocas.trocar('x', NOVA, 'v2');
    expect(feitas()).toBe(PASSOS);
  });

  it.each(quedas)('passo $na, depois de feito: $depois: a subida deixa imagem e receita da mesma versão, e nada sobra', async (queda) => {
    calar();
    await processo(queda).trocas.trocar('x', NOVA, 'v2').catch(() => {});
    await processo().trocas.terminarTrocas();
    expect(nomes()).toEqual(['api-base-x']);
    expect(versaoDe('api-base-x')).toBe(banco.imagem);
    expect(banco.receita).toEqual(RECEITAS[banco.imagem!]);
    expect(incus.instancias.has('sala-x-0a1b2c3d')).toBe(true);
  });

  it.each(quedas)('passo $na, depois de feito: $depois: mesmo antes da próxima subida, a sala abre com as duas da mesma versão', async (queda) => {
    calar();
    await processo(queda).trocas.trocar('x', NOVA, 'v2').catch(() => {});
    const [versao, receita] = await processo().trocas.usarImagem('x', async () => [versaoDe('api-base-x'), banco.receita] as const);
    expect(receita).toEqual(RECEITAS[versao!]);
  });
});

describe('abrir sala durante a troca', () => {
  it('espera a troca terminar, e a troca espera a cópia em andamento', async () => {
    const passos: string[] = [];
    const copia = Promise.withResolvers<void>();
    const { trocas } = processo();
    const aberta = trocas.usarImagem('x', async () => { passos.push('copiando'); await copia.promise; passos.push(`copiou ${versaoDe('api-base-x')}`); });
    await vi.waitFor(() => expect(passos).toEqual(['copiando']));
    const troca = processo().trocas.trocar('x', NOVA, 'v2').then(() => passos.push('trocou'));
    await new Promise((resolver) => setTimeout(resolver, 20));
    expect(versaoDe('api-base-x')).toBe('v1');
    copia.resolve();
    await Promise.all([aberta, troca]);
    expect(passos).toEqual(['copiando', 'copiou v1', 'trocou']);
    expect(await trocas.usarImagem('x', async () => versaoDe('api-base-x'))).toBe('v2');
  });

  it('não espera para sempre, e diz o que está acontecendo', async () => {
    void travas.comTrava('imagem:x', { esperaMs: 0 }, () => new Promise(() => {}));
    await expect(processo().trocas.usarImagem('x', async () => 1)).rejects.toThrow(/está sendo trocada.*Tente abrir a sala de novo/);
  });

  it('o erro da cópia é o dela', async () => {
    await expect(processo().trocas.usarImagem('x', async () => { throw new Error('sem disco'); })).rejects.toThrow('sem disco');
  });
});

describe('a vez de cada projeto', () => {
  it('um de cada vez, com um erro claro', async () => {
    const { trocas } = processo();
    await trocas.naVez('x', async () => {
      await expect(processo().trocas.naVez('x', async () => 1)).rejects.toThrow('já está em andamento');
      expect(await processo().trocas.naVez('y', async () => 1)).toBe(1);
    });
  });

  it('começa sem as sobras da vez anterior, e não deixa as dela, mesmo na falha', async () => {
    por('prova-x-0a1b2c3d', { 'user.api.prova': '1' }, 'Running');
    const { trocas } = processo();
    await expect(trocas.naVez('x', async () => {
      expect(nomes()).toEqual(['api-base-x']);
      por('api-nova-x', { 'user.api.imagem': 'v3' });
      throw new Error('reprovou');
    })).rejects.toThrow('reprovou');
    expect(nomes()).toEqual(['api-base-x']);
  });

  it('a subida não mexe na candidata nem na prova de quem está trabalhando', async () => {
    const { trocas } = processo();
    await trocas.naVez('x', async () => {
      por('api-nova-x', { 'user.api.imagem': 'v3' });
      por('prova-x-0a1b2c3d', { 'user.api.prova': '1' }, 'Running');
      await processo().trocas.terminarTrocas();
      expect(nomes()).toEqual(['api-base-x', 'api-nova-x', 'prova-x-0a1b2c3d']);
    });
  });
});

describe('o que não é desta plataforma', () => {
  it.each<[string, string | null, Record<string, string> | null, string, Partial<InstanciaFalsa>]>([
    ['sem versão, com uma no banco', 'v1', {}, 'Stopped', { snapshots: ['pronta'] }], ['de outra versão', 'v1', { 'user.api.imagem': 'v7' }, 'Stopped', { snapshots: ['pronta'] }],
    ['ainda sendo criada', 'v1', null, 'Stopped', {}], ['sem o snapshot', null, {}, 'Stopped', {}], ['ligada', null, {}, 'Running', { snapshots: ['pronta'] }],
    ['sem o perfil das salas', null, {}, 'Stopped', { snapshots: ['pronta'], perfis: ['default'] }],
  ])('a que ocupa o nome da imagem em uso não é tocada: %s', async (_qual, imagem, config, status, outros) => {
    banco.imagem = imagem;
    por('api-base-x', config, status, outros);
    const antes = structuredClone(incus.instancias.get('api-base-x'));
    calar();
    await expect(processo().trocas.trocar('x', NOVA, 'v2')).rejects.toThrow('não foi criada pela plataforma');
    const acao = vi.fn();
    await expect(processo().trocas.naVez('x', acao)).rejects.toThrow('não foi criada pela plataforma'); // antes de meia hora de prova
    expect(acao).not.toHaveBeenCalled();
    expect(incus.instancias.get('api-base-x')).toEqual(antes);
    expect(banco.imagem).toBe(imagem);
    expect(incus.chamadas.filter((chamada) => chamada[0] !== 'query' && chamada.includes('api-base-x'))).toEqual([]);
  });

  it('sem a marca, nada é apagado nem muda de nome', async () => {
    const [, avisos] = calar();
    incus.instancias.delete('api-nova-x');
    const alheias = ['api-nova-x', 'api-velha-x', 'prova-x-0a1b2c3d', 'prova-x', 'outra-vm'];
    for (const nome of alheias) por(nome, {});
    await processo().trocas.terminarTrocas();
    for (const nome of alheias) expect(incus.instancias.has(nome), nome).toBe(true);
    expect(avisos).toHaveBeenCalled();
    await expect(processo().trocas.naVez('x', async () => 1)).rejects.toThrow('não foi criada pela plataforma');
  });

  it('a imagem de um projeto que o banco não conhece fica como está, com um aviso', async () => {
    const [, avisos] = calar();
    por('api-velha-z', { 'user.api.imagem': 'v9', 'user.api.trocada': '1' });
    await processo().trocas.terminarTrocas();
    expect(incus.instancias.has('api-velha-z')).toBe(true);
    expect(avisos).toHaveBeenCalledWith(expect.stringContaining('"z"'));
  });

  it('a que ainda está sendo criada é esperada, e depois apagada', async () => {
    por('api-nova-x', null, 'Running');
    setTimeout(() => por('api-nova-x', { 'user.api.imagem': 'v3' }, 'Running'), 15);
    await processo().trocas.terminarTrocas();
    expect(nomes()).toEqual(['api-base-x']);
  });
});

it('sem nada pendente, a subida só lista', async () => {
  incus.instancias.delete('api-nova-x');
  await processo().trocas.terminarTrocas();
  expect(incus.chamadas.every(([operacao]) => operacao === 'query')).toBe(true);
});

describe('o que sobrou', () => {
  it('é tentado de novo até sair, também o que aparece depois, e avisa uma vez só', async () => {
    const [, avisos] = calar();
    const { trocas } = processo();
    let falhas = 3;
    const remover = vi.spyOn(ClienteIncus.prototype, 'remover').mockImplementation(async (nome: string) => {
      if (falhas-- > 0) throw new Error('ocupada');
      incus.instancias.delete(nome);
    });
    const parar = trocas.iniciar(1, 1);
    await vi.waitFor(() => expect(nomes()).toEqual(['api-base-x']));
    expect(avisos.mock.calls.length).toBeLessThanOrEqual(1);
    por('prova-x-0000000a', { 'user.api.prova': '1' }, 'Running');
    await vi.waitFor(() => expect(nomes()).toEqual(['api-base-x']));
    parar();
    remover.mockRestore();
  });
});

describe('ao subir', () => {
  it('insiste até o Incus responder, e avisa uma vez só', async () => {
    const [, avisos] = calar();
    let fora = 3;
    incus = incusFalso(([operacao]) => (operacao === 'query' && fora-- > 0 ? { codigo: 1, saida: '', erro: 'fora do ar' } : undefined));
    por('api-base-x', { 'user.api.imagem': 'v1' });
    por('api-nova-x', { 'user.api.imagem': 'v2' });
    const parar = processo().trocas.iniciar(1);
    await vi.waitFor(() => expect(nomes()).toEqual(['api-base-x']));
    expect(avisos).toHaveBeenCalledOnce();
    const { length } = incus.chamadas;
    await new Promise((resolver) => setTimeout(resolver, 20));
    expect(incus.chamadas).toHaveLength(length);
    parar();
  });

  it('para de insistir quando a plataforma para', async () => {
    calar();
    incus = incusFalso(() => ({ codigo: 1, saida: '', erro: 'fora do ar' }));
    const parar = processo().trocas.iniciar(1);
    await vi.waitFor(() => expect(incus.chamadas.length).toBeGreaterThan(2));
    parar();
    await new Promise((resolver) => setTimeout(resolver, 5));
    const { length } = incus.chamadas;
    await new Promise((resolver) => setTimeout(resolver, 20));
    expect(incus.chamadas).toHaveLength(length);
  });
});
