import { randomBytes } from 'node:crypto';
import { rmSync } from 'node:fs';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { DesfechoDoPreparo, Entrega } from '../../agente/src/entrega.ts';
import { PEDIDO_DE_ESTUDO, PEDIDO_DE_PREPARO } from '../../agente/src/instrucoes-do-preparo.ts';
import type { Anotacao, Evento, Situacao } from '../../agente/src/protocolo.ts';
import { abrirBanco, type Banco } from '../../src/banco/banco.js';
import { RespostaInvalida, type Acompanhamento, type RespostaDoPedido } from '../../src/chat/cliente-do-agente.js';
import { Conhecimento } from '../../src/conhecimento/conhecimento.js';
import { Preparos, type DependenciasDosPreparos, type EstadoDoPreparo } from '../../src/preparo/preparos.js';
import type { ResultadoDaProva } from '../../src/preparo/prova.js';
import { Projetos } from '../../src/projetos/projetos.js';
import { criarCifra } from '../../src/seguranca/cifra.js';
import { criarEsquemaDeTeste, type EsquemaDeTeste } from '../apoio/banco-de-teste.js';
import { CHAVES, criarRaizDeTeste, DADOS } from '../apoio/projeto-de-teste.js';
import { DEMONSTRACAO, TELA_E_API } from '../apoio/receitas-de-exemplo.js';

vi.setConfig({ testTimeout: 30_000, hookTimeout: 30_000 });

const { receita: _receita, dadosFicticios: _dados, demonstracao: _usuarios, ...SEM_ARQUIVOS } = DADOS;
const RECEITA = { ...TELA_E_API, tecnologias: [{ nome: 'PHP', versao: '8.3' }] };
const ENTREGA: Entrega = { receita: RECEITA, mudanca: { arquivo: 'a.php', de: 'Olá', para: 'Oi', pagina: '/' } };
const ENTREGOU: DesfechoDoPreparo = { tipo: 'receita', ...ENTREGA };
const PERGUNTOU: DesfechoDoPreparo = { tipo: 'pergunta', pergunta: 'Qual das duas aplicações?' };
const PASSOU: ResultadoDaProva = { passou: true, versao: 'v1', temposMs: {} };
const REPROVOU: ResultadoDaProva = { passou: false, etapa: 'paginas', motivo: 'A página inicial respondeu 500.' };
const SEGREDO = 'segredo-inventado-do-projeto';

interface Turno {
  situacao?: Situacao;
  custoUsd?: number;
  desfecho?: DesfechoDoPreparo | null | Error;
  anotacoes?: Omit<Anotacao, 'n'>[];
  durante?: () => unknown;
  preso?: boolean; // nunca termina
}

let raiz: string;
let esquema: EsquemaDeTeste | undefined;
let banco: Banco;
let projetos: Projetos;
beforeAll(async () => {
  raiz = criarRaizDeTeste();
  esquema = await criarEsquemaDeTeste();
  banco = await abrirBanco(esquema.url);
  projetos = new Projetos(banco, criarCifra(randomBytes(32)), raiz);
});
afterAll(async () => {
  await banco?.fechar();
  await esquema?.apagar();
  rmSync(raiz, { recursive: true, force: true });
});
beforeEach(async () => {
  await banco.consultar('TRUNCATE usuarios, projetos CASCADE');
  for (const id of ['loja', 'horta']) {
    await projetos.criar({ ...SEM_ARQUIVOS, ...CHAVES, id, nome: id === 'loja' ? 'Loja Azul' : 'Horta', repositorio: `https://github.com/exemplo/${id}-web.git`, segredosDeTeste: { SENHA: SEGREDO } });
  }
  vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
});

const abertos: Preparos[] = [];
afterEach(async () => {
  for (const preparos of abertos.splice(0)) await preparos.parar();
  vi.restoreAllMocks();
});

