import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Executor, Resultado } from '../../src/comando.js';
import { executarProcesso } from '../../src/comando.js';
import { ClienteIncus, ErroDoIncus } from '../../src/salas/incus.js';
import { CONSULTA, executorFalso, listagem, sucesso } from '../apoio/executor-falso.js';

const falha: Resultado = { codigo: 1, saida: '', erro: 'Error: Instance not found' };

function interfaceDeRede(endereco: string, escopo = 'global') {
  return {
    addresses: [
      { family: 'inet6', address: 'fe80::1', netmask: '64', scope: 'link' },
      { family: 'inet', address: endereco, netmask: '24', scope: escopo },
    ],
  };
}

const PLACA = [
  '--device', 'eth0,type=nic', '--device', 'eth0,network=apibr0', '--device', 'eth0,name=eth0', '--device', 'eth0,security.port_isolation=true',
  '--device', 'eth0,security.mac_filtering=true', '--device', 'eth0,security.ipv4_filtering=true',
];

const operacoes: [string, (c: ClienteIncus) => Promise<unknown>, string[]][] = [
  [
    'lancarVm',
    (c) => c.lancarVm('images:ubuntu/24.04', 'api-base-x'),
    ['launch', 'images:ubuntu/24.04', 'api-base-x', '--vm', '--profile', 'api-sala'],
  ],
  [
    'lancarVm com configuração',
    (c) => c.lancarVm('images:ubuntu/24.04', 'api-nova-x', { 'user.api.imagem': 'a1' }),
    ['launch', 'images:ubuntu/24.04', 'api-nova-x', '--vm', '--profile', 'api-sala', '--config', 'user.api.imagem=a1'],
  ],
  [
    'copiar com configuração',
    (c) => c.copiar('api-nova-x/pronta', 'prova-x-1a2b3c4d', { 'user.api.prova': '1' }),
    ['copy', 'api-nova-x/pronta', 'prova-x-1a2b3c4d', '--config', 'user.api.prova=1'],
  ],
  [
    'lancarVm sem poder se passar por outra',
    (c) => c.lancarVm('images:ubuntu/24.04', 'api-nova-x', { 'user.api.imagem': 'a1' }, { semSePassarPorOutra: true }),
    ['launch', 'images:ubuntu/24.04', 'api-nova-x', '--vm', '--profile', 'api-sala', '--config', 'user.api.imagem=a1', ...PLACA],
  ],
  [
    'copiar sem poder se passar por outra',
    (c) => c.copiar('api-nova-x/pronta', 'prova-x-1a2b3c4d', {}, { semSePassarPorOutra: true }),
    ['copy', 'api-nova-x/pronta', 'prova-x-1a2b3c4d', ...PLACA],
  ],
  ['voltarAPlacaDoPerfil', (c) => c.voltarAPlacaDoPerfil('api-nova-x'), ['config', 'device', 'remove', 'api-nova-x', 'eth0']],
  ['desligarNoPrazo', (c) => c.desligarNoPrazo('preparo-x', 60_000), ['stop', 'preparo-x', '--timeout', '60']],
  ['desligarAForca', (c) => c.desligarAForca('preparo-x', 60_000), ['stop', 'preparo-x', '--force']],
  ['renomear', (c) => c.renomear('api-nova-x', 'api-base-x'), ['rename', 'api-nova-x', 'api-base-x']],
  [
    'copiar',
    (c) => c.copiar('api-base-x/pronta', 'sala-x-1a2b3c4d'),
    ['copy', 'api-base-x/pronta', 'sala-x-1a2b3c4d'],
  ],
  [
    'criarSnapshot',
    (c) => c.criarSnapshot('api-base-x', 'pronta'),
    ['snapshot', 'create', 'api-base-x', 'pronta'],
  ],
  ['parar', (c) => c.parar('n'), ['stop', 'n']],
  ['iniciar', (c) => c.iniciar('n'), ['start', 'n']],
  ['pausar', (c) => c.pausar('n'), ['pause', 'n']],
  ['retomar', (c) => c.retomar('n'), ['resume', 'n']],
  ['remover', (c) => c.remover('n'), ['delete', 'n', '--force']],
  [
    'definirConfig',
    (c) => c.definirConfig('n', 'user.api.estado', 'pronta'),
    ['config', 'set', 'n', 'user.api.estado=pronta'],
  ],
  [
    'enviarArquivo',
    (c) => c.enviarArquivo('n', '/tmp/a.tar.gz', '/tmp/projeto.tar.gz'),
    ['file', 'push', '/tmp/a.tar.gz', 'n/tmp/projeto.tar.gz'],
  ],
];

