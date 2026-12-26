import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CapturaDoNavegador, type OpcoesDaCaptura } from '../../agente/src/captura.ts';

const BASE = 'http://127.0.0.1:5133';
const DEMONSTRACAO = {
  entrar: { caminho: '/conta/entrar', campoUsuario: '#u', campoSenha: '#s', botao: 'button' },
  usuarios: [{ perfil: 'Gestor', usuario: 'ana', senha: 'demo' }, { perfil: 'Outro', usuario: 'bia', senha: 'demo2' }],
};

/** Aplicação e navegador falsos: quem não entrou é mandado ao login. */
class NavegadorFalso {
  passos: string[] = [];
  abertos = 0;
  fechados = 0;
  contextos = 0;
  aceitaLogin = true;
  travar = false;
  destino: string | undefined;
  sessoes = new Set<object>();
  desviar: ((url: string) => string | undefined) | undefined;

  abrir = async () => {
    this.abertos++;
    return { newContext: async () => this.contexto(), close: async () => void this.fechados++ };
  };
  contexto() {
    this.contextos++;
    const contexto = { newPage: async () => this.pagina(contexto), close: async () => {}, setDefaultTimeout: () => {},
      route: async (serve: (url: URL) => boolean, tratar: (rota: object) => Promise<void>) => {
        this.desviar = (url) => {
          let novo: string | undefined;
          if (serve(new URL(url))) void tratar({ request: () => ({ url: () => url }), continue: async (o: { url: string }) => void (novo = o.url) });
          return novo;
        };
      },
    };
    return contexto;
  }
  pagina(contexto: object) {
    let url = 'about:blank';
    const ir = (caminho: string) => {
      const precisaEntrar = caminho !== '/conta/entrar' && !this.sessoes.has(contexto) && this.exigeLogin;
      url = this.destino ?? BASE + (precisaEntrar ? '/conta/entrar?volta=x' : caminho);
    };
    return {
      goto: async (endereco: string) => {
        this.passos.push(`ir ${endereco.slice(BASE.length)}`);
        if (this.travar) await new Promise(() => {});
        ir(endereco.slice(BASE.length));
      },
      url: () => url,
      setViewportSize: async (t: { width: number; height: number }) => void this.passos.push(`${t.width}x${t.height}`),
      fill: async (campo: string, valor: string) => void this.passos.push(`${campo}=${valor}`),
      click: async (campo: string) => {
        this.passos.push(`clicar ${campo}`);
        if (this.aceitaLogin) { this.sessoes.add(contexto); url = `${BASE}/`; }
      },
      waitForURL: async (serve: (url: URL) => boolean) => { if (!serve(new URL(url))) throw new Error('Timeout'); },
      waitForLoadState: async () => {},
      screenshot: async () => { this.passos.push('foto'); return Buffer.from('png'); },
      close: async () => {},
    };
  }
  exigeLogin = true;
}

let pasta: string;
let navegador: NavegadorFalso;
const capturas: CapturaDoNavegador[] = [];

beforeEach(() => {
  pasta = mkdtempSync(join(tmpdir(), 'captura-'));
  navegador = new NavegadorFalso();
});
afterEach(async () => {
  for (const captura of capturas.splice(0)) await captura.fechar();
  rmSync(pasta, { recursive: true, force: true });
});

function criar(opcoes: Partial<OpcoesDaCaptura> = {}, demonstracao: unknown = DEMONSTRACAO) {
  const arquivo = join(pasta, 'demonstracao.json');
  if (demonstracao) writeFileSync(arquivo, JSON.stringify(demonstracao));
  const abrir = navegador.abrir as unknown as OpcoesDaCaptura['abrir'];
  const captura = new CapturaDoNavegador({ porta: 5133, demonstracao: arquivo, abrir, ...opcoes });
  capturas.push(captura);
  return captura;
}