const produto = (assunto = 'Telas') => ({ sobre: 'produto', assunto, texto: 'Ficam em /telas.' }) as Omit<Anotacao, 'n'>;
const comoRodar = (assunto = 'Site em PHP') => (
  { sobre: 'tecnico', tipo: 'como-rodar', assunto, tecnologias: [{ nome: 'PHP' }], funcionou: 'php -S' }) as Omit<Anotacao, 'n'>;

/** O mundo de fora: as VMs, o agente, a prova e as vagas. O banco é de verdade. */
function montar(turnos: Turno[] = [], extras: Partial<DependenciasDosPreparos> = {}, vms = new Map<string, boolean>()) {
  const passos: string[] = []; // na ordem em que aconteceu
  const pedidos: string[] = [];
  const saldos: number[] = [];
  const anotadas = new Map<string, Anotacao[]>();
  const provas: ResultadoDaProva[] = [];
  let ligado: string | undefined;
  let desfecho: Turno['desfecho'] = null;
  let n = 0;
  const estadoAgora = async () => (await banco.consultar<{ estado: string }>('SELECT estado FROM preparos ORDER BY criado_em DESC LIMIT 1'))[0]?.estado;

  const cliente: DependenciasDosPreparos['cliente'] = (id) => {
    let acompanhamento: Acompanhamento | undefined;
    const emitir = (evento: Record<string, unknown>) => acompanhamento?.receber({ n: ++n, quando: '', ...evento } as unknown as Evento);
    return {
      async pedir(texto, saldoUsd): Promise<RespostaDoPedido> {
        pedidos.push(texto);
        saldos.push(saldoUsd);
        const { situacao = 'concluido', custoUsd = 0.5, anotacoes = [], durante, preso, ...turno } = turnos.shift() ?? {};
        desfecho = null;
        void (async () => {
          emitir({ tipo: 'pedido', texto });
          passos.push(`pedido em ${await estadoAgora()}`);
          await durante?.();
          const guardadas = anotadas.get(id) ?? [];
          anotadas.set(id, [...guardadas, ...anotacoes.map((anotacao, i) => ({ ...anotacao, n: guardadas.length + i + 1 }) as Anotacao)]);
          if (preso) return;
          if (await preparos.conta(id)) await preparos.registrarGasto(id, custoUsd);
          desfecho = turno.desfecho ?? null;
          emitir({ tipo: 'fim', situacao, custoUsd: 0, custoDaSalaUsd: 0, duracaoMs: 1 });
        })();
        return 'aceito';
      },
      interromper: async () => void passos.push('interromper'),
      async anotacoes(desde) {
        passos.push('anotacoes');
        return (anotadas.get(id) ?? []).filter((anotacao) => anotacao.n > desde);
      },
      async desfecho() {
        passos.push('desfecho');
        if (desfecho instanceof Error) throw desfecho;
        return desfecho ?? null;
      },
      acompanhar(a) {
        acompanhamento = a;
        a.aoMudarConexao(true);
        return () => (acompanhamento = undefined);
      },
    };
  };

  const chave = (projetoId: string, id: string) => `${projetoId}/${id}`;
  const vm: DependenciasDosPreparos['vm'] = {
    async criar(projeto, id) { passos.push('criar'); vms.set(chave(projeto.id, id), true); return { host: '10.77.0.9', commit: 'c1' }; },
    async criarDaImagem(projeto, id) { passos.push('criarDaImagem'); vms.set(chave(projeto.id, id), true); return { host: '10.77.0.9', commit: 'c2', receita: { ...RECEITA, demonstracao: DEMONSTRACAO } }; },
    async ligar(projetoId, id) {
      if (!vms.has(chave(projetoId, id))) throw new Error('A VM não existe mais.');
      passos.push('ligar');
      vms.set(chave(projetoId, id), true);
      return '10.77.0.10';
    },
    async desligar(projetoId, id) { passos.push('desligar'); vms.set(chave(projetoId, id), false); },
    async remover(projetoId, id) { passos.push('remover'); vms.delete(chave(projetoId, id)); },
    listar: async () => [...vms].map(([nome, ligada]) => ({ projetoId: nome.split('/')[0]!, id: nome.split('/')[1]!, ligada })),
  };
  const preparos = new Preparos({
    banco, projetos, conhecimento: new Conhecimento(banco, projetos), vm, cliente,
    portao: {
      manter: (id, host) => { ligado = `${id}@${host}`; },
      parar: () => { ligado = undefined; },
      fecharConta: (id) => preparos.conta(id),
    },
    trocas: {
      naVez: (_id, acao) => acao(),
      async trocar(projetoId, receita, versao) { passos.push('trocar'); await projetos.guardarReceita(projetoId, receita, versao); },
    },
    provar: vi.fn(async () => { passos.push(`provar com ${[...vms.values()].filter(Boolean).length} ligada`); return provas.shift() ?? PASSOU; }),
    reservarVaga: (_projetoId, gravar) => banco.transacao(gravar),
    limites: { tetoUsd: 10, horas: 2 },
    prazos: { filaMs: 20, ociosoMs: 40, tentativaMs: 5, limpezaMs: 20 },
    ...extras,
  });
  abertos.push(preparos);
  const ate = async (estado: EstadoDoPreparo, projetoId = 'loja') => {
    await vi.waitFor(async () => expect((await preparos.doProjeto(projetoId))?.estado, JSON.stringify([passos, await preparos.doProjeto(projetoId)])).toBe(estado), { timeout: 8000, interval: 10 });
    return (await preparos.doProjeto(projetoId))!;
  };
  const semVms = () => vi.waitFor(() => expect([...vms.keys()]).toEqual([]), { timeout: 5000 });
  return { preparos, passos, pedidos, saldos, provas, vms, ate, semVms, ligado: () => ligado };
}
const comecar = async (m: ReturnType<typeof montar>, tipo: 'completo' | 'estudo' = 'completo') => {
  await m.preparos.iniciar();
  return m.preparos.pedir('loja', tipo);
};
const promessa = () => Promise.withResolvers<void>();