afterEach(() => {
  vi.useRealTimers();
});

describe('ClienteIncus', () => {
  it.each(operacoes)('%s', async (_nome, operar, argumentos) => {
    const { cliente, chamadas } = executorFalso();
    await operar(cliente);
    expect(chamadas).toEqual([{ programa: 'incus', argumentos }]);
  });

  it('executar como root', async () => {
    const { cliente, chamadas } = executorFalso();
    await cliente.executar('n', 'apt-get update');
    expect(chamadas).toEqual([
      { programa: 'incus', argumentos: ['exec', 'n', '--', 'bash', '-lc', 'apt-get update'] },
    ]);
  });

  it('executar como sala, com pasta e ambiente', async () => {
    const { cliente, chamadas } = executorFalso();
    await cliente.executar('n', 'docker compose up -d', {
      comoSala: true,
      pasta: '/srv/projeto',
      ambiente: { A: '1' },
    });
    expect(chamadas[0]?.argumentos).toEqual([
      'exec', 'n', '--cwd', '/srv/projeto', '--env', 'HOME=/home/sala', '--env', 'A=1', '--',
      'setpriv', '--reuid', '1500', '--regid', '1500', '--init-groups',
      'bash', '-lc', 'docker compose up -d',
    ]);
  });

  it('executar devolve o código de saída sem lançar', async () => {
    const { cliente } = executorFalso({ codigo: 7, saida: 'parcial', erro: 'ruim' });
    await expect(cliente.executar('n', 'false')).resolves.toEqual({
      codigo: 7,
      saida: 'parcial',
      erro: 'ruim',
    });
  });

  it('executarComSucesso repassa as opções e não lança com código 0', async () => {
    const { cliente, chamadas } = executorFalso();
    await cliente.executarComSucesso('n', 'pwd', { pasta: '/srv' });
    expect(chamadas[0]?.argumentos).toEqual(['exec', 'n', '--cwd', '/srv', '--', 'bash', '-lc', 'pwd']);
  });

  it('executarComSucesso lança ErroDoIncus com o comando e a saída de erro', async () => {
    const { cliente } = executorFalso({ codigo: 7, saida: 'parcial', erro: 'ruim\n' });
    await expect(cliente.executarComSucesso('n', 'subir')).rejects.toThrow(
      new ErroDoIncus('Falha no comando "subir" na VM n: ruim', { codigo: 7, saida: 'parcial', erro: 'ruim\n' }),
    );
  });

  it('executar com limite usa o `timeout` dentro da VM e um limite maior no processo local', async () => {
    const { cliente, chamadas, limites } = executorFalso();
    await cliente.executar('n', 'esperar', { comoSala: true, limiteMs: 300_000 });
    expect(chamadas[0]?.argumentos).toEqual([
      'exec', 'n', '--env', 'HOME=/home/sala', '--',
      'timeout', '--kill-after=10', '300', 'setpriv', '--reuid', '1500', '--regid', '1500', '--init-groups',
      'bash', '-lc', 'esperar',
    ]);
    expect(limites).toEqual([330_000]);
  });

  // Executa de verdade, nesta máquina, o que iria para a VM.
  const executorLocal: Executor = (_programa, argumentos, _ambiente, limiteMs) => {
    const [programa, ...resto] = argumentos.slice(argumentos.indexOf('--') + 1);
    return executarProcesso(programa!, resto, { HOME: '/nonexistent' }, limiteMs);
  };

  it('comando que passa do limite é encerrado com os filhos, e o erro traz o comando e o fim da saída', async () => {
    const cliente = new ClienteIncus(executorLocal);
    const comando = 'sleep 60 & echo "filho $!"; echo aviso >&2; until false; do sleep 0.05; done';
    let message = '';
    let filho: string | undefined;
    // Com a máquina carregada, o limite pode vencer antes de o comando escrever: tenta com um maior.
    for (const limiteMs of [500, 5000, 20_000]) {
      const erro = await cliente.executarComSucesso('n', comando, { limiteMs }).catch((motivo: unknown) => motivo);
      expect(erro).toBeInstanceOf(ErroDoIncus);
      ({ message } = erro as ErroDoIncus);
      expect(message).toContain(`O comando "${comando}" não terminou em ${limiteMs / 1000} s na VM n`);
      [, filho] = /filho (\d+)/.exec(message) ?? [];
      if (filho && message.includes('\naviso')) break;
    }
    expect(message).toContain('\naviso');
    await vi.waitFor(() => expect(() => process.kill(Number(filho), 0)).toThrow('ESRCH'), 10_000);
  }, 60_000);

  it('comando que falha antes do limite mantém a mensagem de falha', async () => {
    const cliente = new ClienteIncus(executorLocal);
    await expect(cliente.executarComSucesso('n', 'echo ruim >&2; exit 124', { limiteMs: 60_000 }))
      .rejects.toThrow('Falha no comando "echo ruim >&2; exit 124" na VM n: ruim');
  });

  it.each([...operacoes, ['listar', (c: ClienteIncus) => c.listar(), CONSULTA] as const])(
    '%s lança ErroDoIncus com a saída de erro quando o código não é 0',
    async (_nome, operar, argumentos) => {
      const { cliente } = executorFalso(falha);
      const erro = await operar(cliente).then(
        () => undefined,
        (motivo: unknown) => motivo,
      );
      expect(erro).toBeInstanceOf(ErroDoIncus);
      expect((erro as ErroDoIncus).resultado).toBe(falha);
      expect((erro as ErroDoIncus).message).toContain(`incus ${argumentos.join(' ')}`);
      expect((erro as ErroDoIncus).message).toContain('Error: Instance not found');
    },
  );

  it('listar lê o JSON da consulta de todas as instâncias', async () => {
    const { cliente, chamadas } = executorFalso(
      listagem([
        { name: 'sala-x-1', status: 'Running', config: { 'user.api.estado': 'pronta' }, state: null },
        { name: 'api-base-x', status: 'Stopped', config: {}, state: null },
      ]),
    );
    await expect(cliente.listar()).resolves.toEqual([
      { nome: 'sala-x-1', status: 'Running', config: { 'user.api.estado': 'pronta' } },
      { nome: 'api-base-x', status: 'Stopped', config: {} },
    ]);
    expect(chamadas[0]?.argumentos).toEqual(CONSULTA);
  });

  // Com `incus list`, cada VM congelada atrasa a listagem em mais de 4 s: o Incus espera o agente dela responder.
  it('só pede o estado das que estão ligadas; a removida no meio fica sem endereço, e outra falha é da listagem', async () => {
    const rede = { network: { enp5s0: interfaceDeRede('10.77.0.23') } };
    const { cliente, estados } = executorFalso(listagem([
      { name: 'a', status: 'Running', config: {}, state: rede }, { name: 'b', status: 'Frozen', config: {}, state: rede },
      { name: 'c', status: 'Stopped', config: {}, state: rede },
    ]));
    expect((await cliente.listar()).map(({ nome, ipv4 }) => [nome, ipv4])).toEqual([['a', '10.77.0.23'], ['b', undefined], ['c', undefined]]);
    expect(estados).toEqual(['a']);

    let doEstado = falha;
    const outro = new ClienteIncus(async (_programa, argumentos) => (
      argumentos[1]!.endsWith('/state') ? doEstado : listagem([{ name: 'a', status: 'Running', config: {} }])
    ));
    await expect(outro.listar()).resolves.toEqual([{ nome: 'a', status: 'Running', config: {} }]);
    doEstado = { ...falha, erro: 'Error: disco ocupado' };
    await expect(outro.listar()).rejects.toThrow('disco ocupado');
  });

  it('listagens simultâneas usam um processo só; a seguinte, outro', async () => {
    const { cliente, chamadas } = executorFalso(listagem([{ name: 'n', state: null }]));
    const [primeira, segunda] = await Promise.all([cliente.listar(), cliente.listar(), cliente.ipv4('n')]);
    expect(segunda).toEqual(primeira);
    expect(chamadas).toHaveLength(1);
    await cliente.listar();
    expect(chamadas).toHaveLength(2);
  });

  it('listagem que falha não fica compartilhada', async () => {
    const { cliente } = executorFalso(falha, listagem([]));
    const simultaneas = await Promise.allSettled([cliente.listar(), cliente.listar()]);
    expect(simultaneas.map(({ status }) => status)).toEqual(['rejected', 'rejected']);
    await expect(cliente.listar()).resolves.toEqual([]);
  });

  it('depois de uma mudança, não reaproveita a listagem iniciada antes dela', async () => {
    const antiga = Promise.withResolvers<Resultado>();
    let listagens = 0;
    const executor: Executor = async (_programa, [operacao]) => {
      if (operacao !== 'query') return sucesso;
      return ++listagens === 1 ? antiga.promise : listagem([]);
    };
    const cliente = new ClienteIncus(executor);
    const anterior = cliente.listar();
    await cliente.remover('n', 5000);
    await expect(cliente.listar()).resolves.toEqual([]);
    antiga.resolve(listagem([{ name: 'n', status: 'Stopped', config: {}, state: null }]));
    await expect(anterior).resolves.toHaveLength(1);
    await cliente.listar();
    expect(listagens).toBe(3);
  });

  it('das mudanças, as rápidas têm limite de tempo: uma presa seguraria a sala e os prazos', async () => {
    const leitura = executorFalso(listagem([]));
    await leitura.cliente.listar();
    expect(leitura.limites).toEqual([60_000]);
    const mudancas = executorFalso();
    for (const [, operar] of operacoes) await operar(mudancas.cliente);
    await mudancas.cliente.executar('n', 'true');
    const comLimite = mudancas.chamadas.flatMap(({ argumentos: [operacao] }, i) => (mudancas.limites[i] === undefined ? [] : [operacao]));
    expect(comLimite.sort()).toEqual(['config', 'config', 'pause', 'rename', 'resume', 'stop', 'stop']);
  });

  it('listar traz o endereço da rede das salas', async () => {
    const { cliente } = executorFalso(
      listagem([{ name: 'n', status: 'Running', config: {}, state: { network: { enp5s0: interfaceDeRede('10.77.0.23') } } }]),
    );
    await expect(cliente.listar()).resolves.toEqual([{ nome: 'n', status: 'Running', config: {}, ipv4: '10.77.0.23' }]);
  });

  it('ipv4 escolhe o endereço da rede das salas', async () => {
    const { cliente } = executorFalso(
      listagem([
        { name: 'n-outra', state: { network: { enp5s0: interfaceDeRede('10.77.0.99') } } },
        {
          name: 'n',
          status: 'Running',
          state: {
            network: {
              lo: interfaceDeRede('127.0.0.1', 'local'),
              docker0: interfaceDeRede('172.17.0.1'),
              enp5s0: interfaceDeRede('10.77.0.23'),
            },
          },
        },
      ]),
    );
    await expect(cliente.ipv4('n')).resolves.toBe('10.77.0.23');
  });

  it.each([
    ['a VM ainda não tem endereço', [{ name: 'n', state: { network: { lo: interfaceDeRede('127.0.0.1') } } }]],
    ['a instância está parada', [{ name: 'n', state: null }]],
    ['o estado não traz a rede', [{ name: 'n', state: { network: null } }]],
    ['a instância não existe', []],
  ])('ipv4 devolve undefined quando %s', async (_caso, instancias) => {
    const { cliente } = executorFalso(listagem(instancias));
    await expect(cliente.ipv4('n')).resolves.toBeUndefined();
  });

  it('aguardarAgente repete `exec n -- true` a cada segundo até dar 0', async () => {
    vi.useFakeTimers();
    const { cliente, chamadas } = executorFalso(falha, falha, sucesso);
    const espera = cliente.aguardarAgente('n', 10_000);
    await vi.advanceTimersByTimeAsync(999);
    expect(chamadas).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1001);
    await espera;
    expect(chamadas).toHaveLength(3);
    expect(chamadas[0]).toEqual({ programa: 'incus', argumentos: ['exec', 'n', '--', 'true'] });
  });

  it('aguardarAgente lança ao passar do limite', async () => {
    vi.useFakeTimers();
    const { cliente, chamadas } = executorFalso(falha);
    const rejeicao = expect(cliente.aguardarAgente('n', 3000)).rejects.toSatisfy(
      (erro: unknown) =>
        erro instanceof ErroDoIncus &&
        erro.message.includes('incus exec n -- true') &&
        erro.message.includes('Error: Instance not found'),
    );
    await vi.advanceTimersByTimeAsync(3000);
    await rejeicao;
    expect(chamadas).toHaveLength(4);
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe('consultas de uma imagem e do disco', () => {
  const com = (respostas: Record<string, unknown>) => new ClienteIncus(async (_programa, [, caminho]) => {
    const dados = respostas[caminho!];
    return dados === undefined ? { codigo: 1, saida: '', erro: `Error: ${caminho} not found` } : { codigo: 0, saida: JSON.stringify(dados), erro: '' };
  });

  it('diz se a VM tem o que as da plataforma têm', async () => {
    const respostas = {
      '/1.0/instances/a': { type: 'virtual-machine', profiles: ['default', 'api-sala'] },
      '/1.0/instances/a/snapshots': ['/1.0/instances/a/snapshots/pronta?project=default', '/1.0/instances/a/snapshots/outro'],
      '/1.0/instances/b': { type: 'container', profiles: ['api-sala'] }, '/1.0/instances/b/snapshots': [],
    };
    expect(await com(respostas).tracos('a')).toEqual({ daSala: true, snapshots: ['pronta', 'outro'] });
    expect(await com(respostas).tracos('b')).toEqual({ daSala: false, snapshots: [] });
    await expect(com(respostas).tracos('c')).rejects.toThrow('not found');
  });

  it('diz o espaço livre no armazenamento do perfil das salas', async () => {
    const respostas = {
      '/1.0/profiles/api-sala': { devices: { rede: { type: 'nic' }, root: { type: 'disk', path: '/', pool: 'p' } } },
      '/1.0/storage-pools/p': { driver: 'dir' }, '/1.0/storage-pools/p/resources': { space: { used: 30, total: 100 } },
    };
    expect(await com(respostas).espaco()).toEqual({ livreEmBytes: 70, copiaInteira: true });
    expect(await com({ ...respostas, '/1.0/storage-pools/p': { driver: 'zfs' } }).espaco()).toMatchObject({ copiaInteira: false });
    expect(await com({ '/1.0/profiles/api-sala': { devices: {} } }).espaco()).toBeUndefined();
    expect(await com({ ...respostas, '/1.0/storage-pools/p/resources': {} }).espaco()).toBeUndefined();
  });
});

describe('ateDesistir', () => {
  it('ao desistir, o comando na VM não é mais esperado, mas o que cria uma instância é, e nenhum outro começa', async () => {
    const desistencia = new AbortController();
    const respostas: ((resultado: typeof sucesso) => void)[] = [];
    const feitas: string[] = [];
    const cliente = new ClienteIncus((_programa, argumentos) => {
      feitas.push(argumentos[0]!);
      return new Promise((resolver) => respostas.push(resolver));
    }).ateDesistir(desistencia.signal);
    const comando = cliente.executar('n', 'demorado');
    const copia = cliente.copiar('a/pronta', 'b');
    const terminou = vi.fn();
    copia.catch(terminou);
    desistencia.abort(new Error('parou'));
    await expect(comando).rejects.toThrow('parou');
    await new Promise((resolver) => setImmediate(resolver));
    expect(terminou).not.toHaveBeenCalled();
    respostas[1]!(sucesso);
    await expect(copia).rejects.toThrow('parou');
    await expect(cliente.executar('n', 'outro')).rejects.toThrow('parou');
    expect(feitas).toEqual(['exec', 'copy']);
  });
});

it('a placa protegida repete a do perfil: numa cópia de snapshot, o Incus não junta as duas', () => {
  const script = readFileSync(new URL('../../infra/preparar-host.sh', import.meta.url), 'utf8');
  expect(script).toContain('garantir_dispositivo eth0 nic "network=$REDE" name=eth0 security.port_isolation=true\n');
  expect(PLACA.filter((parte) => /filtering/.test(parte))).toHaveLength(2);
});
