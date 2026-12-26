import { beforeEach, describe, expect, it, vi } from 'vitest';
import { Acompanhamento, type PrazosDoAcompanhamento } from '../../agente/src/acompanhamento.ts';
import type { AmbienteDaPublicacao } from '../../agente/src/publicacao.ts';
import { lerReceita } from '../../src/receita.js';

const REINICIO = 'sudo systemctl restart api-app';
const ESTADO = 'systemctl show -p ActiveState --value api-app';
const COMECO = 1_800_000_000_000;
const { agente: receita } = lerReceita({ arquivo: 'receitas/atividades-juridicas.json' });

const MUDOU = 'dotnet watch ⌚ File updated: ./src/Tela.razor';
const APLICOU = 'dotnet watch 🔥 C# and Razor changes applied in 12ms.';
const SUBIU = '      Application started. Press Ctrl+C to shut down.';

let agora: number;
let registro: { em: number; linha: string }[]; // em segundos, a partir do começo
let aoReiniciar: { depois: number; linha: string }[];
let codigoDoReinicio: number;
let reinicios: number[];
let comandos: string[];
let responde: (segundo: number) => boolean | Promise<boolean>;
let estadoDaUnidade: () => string;

const segundo = () => (agora - COMECO) / 1000;

function criar(prazos: Partial<PrazosDoAcompanhamento> = {}, daReceita: AmbienteDaPublicacao['receita'] = receita): Acompanhamento {
  return new Acompanhamento(
    {
      projeto: '/projeto',
      rascunho: '/rascunho',
      receita: daReceita,
      async executar(comando) {
        comandos.push(comando);
        if (comando === REINICIO) {
          agora += 1000; // a unidade antiga encerra
          reinicios.push(segundo());
          for (const { depois, linha } of aoReiniciar) registro.push({ em: segundo() + depois, linha });
          return { codigo: codigoDoReinicio, saida: '' };
        }
        if (comando === ESTADO) return { codigo: 0, saida: `${estadoDaUnidade()}\n` };
        const desde = /^journalctl -u api-app(?: -u api-app-api)? --since @(\d+\.\d{3}) --no-pager -o cat$/.exec(comando)?.[1];
        if (desde === undefined) return { codigo: 0, saida: '' };
        const visiveis = registro.filter(({ em }) => COMECO + em * 1000 >= Number(desde) * 1000 && em <= segundo());
        return { codigo: 0, saida: visiveis.map(({ linha }) => `${linha}\n`).join('') };
      },
      responde: async () => responde(segundo()),
    },
    prazos,
    { agora: () => agora, esperar: async (ms) => void (agora += ms) },
  );
}

beforeEach(() => {
  agora = COMECO;
  registro = [];
  aoReiniciar = [{ depois: 26, linha: SUBIU }];
  codigoDoReinicio = 0;
  reinicios = [];
  comandos = [];
  responde = () => true;
  estadoDaUnidade = () => 'active';
});

