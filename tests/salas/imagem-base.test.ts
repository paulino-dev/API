import { describe, expect, it } from 'vitest';
import type { Resultado } from '../../src/comando.js';
import type { Receita } from '../../src/receita.js';
import { construirImagemBase, nomeDaImagemBase, SNAPSHOT_PRONTO } from '../../src/salas/imagem-base.js';
import { ErroDoIncus } from '../../src/salas/incus.js';
import { executorFalso, listagem, sucesso } from '../apoio/executor-falso.js';

const receita: Receita = {
  imagemBase: 'images:ubuntu/24.04',
  preparo: ['apt-get update', 'instalar-sdk', 'baixar-banco'],
  variaveis: {},
  servicos: [],
  comando: 'subir',
  porta: 5133,
  prontidao: { caminho: '/', status: 200, limiteSegundos: 60 },
};

const LIMPEZA = 'apt-get clean && truncate -s 0 /etc/machine-id && rm -f /var/lib/dbus/machine-id';
const semInstancias = listagem([]);
const comImagemAnterior = listagem([{ name: 'api-base-x', status: 'Stopped', config: {}, state: null }]);

function comoRoot(comando: string): string[] {
  return ['exec', 'api-base-x', '--', 'bash', '-lc', comando];
}

const ATE_O_AGENTE = [
  ['launch', 'images:ubuntu/24.04', 'api-base-x', '--vm', '--profile', 'api-sala'],
  ['exec', 'api-base-x', '--', 'true'],
];

const SEQUENCIA = [
  ['list', '--format', 'json'],
  ...ATE_O_AGENTE,
  comoRoot('useradd -m -u 1500 -s /bin/bash sala'),
  comoRoot('apt-get update'),
  comoRoot('instalar-sdk'),
  comoRoot('baixar-banco'),
  comoRoot(LIMPEZA),
  ['stop', 'api-base-x'],
  ['snapshot', 'create', 'api-base-x', 'pronta'],
];

function argumentosDe(chamadas: { argumentos: string[] }[]): string[][] {
  return chamadas.map((chamada) => chamada.argumentos);
}

// Sucesso até a chamada de `posicao` (a partir de 0), que devolve `falha`.
function falhandoEm(posicao: number, falha: Resultado) {
  return executorFalso(semInstancias, ...Array<Resultado>(posicao - 1).fill(sucesso), falha);
}

async function erroDe(promessa: Promise<unknown>): Promise<ErroDoIncus> {
  const erro = await promessa.then(
    () => undefined,
    (motivo: unknown) => motivo,
  );
  expect(erro).toBeInstanceOf(ErroDoIncus);
  return erro as ErroDoIncus;
}

describe('imagem base', () => {
  it('tem o nome e o snapshot que as salas clonam', () => {
    expect(nomeDaImagemBase('x')).toBe('api-base-x');
    expect(SNAPSHOT_PRONTO).toBe('pronta');
  });

  it('executa a sequência completa, nesta ordem', async () => {
    const { cliente, chamadas } = executorFalso(semInstancias, sucesso);
    await construirImagemBase(cliente, 'x', receita);
    expect(argumentosDe(chamadas)).toEqual(SEQUENCIA);
  });

  it('remove antes a imagem base que já existe', async () => {
    const { cliente, chamadas } = executorFalso(comImagemAnterior, sucesso);
    await construirImagemBase(cliente, 'x', receita);
    const [listar, ...resto] = SEQUENCIA;
    expect(argumentosDe(chamadas)).toEqual([listar, ['delete', 'api-base-x', '--force'], ...resto]);
  });

  it('para no primeiro comando de preparo que falha e lança com o comando e a saída de erro', async () => {
    const falha: Resultado = { codigo: 100, saida: 'Lendo listas', erro: 'E: pacote não encontrado\n' };
    const { cliente, chamadas } = falhandoEm(5, falha);
    const erro = await erroDe(construirImagemBase(cliente, 'x', receita));
    expect(erro.message).toContain('instalar-sdk');
    expect(erro.message).toContain('E: pacote não encontrado');
    expect(erro.message).not.toContain('Lendo listas');
    expect(erro.resultado).toBe(falha);
    expect(argumentosDe(chamadas)).toEqual(SEQUENCIA.slice(0, 6));
  });

  it('usa o fim da saída padrão quando a saída de erro está vazia', async () => {
    const linhas = Array.from({ length: 100 }, (_, i) => `linha ${i + 1}`);
    const { cliente } = falhandoEm(5, { codigo: 1, saida: `${linhas.join('\n')}\n`, erro: ' \n' });
    const erro = await erroDe(construirImagemBase(cliente, 'x', receita));
    expect(erro.message).toContain('linha 81\n');
    expect(erro.message).toContain('linha 100');
    expect(erro.message).not.toContain('linha 80\n');
  });

  it('informa o código quando o comando não escreve nada', async () => {
    const { cliente } = falhandoEm(5, { codigo: 9, saida: '', erro: '' });
    const erro = await erroDe(construirImagemBase(cliente, 'x', receita));
    expect(erro.message).toContain('código 9');
  });

  it.each([
    ['o useradd', 3, 'useradd'],
    ['o preparo', 5, 'instalar-sdk'],
    ['a limpeza', 7, LIMPEZA],
  ])('não cria o snapshot quando %s falha', async (_caso, posicao, comando) => {
    const { cliente, chamadas } = falhandoEm(posicao, { codigo: 1, saida: '', erro: 'quebrou' });
    const erro = await erroDe(construirImagemBase(cliente, 'x', receita));
    expect(erro.message).toContain(comando);
    expect(argumentosDe(chamadas)).toEqual(SEQUENCIA.slice(0, posicao + 1));
  });

  it('avisa antes de cada etapa e ao terminar', async () => {
    const { cliente, chamadas } = executorFalso(comImagemAnterior, sucesso);
    const avisos: [number, string][] = [];
    await construirImagemBase(cliente, 'x', receita, (mensagem) => avisos.push([chamadas.length, mensagem]));
    // O número é o de chamadas ao Incus já feitas quando o aviso chega.
    expect(avisos).toEqual([
      [1, 'removendo a imagem base anterior'],
      [2, 'criando a VM a partir de images:ubuntu/24.04'],
      [3, 'aguardando o agente da VM'],
      [4, 'criando o usuário sala'],
      [5, 'executando o preparo 1 de 3'],
      [6, 'executando o preparo 2 de 3'],
      [7, 'executando o preparo 3 de 3'],
      [8, 'limpando a VM'],
      [9, 'parando a VM'],
      [10, 'criando o snapshot'],
      [11, 'imagem base pronta'],
    ]);
  });
});