describe('o caminho feliz', () => {
  it('explora, prova com a VM desligada, troca, estuda e fica pronto', async () => {
    const m = montar([{ desfecho: ENTREGOU, anotacoes: [comoRodar()] }, { anotacoes: [produto()] }]);
    const { id } = await comecar(m);
    expect(id).toMatch(/^[0-9a-f]{8}$/);
    const fim = await m.ate('pronto');
    expect(fim).toMatchObject({ id, tipo: 'completo', gastoUsd: 1, tetoUsd: 10, provas: 1 });
    expect(fim.aviso).toBeUndefined();
    expect(m.passos.filter((passo) => !['anotacoes', 'desfecho', 'interromper'].includes(passo)).slice(0, 7)).toEqual([
      'criar', 'pedido em explorando', 'desligar', 'provar com 0 ligada', 'trocar', 'ligar', 'pedido em estudando',
    ]);
    expect(m.pedidos).toEqual([PEDIDO_DE_PREPARO, PEDIDO_DE_ESTUDO]);
    expect(m.saldos).toEqual([10, 9.5]);
    await m.semVms();
    expect(m.passos.lastIndexOf('anotacoes')).toBeLessThan(m.passos.indexOf('remover'));
    expect(m.ligado()).toBeUndefined();
    expect(await projetos.tecnologias('loja')).toEqual(RECEITA.tecnologias);
    expect(await banco.consultar('SELECT assunto, preparo_id FROM conhecimento_do_produto')).toEqual([{ assunto: 'Telas', preparo_id: id }]);
  });

  it('o projeto já tem a receita e a imagem novas antes do estudo, e a falha do estudo não tira o pronto', async () => {
    let imagem: unknown;
    const m = montar([{ desfecho: ENTREGOU }, { situacao: 'falhou', durante: async () => { imagem = await projetos.imagemEmUso('loja'); } }]);
    await comecar(m);
    const fim = await m.ate('pronto');
    expect(imagem).toBe('v1');
    expect(fim.aviso).toMatch(/estudo/i);
    expect(fim.motivo).toBeUndefined();
  });

  it('quem já tem o que foi pedido recebe o mesmo; um pedido de outro tipo é recusado', async () => {
    const m = montar([{ preso: true }]);
    const { id } = await comecar(m);
    expect(await m.preparos.pedir('loja', 'completo')).toEqual({ id });
    await expect(m.preparos.pedir('loja', 'estudo')).rejects.toMatchObject({ status: 409 });
    expect(await banco.consultar('SELECT id FROM preparos')).toHaveLength(1);
    const juntos = await Promise.all([1, 2, 3].map(() => m.preparos.pedir('horta', 'completo')));
    expect(new Set(juntos.map((pedido) => pedido.id)).size).toBe(1);
  });

  it('roda um por vez, na ordem, e diz a posição na fila', async () => {
    const m = montar([{ desfecho: { tipo: 'desistencia', motivo: 'Não é um site.', tentativas: [] }, durante: () => meio.promise }, { preso: true }]);
    const meio = promessa();
    await comecar(m);
    await m.preparos.pedir('horta', 'completo');
    await m.ate('explorando');
    expect(await m.preparos.doProjeto('horta')).toMatchObject({ estado: 'na-fila', posicaoNaFila: 1 });
    meio.resolve();
    await m.ate('explorando', 'horta');
  });

  it('recusa o projeto que não existe, o inativo e o sem chaves', async () => {
    const m = montar();
    await expect(m.preparos.pedir('nada', 'completo')).rejects.toMatchObject({ status: 404 });
    await projetos.alterar('loja', { ativo: false });
    await expect(m.preparos.pedir('loja', 'completo')).rejects.toMatchObject({ status: 409 });
    await banco.consultar(`UPDATE projetos SET chave_da_anthropic = NULL WHERE id = 'horta'`);
    await expect(m.preparos.pedir('horta', 'completo')).rejects.toMatchObject({ status: 409, message: expect.stringContaining('Anthropic') });
    expect(await banco.consultar('SELECT id FROM preparos')).toEqual([]);
  });
});