describe('captura de tela', () => {
  it('entra com o primeiro usuário e reaproveita a sessão', async () => {
    const captura = criar();
    expect(await captura.tela('/clientes?aba=1', 'computador')).toEqual(Buffer.from('png'));
    expect(navegador.passos).toEqual([
      '1366x820', 'ir /conta/entrar', '#u=ana', '#s=demo', 'clicar button', 'ir /clientes?aba=1', 'foto']);
    navegador.passos = [];
    await captura.tela('/clientes', 'celular');
    expect(navegador.passos).toEqual(['390x844', 'ir /clientes', 'foto']);
    expect(navegador.abertos).toBe(1);
  });

  it('entra de novo quando a sessão venceu', async () => {
    const captura = criar();
    await captura.tela('/clientes', 'computador');
    navegador.sessoes.clear();
    navegador.passos = [];
    await captura.tela('/clientes', 'computador');
    expect(navegador.passos.filter((p) => p.startsWith('ir'))).toEqual(['ir /clientes', 'ir /conta/entrar', 'ir /clientes']);
    expect(navegador.passos.at(-1)).toBe('foto');
  });

  it('a própria tela de entrada é vista sem login', async () => {
    const captura = criar();
    await captura.tela('/conta/entrar', 'computador');
    expect(navegador.passos).toEqual(['1366x820', 'ir /conta/entrar', 'foto']);
  });

  it('sem demonstracao.json, captura sem login', async () => {
    await criar({}, null).tela('/clientes', 'computador');
    expect(navegador.passos).toEqual(['1366x820', 'ir /clientes', 'foto']);
  });

  it('login recusado é falha, e a próxima captura começa com outro navegador', async () => {
    const captura = criar();
    navegador.aceitaLogin = false;
    await expect(captura.tela('/clientes', 'computador')).rejects.toThrow(/login de demonstração/);
    navegador.aceitaLogin = true;
    await captura.tela('/clientes', 'computador');
    expect(navegador.abertos).toBe(2);
    expect(navegador.fechados).toBe(1);
  });

  it.each(['//fora.com', 'http://fora.com', 'clientes', '', '/\\fora.com', '/\t/fora.com'])(
    'recusa o caminho %j sem abrir o navegador', async (caminho) => {
      await expect(criar().tela(caminho, 'computador')).rejects.toThrow(/caminho/i);
      expect(navegador.abertos).toBe(0);
    });

  it('recusa a página que leva para fora da aplicação', async () => {
    navegador.destino = 'http://fora.com/';
    await expect(criar({}, null).tela('/sair', 'computador')).rejects.toThrow(/fora da aplicação/);
  });

  it('desiste no prazo e fecha o navegador', async () => {
    navegador.travar = true;
    const captura = criar({ prazoMs: 20 });
    await expect(captura.tela('/clientes', 'computador')).rejects.toThrow(/prazo/);
    await vi.waitFor(() => expect(navegador.fechados).toBe(1));
  });

  it('navegador que não abre é falha, e a próxima tenta de novo', async () => {
    const abrir = vi.fn().mockRejectedValueOnce(new Error('sem executável\nregistro longo')).mockImplementation(navegador.abrir);
    const captura = criar({ abrir });
    await expect(captura.tela('/clientes', 'computador')).rejects.toThrow('sem executável');
    await captura.tela('/clientes', 'computador');
    expect(abrir).toHaveBeenCalledTimes(2);
  });

  it('fecha o navegador depois de um tempo parado e abre outro quando precisa', async () => {
    const captura = criar({ ociosoMs: 20 });
    await captura.tela('/clientes', 'computador');
    await vi.waitFor(() => expect(navegador.fechados).toBe(1));
    await captura.tela('/clientes', 'computador');
    expect(navegador.abertos).toBe(2);
  });

  it('faz uma captura por vez', async () => {
    const captura = criar({}, null);
    await Promise.all([captura.tela('/a', 'computador'), captura.tela('/b', 'celular')]);
    expect(navegador.passos).toEqual(['1366x820', 'ir /a', 'foto', '390x844', 'ir /b', 'foto']);
  });
});

it('os caminhos dos processos de apoio vão à porta deles, como no proxy', async () => {
  await criar({ apoio: [{ porta: 3001, caminhos: ['/api'] }, { porta: 3002 }] }).tela('/', 'computador');
  const desviar = navegador.desviar!;
  expect(desviar(`${BASE}/api/x?y=1`)).toBe('http://127.0.0.1:3001/api/x?y=1');
  for (const url of [`${BASE}/apis`, `${BASE}/`, 'http://fora.invalid/api/x', 'http://127.0.0.1:9000/api']) expect(desviar(url)).toBeUndefined();
});

it('sem processos de apoio, nenhum pedido é desviado', async () => {
  await criar().tela('/', 'computador');
  expect(navegador.desviar).toBeUndefined();
});