describe('mudança sem reinício', () => {
  it.each([APLICOU, 'dotnet watch ⌚ No managed code changes to apply.'])('aplicada com "%s"', async (linha) => {
    registro = [{ em: 1, linha: MUDOU }, { em: 3, linha }];
    expect(await criar().mudancaChegou(COMECO, 'c')).toBe(true);
    expect(reinicios).toEqual([]);
    expect(segundo()).toBe(6); // com a acomodação de 3 s
  });

  it('espera a que o hot reload não aplica, sem recomeçar do zero', async () => {
    registro = [
      { em: 1, linha: MUDOU },
      { em: 9, linha: 'dotnet watch ⌚ Restart is needed to apply the changes.' },
      { em: 10, linha: 'dotnet watch ⌚ Exited' },
      { em: 45, linha: SUBIU },
    ];
    responde = (s) => s < 10 || s >= 45;
    expect(await criar().mudancaChegou(COMECO, 'c')).toBe(true);
    expect(reinicios).toEqual([]);
    expect(segundo()).toBe(48);
  });

  it.each(['dotnet watch ❌ Exited with error code 134', 'Build FAILED.'])('com "%s", falha na hora', async (linha) => {
    registro = [
      { em: 1, linha: MUDOU },
      { em: 30, linha },
      { em: 30, linha: 'dotnet watch ⏳ Waiting for a file to change before restarting ...' },
    ];
    responde = (s) => s < 10;
    expect(await criar().mudancaChegou(COMECO, 'c')).toBe(false);
    expect(reinicios).toEqual([]);
    expect(segundo()).toBe(30);
  });

  it('a que cai logo depois de aplicada também falha', async () => {
    registro = [{ em: 1, linha: MUDOU }, { em: 2, linha: APLICOU }, { em: 4, linha: 'Exited with error code 134' }];
    expect(await criar().mudancaChegou(COMECO, 'c')).toBe(false);
  });

  it('logo depois de um reinício, espera o observador notar a mudança', async () => {
    registro = [{ em: 12, linha: MUDOU }, { em: 13, linha: APLICOU }];
    expect(await criar().mudancaChegou(COMECO, 'c')).toBe(true);
    expect(segundo()).toBe(16);
    expect(reinicios).toEqual([]);
  });

  it('sem nenhum sinal em 20 s, reinicia', async () => {
    expect(await criar().mudancaChegou(COMECO, 'c')).toBe(true);
    expect(reinicios).toEqual([21]);
  });

  it('notada, mas sem desfecho em 90 s, reinicia', async () => {
    registro = [{ em: 5, linha: MUDOU }];
    expect(await criar().mudancaChegou(COMECO, 'c')).toBe(true);
    expect(reinicios).toEqual([96]);
  });

  it('aplicada, mas sem resposta estável, reinicia', async () => {
    registro = [{ em: 0, linha: MUDOU }, { em: 1, linha: APLICOU }];
    responde = (s) => reinicios.length > 0 || s % 3 !== 0;
    expect(await criar().mudancaChegou(COMECO, 'c')).toBe(true);
    expect(reinicios).toHaveLength(1);
  });

  it('com vários arquivos, espera o desfecho do último', async () => {
    registro = [
      { em: 1, linha: MUDOU }, { em: 2, linha: APLICOU }, { em: 3, linha: MUDOU }, { em: 11, linha: APLICOU },
    ];
    expect(await criar().mudancaChegou(COMECO, 'c')).toBe(true);
    expect(segundo()).toBe(14);
  });

  it.each(['updated', 'added', 'deleted'])('nota vários arquivos num lote só ("Files %s")', async (acao) => {
    registro = [{ em: 1, linha: `dotnet watch ⌚ Files ${acao}: ./a.razor, ./b.razor` }, { em: 2, linha: APLICOU }];
    expect(await criar().mudancaChegou(COMECO, 'c')).toBe(true);
    expect(segundo()).toBe(5);
    expect(reinicios).toEqual([]);
  });

  it('com dois lotes, o sucesso do primeiro não esconde a queda do segundo', async () => {
    registro = [
      { em: 1, linha: MUDOU },
      { em: 2, linha: APLICOU },
      { em: 3, linha: 'dotnet watch ⌚ Files updated: ./b.razor, ./c.cs' },
      { em: 11, linha: 'dotnet watch ⌚ Restart is needed to apply the changes.' },
      { em: 30, linha: 'dotnet watch ❌ Exited with error code 134' },
    ];
    expect(await criar().mudancaChegou(COMECO, 'c')).toBe(false);
    expect(segundo()).toBe(30);
    expect(reinicios).toEqual([]);
  });

  it('mudança que o runtime recusou não conta como aplicada', async () => {
    registro = [
      { em: 1, linha: MUDOU },
      { em: 2, linha: 'dotnet watch ⌚ No changes applied to Web because they are not supported by the runtime.' },
    ];
    expect(await criar().mudancaChegou(COMECO, 'c')).toBe(true);
    expect(reinicios).toHaveLength(1);
  });

  it('ignora o que o registro tinha antes da mudança', async () => {
    registro = [
      { em: -5, linha: 'Exited with error code 134' }, { em: -4, linha: MUDOU }, { em: -3, linha: APLICOU },
      { em: 6, linha: MUDOU }, { em: 7, linha: APLICOU },
    ];
    expect(await criar().mudancaChegou(COMECO, 'c')).toBe(true);
    expect(segundo()).toBe(10);
  });

  it('pedido à aplicação que lança ou não termina conta como sem resposta', async () => {
    registro = [{ em: 0, linha: MUDOU }, { em: 0, linha: APLICOU }];
    responde = (s) => {
      if (s === 0) throw new Error('recusada');
      return s === 1 ? new Promise<boolean>(() => {}) : true;
    };
    expect(await criar({ consultaMs: 20 }).mudancaChegou(COMECO, 'c')).toBe(true);
    expect(segundo()).toBe(5);
  });
});