describe('os desvios', () => {
  it('a prova reprovada devolve o motivo ao agente, e a terceira termina', async () => {
    const m = montar([{ desfecho: ENTREGOU }, { desfecho: ENTREGOU }, { desfecho: ENTREGOU }]);
    m.provas.push(REPROVOU, REPROVOU, REPROVOU);
    await comecar(m);
    const fim = await m.ate('nao-conseguiu');
    expect(m.pedidos).toHaveLength(3);
    expect(m.pedidos[1]).toContain('respondeu 500');
    expect(fim.provas).toBe(3);
    expect(fim.tentativas.filter((tentativa) => tentativa.includes('respondeu 500'))).toHaveLength(3);
    expect(fim.motivo).toMatch(/3 provas/);
    await m.semVms();
    expect(await projetos.imagemEmUso('loja')).toBeNull();
  });

  it('a falta de espaço é da máquina: não volta ao agente nem conta como prova', async () => {
    const m = montar([{ desfecho: ENTREGOU }]);
    m.provas.push({ passou: false, etapa: 'espaco', motivo: 'Falta espaço em disco.' });
    await comecar(m);
    expect(await m.ate('nao-conseguiu')).toMatchObject({ motivo: expect.stringContaining('Falta espaço') });
    expect(m.pedidos).toHaveLength(1);
  });

  it('no teto, encerra com o que foi tentado, e não pede mais nada', async () => {
    const m = montar([{ desfecho: ENTREGOU, custoUsd: 10, anotacoes: [comoRodar()] }]);
    m.provas.push(REPROVOU);
    await comecar(m);
    const fim = await m.ate('nao-conseguiu');
    expect(fim.motivo).toMatch(/limite de gasto.*US\$ 10,00/);
    expect(fim.tentativas.join('\n')).toMatch(/respondeu 500[^]*Site em PHP/);
    expect(m.pedidos).toHaveLength(1);
  });

  it('o teto do projeto vale no lugar do padrão, e um novo preparo começa do zero', async () => {
    await projetos.alterar('loja', { tetoDoPreparoUsd: 3 });
    const m = montar([{ custoUsd: 3 }, { preso: true }]);
    await comecar(m);
    expect(await m.ate('nao-conseguiu')).toMatchObject({ tetoUsd: 3, gastoUsd: 3 });
    await projetos.alterar('loja', { tetoDoPreparoUsd: null });
    await m.preparos.pedir('loja', 'completo');
    expect(await m.ate('explorando')).toMatchObject({ tetoUsd: 10, gastoUsd: 0 });
    expect(await m.preparos.gastoPorProjeto()).toEqual(new Map([['loja', 3]]));
  });

  it('o tempo encerra, e a prova conta nele', async () => {
    const m = montar([{ desfecho: ENTREGOU }], {
      limites: { tetoUsd: 10, horas: 0.3 / 3600 },
      provar: (_p, _e, desistir) => new Promise((resolver) => desistir.addEventListener('abort', () => resolver({ passou: false, etapa: 'sala', motivo: 'A prova foi interrompida.' }))),
    });
    await comecar(m);
    const fim = await m.ate('nao-conseguiu');
    expect(fim.motivo).toMatch(/tempo/);
    await m.semVms();
  });

  it('o turno sem desfecho recebe um lembrete, uma vez', async () => {
    const m = montar([{}, {}]);
    await comecar(m);
    expect((await m.ate('nao-conseguiu')).motivo).toMatch(/duas vezes/);
    expect(m.pedidos).toHaveLength(2);
    expect(m.pedidos[1]).toMatch(/entregar_receita/);
  });

  it('o desfecho que não serve volta ao agente com o motivo', async () => {
    const m = montar([{ desfecho: new RespostaInvalida('"porta" é inválida.') }, { preso: true }]);
    await comecar(m);
    await vi.waitFor(() => expect(m.pedidos).toHaveLength(2));
    expect(m.pedidos[1]).toContain('"porta" é inválida.');
  });

  it('a falha que não custou nada não é lida: o mesmo pedido é feito de novo, uma vez', async () => {
    const m = montar([{ situacao: 'falhou', custoUsd: 0, desfecho: ENTREGOU }, { situacao: 'falhou', custoUsd: 0, desfecho: ENTREGOU }]);
    await comecar(m);
    await m.ate('nao-conseguiu');
    expect(m.pedidos).toEqual([PEDIDO_DE_PREPARO, PEDIDO_DE_PREPARO]);
    expect(m.passos).not.toContain('desfecho');
    expect(m.passos.some((passo) => passo.startsWith('provar'))).toBe(false);
  });

  it('a desistência traz o motivo e as tentativas, sem segredos, e o que foi anotado fica', async () => {
    const m = montar([{ desfecho: { tipo: 'desistencia', motivo: `Falhou com ${SEGREDO}.`, tentativas: [`usei ${SEGREDO}`, 'chave sk-ant-abc123'] }, anotacoes: [produto()] }]);
    await comecar(m);
    const fim = await m.ate('nao-conseguiu');
    expect(fim.motivo).toBe('Falhou com ***.');
    expect(fim.tentativas).toEqual(['usei ***', 'chave ***']);
    expect(JSON.stringify(await banco.consultar('SELECT * FROM preparos'))).not.toContain(SEGREDO);
    expect(await banco.consultar('SELECT 1 FROM conhecimento_do_produto')).toHaveLength(1);
  });

  it('cancelar corta o gasto na hora, busca as anotações e apaga a VM', async () => {
    const m = montar([{ preso: true, anotacoes: [produto()] }]);
    const { id } = await comecar(m);
    await vi.waitFor(() => expect(m.passos).toContain('pedido em explorando'));
    await m.preparos.cancelar('loja');
    expect(await m.preparos.conta(id)).toBeUndefined();
    expect(m.ligado()).toBeUndefined();
    expect((await m.ate('interrompido')).motivo).toMatch(/cancelado/i);
    await m.semVms();
    expect(await banco.consultar('SELECT 1 FROM conhecimento_do_produto')).toHaveLength(1);
    await expect(m.preparos.cancelar('loja')).rejects.toMatchObject({ status: 409 });
  });

  it('cancelar na fila não cria nada', async () => {
    const m = montar([], { reservarVaga: async () => false });
    await comecar(m);
    await m.preparos.cancelar('loja');
    expect((await m.ate('interrompido')).motivo).toMatch(/cancelado/i);
    expect(m.passos).not.toContain('criar');
  });

  it('cancelar no estudo, com a troca já feita, deixa pronto', async () => {
    const m = montar([{ desfecho: ENTREGOU }, { preso: true }]);
    await comecar(m);
    await vi.waitFor(() => expect(m.passos).toContain('pedido em estudando'));
    await m.preparos.cancelar('loja');
    expect((await m.ate('pronto')).aviso).toMatch(/cancelado/i);
  });

  it('a `como-rodar` recusada por citar o projeto é avisada uma vez, e não derruba o preparo', async () => {
    const m = montar([{ desfecho: ENTREGOU, anotacoes: [comoRodar('Loja Azul em PHP')] }, { anotacoes: [comoRodar('Loja Azul de novo')] }]);
    await comecar(m);
    await m.ate('pronto');
    expect(m.pedidos).toHaveLength(2);
    expect(m.pedidos[1]).toMatch(/como-rodar[^]*nome do projeto/);
  });
});

describe('a espera por resposta', () => {
  async function ateAPergunta(turnos: Turno[] = [{ desfecho: PERGUNTOU, custoUsd: 2 }]) {
    const m = montar(turnos);
    await comecar(m);
    await m.ate('aguardando');
    return m;
  }

  it('desliga a VM, solta a fila e fica sem conta; a resposta continua a mesma conversa', async () => {
    const m = await ateAPergunta([{ desfecho: PERGUNTOU, custoUsd: 2 }, { preso: true }, { desfecho: ENTREGOU }, {}]);
    const { id, pergunta } = (await m.preparos.doProjeto('loja'))!;
    expect(pergunta).toBe('Qual das duas aplicações?');
    expect([...m.vms.values()]).toEqual([false]);
    expect(await m.preparos.conta(id)).toBeUndefined();
    await m.preparos.pedir('horta', 'completo');
    await m.ate('explorando', 'horta');
    await m.preparos.responder('loja', 'A de vendas.');
    expect(await m.preparos.doProjeto('loja')).toMatchObject({ estado: 'na-fila', posicaoNaFila: 1 });
    await m.preparos.cancelar('horta');
    expect(await m.ate('pronto')).toMatchObject({ id, gastoUsd: 3 });
    expect(m.pedidos[2]).toMatch(/Qual das duas aplicações\?[^]*A de vendas\./);
    expect(m.saldos[2]).toBe(8);
    expect(m.passos.filter((passo) => passo === 'criar')).toHaveLength(2);
  });

  it('continua também depois de a plataforma reiniciar, com o gasto de antes', async () => {
    const m = await ateAPergunta();
    await m.preparos.parar();
    const outra = montar([{ desfecho: ENTREGOU }, {}], {}, m.vms);
    await outra.preparos.iniciar();
    await outra.ate('aguardando');
    expect(outra.vms.size).toBe(1);
    await outra.preparos.responder('loja', 'A de vendas.');
    expect((await outra.ate('pronto')).gastoUsd).toBe(3);
    expect(outra.passos).not.toContain('criar');
    expect(outra.saldos[0]).toBe(8);
  });

  it('a resposta que ainda estava na fila quando a plataforma parou é pedida de novo: nada gasta sozinho', async () => {
    const m = await ateAPergunta();
    await m.preparos.parar();
    await m.preparos.responder('loja', 'A de vendas.');
    const outra = montar([], {}, m.vms);
    await outra.preparos.iniciar();
    expect(await outra.ate('aguardando')).toMatchObject({ pergunta: 'Qual das duas aplicações?' });
    expect(outra.pedidos).toEqual([]);
  });

  it('em 7 dias sem resposta, apaga a VM e termina', async () => {
    const m = await ateAPergunta();
    await banco.consultar(`UPDATE preparos SET perguntado_em = now() - interval '7 days 1 minute'`);
    expect((await m.ate('nao-conseguiu')).motivo).toMatch(/7 dias/);
    await m.semVms();
  });

  it.each([
    'sk-ant-api03-abcdef', 'use ghp_abcdefghijklmnop', 'senha: abc12345', 'postgres://ana:segredo1@banco/x', SEGREDO, CHAVES.anthropic,
    '-----BEGIN RSA PRIVATE KEY-----', 'AKIAABCDEFGHIJKLMNOP', 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.abcdef',
  ])('recusa a resposta com formato de chave, sem guardá-la nem registrá-la: %s', async (texto) => {
    const m = await ateAPergunta();
    const erro = await m.preparos.responder('loja', texto).catch((e: unknown) => e) as Error;
    expect(erro).toMatchObject({ status: 400, campo: 'texto', message: expect.stringMatching(/segredos de teste/i) });
    expect(erro.message).not.toContain(texto);
    expect(JSON.stringify(await banco.consultar('SELECT * FROM preparos'))).not.toContain(texto);
    expect(JSON.stringify(vi.mocked(console.error).mock.calls)).not.toContain(texto);
    expect((await m.preparos.doProjeto('loja'))?.estado).toBe('aguardando');
  });

  it('recusa a vazia, a longa demais e a de quem não perguntou nada', async () => {
    const m = await ateAPergunta();
    for (const texto of ['', '  ', 'a'.repeat(4001), 'a\0b', 4 as never]) {
      await expect(m.preparos.responder('loja', texto)).rejects.toMatchObject({ status: 400 });
    }
    await expect(m.preparos.responder('horta', 'oi')).rejects.toMatchObject({ status: 409 });
  });

  it('cancelar na espera apaga a VM', async () => {
    const m = await ateAPergunta();
    await m.preparos.cancelar('loja');
    await m.ate('interrompido');
    await m.semVms();
  });

  it('a pergunta é guardada sem segredos', async () => {
    const m = await ateAPergunta([{ desfecho: { tipo: 'pergunta', pergunta: `Uso ${SEGREDO}?` } }]);
    expect((await m.preparos.doProjeto('loja'))?.pergunta).toBe('Uso ***?');
  });
});