describe('reinício', () => {
  it('espera a aplicação subir e responder pela acomodação', async () => {
    responde = (s) => s >= 27;
    expect(await criar().reiniciar('c')).toBe(true);
    expect(segundo()).toBe(30);
  });

  it('se ela cai no arranque, falha na hora e não tenta de novo', async () => {
    aoReiniciar = [{ depois: 20, linha: 'Exited with error code 134' }];
    responde = () => false;
    expect(await criar().reiniciar('c')).toBe(false);
    expect(segundo()).toBe(21);
    expect(reinicios).toHaveLength(1);
  });

  it('não confunde o encerramento da versão antiga com uma queda', async () => {
    registro = [{ em: 0.5, linha: 'Exited with error code 143' }];
    expect(await criar().reiniciar('c')).toBe(true);
  });

  it('desiste em 120 s', async () => {
    aoReiniciar = [];
    expect(await criar().reiniciar('c')).toBe(false);
    expect(segundo()).toBe(121);
  });

  it('se o próprio reinício falha, a resposta da versão antiga não vale', async () => {
    codigoDoReinicio = 1;
    expect(await criar().reiniciar('c')).toBe(false);
  });

  it('antes de reiniciar, renova a data dos arquivos que mudaram', async () => {
    await criar().reiniciar('abc123');
    const renovar = comandos.findIndex((c) => c.includes('touch') && c.includes('abc123'));
    expect(renovar).toBeGreaterThanOrEqual(0);
    expect(renovar).toBeLessThan(comandos.indexOf(REINICIO));
  });
});

describe('receita sem sinais', () => {
  it('chega quando a aplicação responde depois do reinício, sem falhar durante a acomodação, e sem ler o registro', async () => {
    responde = (s) => s >= 20 && s !== 22;
    expect(await criar({}, {}).reiniciar('c')).toBe(true);
    expect(segundo()).toBe(26); // responde de novo aos 23 s, e fica 3 s
    expect(comandos.some((comando) => comando.startsWith('journalctl'))).toBe(false);
  });

  it('se o processo terminou com erro, falha na hora', async () => {
    responde = () => false;
    estadoDaUnidade = () => (segundo() >= 5 ? 'failed' : 'active');
    expect(await criar({}, {}).reiniciar('c')).toBe(false);
    expect(segundo()).toBe(5);
  });

  it('se nunca responde, falha no prazo do reinício', async () => {
    responde = () => false;
    expect(await criar({}, {}).reiniciar('c')).toBe(false);
    expect(segundo()).toBe(121);
  });
});

it('com processos de apoio, os sinais valem para o registro de todos', async () => {
  registro = [{ em: 1, linha: MUDOU }, { em: 3, linha: APLICOU }];
  expect(await criar({}, { ...receita, apoio: [{ nome: 'api' }] }).mudancaChegou(COMECO, 'c')).toBe(true);
  expect(comandos.filter((comando) => comando.startsWith('journalctl')).every((comando) => comando.includes('-u api-app -u api-app-api '))).toBe(true);
});

it('de uma linha enorme do registro, só o começo é comparado com os sinais', async () => {
  registro = [{ em: 1, linha: MUDOU }, { em: 2, linha: `${'x'.repeat(5000)}${APLICOU}` }, { em: 4, linha: `${APLICOU}${'x'.repeat(5000)}` }];
  expect(await criar().mudancaChegou(COMECO, 'c')).toBe(true);
  expect(segundo()).toBeGreaterThanOrEqual(7); // conta a partir dos 4 s
});

it.each([['com sinais', receita], ['sem sinais', {}]])('%s, a aplicação lenta tem, depois do reinício, o prazo da receita, e 120 s é o mínimo', async (_qual, base) => {
  aoReiniciar = [{ depois: 390, linha: SUBIU }];
  responde = (s) => s >= 400;
  expect(await criar({}, { ...base, prontidao: { limiteSegundos: 600 } }).reiniciar('c')).toBe(true);
  expect(segundo()).toBeGreaterThan(400);
  aoReiniciar = [];
  responde = () => false;
  for (const [limiteSegundos, fim] of [[600, 600], [30, 120], [undefined, 120]] as const) {
    const antes = segundo();
    expect(await criar({}, { ...base, prontidao: { limiteSegundos } }).reiniciar('c')).toBe(false);
    expect(segundo() - antes).toBeGreaterThanOrEqual(fim);
    expect(segundo() - antes).toBeLessThan(fim + 5);
  }
});

it('desistir não espera nem a consulta que está presa', async () => {
  const desistencia = new AbortController();
  responde = () => new Promise(() => {});
  const chegada = criar().reiniciar('c', desistencia.signal);
  const chamou = vi.fn();
  void chegada.then(chamou);
  await vi.waitFor(() => expect(segundo()).toBeGreaterThan(26));
  expect(chamou).not.toHaveBeenCalled();
  desistencia.abort();
  expect(await chegada).toBe(false);
});

it('com a desistência já pedida, nem reinicia', async () => {
  expect(await criar().reiniciar('c', AbortSignal.abort())).toBe(false);
  expect(reinicios).toEqual([]);
});