describe('queda e vagas', () => {
  it.each<[EstadoDoPreparo, EstadoDoPreparo]>([['na-fila', 'interrompido'], ['explorando', 'interrompido'], ['provando', 'interrompido'], ['estudando', 'pronto']])(
    'na subida, o que estava %s vira %s, a VM sai, e nada recomeça sozinho', async (estado, depois) => {
      await banco.consultar(
        `INSERT INTO preparos (id, projeto_id, tipo, estado, repositorio, branch, modelo, teto_usd) VALUES ('0000000a', 'loja', 'completo', $1, 'r', 'main', 'm', 10)`, [estado]);
      const m = montar([], {}, new Map([['loja/0000000a', true], ['loja/0000000b', false]]));
      await m.preparos.iniciar();
      const { motivo, aviso } = await m.ate(depois);
      expect(motivo ?? aviso).toMatch(/plataforma parou/);
      await m.semVms();
      expect(m.pedidos).toEqual([]);
      expect(m.passos).not.toContain('criar');
    });

  it('o estudo avulso que estava em andamento fica interrompido', async () => {
    await banco.consultar(
      `INSERT INTO preparos (id, projeto_id, tipo, estado, repositorio, branch, modelo, teto_usd) VALUES ('0000000a', 'loja', 'estudo', 'estudando', 'r', 'main', 'm', 10)`);
    const m = montar();
    await m.preparos.iniciar();
    await m.ate('interrompido');
  });

  it('a VM que não pôde ser apagada é tentada de novo, e a que o Incus ainda cria, esperada', async () => {
    let falhas = 2;
    const vms = new Map([['loja/0000000b', true]]);
    const m = montar([], {}, vms);
    const { vm } = (m.preparos as unknown as { d: DependenciasDosPreparos }).d;
    const { remover } = vm;
    vm.remover = async (...a) => { if (falhas-- > 0) throw new Error('Incus fora'); return remover(...a); };
    await m.preparos.iniciar();
    await m.semVms();
  });

  it('parar corta o trabalho, e a próxima subida limpa', async () => {
    const m = montar([{ preso: true }]);
    await comecar(m);
    await vi.waitFor(() => expect(m.passos).toContain('pedido em explorando'));
    const inicio = performance.now();
    await m.preparos.parar();
    expect(performance.now() - inicio).toBeLessThan(3000);
    expect((await m.preparos.doProjeto('loja'))?.estado).toBe('interrompido');
    expect(m.ligado()).toBeUndefined();
  });

  it('sem vaga, espera e diz por quê; com ela, começa', async () => {
    let livre = false;
    const m = montar([{ preso: true }], { reservarVaga: async (_id, gravar) => livre && banco.transacao(gravar) });
    await comecar(m);
    await vi.waitFor(async () => expect((await m.preparos.doProjeto('loja'))?.andamento).toMatch(/vaga/));
    livre = true;
    await m.ate('explorando');
  });

  it('o projeto com receita anterior continua com ela se o preparo falhar', async () => {
    await projetos.guardarReceita('loja', RECEITA, 'v0');
    const m = montar([{ desfecho: { tipo: 'desistencia', motivo: 'Não deu.', tentativas: [] } }]);
    await comecar(m);
    await m.ate('nao-conseguiu');
    expect(await projetos.imagemEmUso('loja')).toBe('v0');
    expect(await projetos.receita('loja')).toEqual(RECEITA);
  });
});

describe('o estudo avulso', () => {
  it('parte da imagem do projeto, sem explorar nem provar, e grava o produto e o como-rodar', async () => {
    const m = montar([{ anotacoes: [produto(), comoRodar()] }]);
    await comecar(m, 'estudo');
    expect(await m.ate('pronto')).toMatchObject({ tipo: 'estudo', provas: 0 });
    expect(m.passos.filter((passo) => /criar|provar|trocar|pedido/.test(passo))).toEqual(['criarDaImagem', 'pedido em estudando']);
    expect(m.pedidos[0]).toMatch(/como-rodar/);
    expect(m.pedidos[0]).not.toContain('senha-de-mentira-1');
    for (const tabela of ['conhecimento_do_produto', 'conhecimento_tecnico']) expect(await banco.consultar(`SELECT 1 FROM ${tabela}`)).toHaveLength(1);
    await m.semVms();
  });

  it('a falha é do estudo: não consegue, e diz por quê', async () => {
    const m = montar([{ situacao: 'falhou' }]);
    await comecar(m, 'estudo');
    expect((await m.ate('nao-conseguiu')).motivo).toMatch(/estudo/i);
  });
});
