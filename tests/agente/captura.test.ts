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
    const contexto = { newCDPSession: async () => ({ send: async (comando: string) => void this.comandos.push(comando) }), newPage: async () => this.pagina(contexto), close: async () => {}, setDefaultTimeout: () => {},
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
    let aoResponder = (_resposta: object) => {};
    const quadro = {};
    const responder = (status: number, frame = quadro) =>
      aoResponder({ status: () => status, frame: () => frame, request: () => ({ isNavigationRequest: () => true }) });
    const ir = (caminho: string) => {
      const precisaEntrar = caminho !== '/conta/entrar' && !this.sessoes.has(contexto) && this.exigeLogin;
      url = this.destino ?? BASE + (precisaEntrar ? '/conta/entrar?volta=x' : caminho);
    };
    return {
      goto: async (endereco: string) => {
        this.passos.push(`ir ${endereco.slice(BASE.length)}`);
        if (this.travar) await new Promise(() => {});
        ir(endereco.slice(BASE.length));
        responder(this.status);
        responder(418, {}); // de um quadro dentro da página
        return { status: () => this.status };
      },
      on: (_evento: string, tratar: typeof aoResponder) => void (aoResponder = tratar),
      mainFrame: () => quadro,
      evaluate: async () => this.conteudo,
      url: () => url,
      setViewportSize: async (t: { width: number; height: number }) => void this.passos.push(`${t.width}x${t.height}`),
      fill: async (campo: string, valor: string) => void this.passos.push(`${campo}=${valor}`),
      click: async (campo: string) => {
        this.passos.push(`clicar ${campo}`);
        if (this.aceitaLogin) { this.sessoes.add(contexto); url = BASE + this.destinoDoLogin; responder(this.statusDepoisDoLogin); }
      },
      waitForURL: async (serve: (url: URL) => boolean) => { if (!serve(new URL(url))) throw new Error('Timeout'); },
      waitForLoadState: async (_estado: string, { timeout }: { timeout: number }) => {
        this.esperas.push(timeout);
        const destino = this.aoAcomodar?.(url, contexto);
        if (destino) url = BASE + destino;
        if (this.carregando) throw new Error('Timeout');
      },
      screenshot: async () => { this.passos.push('foto'); return Buffer.from('png'); },
      close: async () => {},
    };
  }
  exigeLogin = true;
  destinoDoLogin = '/';
  statusDepoisDoLogin = 200;
  carregando = false;
  aoAcomodar: ((url: string, contexto: object) => string | undefined) | undefined; // para onde a própria página leva, depois de carregar
  esperas: number[] = [];
  comandos: string[] = [];
  status = 200;
  conteudo: unknown = { texto: 'Olá', vazia: false };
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

  it.each(['//fora.com', 'http://fora.com', 'clientes', '', '/\\fora.com', '/\t/fora.com', '/a b'])(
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

describe('imagem de uma mudança', () => {
  it('é recusada se a página responde com erro, como a de uma tela que ainda não existe', async () => {
    navegador.status = 404;
    await expect(criar().tela('/nova', 'computador', { fiel: true })).rejects.toThrow(/404/);
    expect(await criar().tela('/nova', 'computador')).toEqual(Buffer.from('png')); // a que o agente pede mostra o erro
  });

  it('a página com erro não fecha o navegador nem perde a sessão, que servem às outras telas', async () => {
    const captura = criar({ ociosoMs: 20 });
    await captura.tela('/clientes', 'computador');
    navegador.status = 404;
    await expect(captura.tela('/nova', 'computador', { fiel: true })).rejects.toThrow(/404/);
    navegador.status = 200;
    navegador.passos = [];
    await captura.tela('/clientes', 'computador', { fiel: true });
    expect(navegador.passos).toEqual(['1366x820', 'ir /clientes', 'foto']); // sem entrar de novo
    expect(navegador.abertos).toBe(1);
    await vi.waitFor(() => expect(navegador.fechados).toBe(1)); // e, parado, fecha como sempre
  });

  it('não usa o que o navegador guardou da versão anterior', async () => {
    const captura = criar();
    await captura.tela('/clientes', 'computador');
    expect(navegador.comandos).toEqual([]);
    expect(await captura.tela('/clientes', 'computador', { fiel: true })).toEqual(Buffer.from('png'));
    expect(navegador.comandos).toContain('Network.setCacheDisabled');
  });
});

describe('leitura da página, para a prova', () => {
  it('sem entrar, lê o que vê quem acabou de chegar', async () => {
    navegador.status = 404;
    expect(await criar().ler('/', { semEntrar: true })).toEqual({ status: 404, texto: 'Olá', vazia: false });
    expect(navegador.passos).toEqual(['1366x820', 'ir /']);
  });

  it('entrando, usa a sessão do primeiro usuário, a mesma da captura de tela', async () => {
    const captura = criar();
    await captura.tela('/clientes', 'computador');
    navegador.passos = [];
    expect(await captura.ler('/clientes')).toMatchObject({ status: 200 });
    expect(navegador.passos).toEqual(['1366x820', 'ir /clientes']);
  });

  it('o que a página devolve é conferido e limitado', async () => {
    const captura = criar({}, null);
    navegador.conteudo = { texto: 'x'.repeat(300_000), vazia: 'sim', sobreposicao: 'y'.repeat(500) };
    const lida = await captura.ler('/');
    expect(lida.texto).toHaveLength(200_000);
    expect(lida).toMatchObject({ vazia: false, sobreposicao: 'y'.repeat(100) });
    navegador.conteudo = null;
    expect(await captura.ler('/')).toEqual({ status: 200, texto: '', vazia: false });
  });

  it('entra com cada usuário numa sessão nova, e lê a página inicial', async () => {
    const captura = criar();
    await captura.lerComo(0);
    await captura.lerComo(1);
    expect(navegador.passos.filter((passo) => /^#u|^ir/.test(passo))).toEqual(
      ['ir /conta/entrar', '#u=ana', 'ir /', 'ir /conta/entrar', '#u=bia', 'ir /']);
    expect(navegador.contextos).toBe(2);
    await expect(captura.lerComo(2)).rejects.toThrow('não há usuário de demonstração');
  });

  it('o usuário que continua na tela de login é falha', async () => {
    navegador.aceitaLogin = false;
    await expect(criar().lerComo(1)).rejects.toThrow('o login de demonstração não foi aceito.');
  });

  it('com o login na página inicial, lê a página a que ele levou', async () => {
    const captura = criar({}, { ...DEMONSTRACAO, entrar: { ...DEMONSTRACAO.entrar, caminho: '/' } });
    navegador.exigeLogin = false;
    navegador.destinoDoLogin = '/painel';
    navegador.statusDepoisDoLogin = 500;
    expect(await captura.lerComo(0)).toEqual({ status: 500, texto: 'Olá', vazia: false });
    expect(navegador.passos.filter((passo) => passo.startsWith('ir'))).toEqual(['ir /']);
  });

  it('entra de novo quando é a própria página, já carregada, que descobre que a sessão se perdeu', async () => {
    const captura = criar();
    await captura.ler('/clientes');
    navegador.sessoes.clear();
    navegador.exigeLogin = false;
    navegador.aoAcomodar = (_url, contexto) => (navegador.sessoes.has(contexto) ? undefined : '/conta/entrar');
    navegador.passos = [];
    expect(await captura.ler('/clientes')).toMatchObject({ status: 200 });
    expect(navegador.passos.filter((passo) => passo.startsWith('ir'))).toEqual(['ir /clientes', 'ir /conta/entrar', 'ir /clientes']);
    navegador.aoAcomodar = () => '/conta/entrar';
    await expect(captura.ler('/clientes')).rejects.toThrow('o login de demonstração não foi aceito.');
  });

  it('espera mais que a captura de tela, e diz quando a página ainda estava carregando', async () => {
    const captura = criar();
    await captura.tela('/clientes', 'computador');
    await captura.ler('/clientes');
    expect(navegador.esperas[1]).toBeGreaterThan(navegador.esperas[0]!);
    navegador.carregando = true;
    expect(await captura.ler('/clientes')).toEqual({ status: 200, texto: 'Olá', vazia: false, carregando: true });
  });

  it('na sessão reaproveitada, não usa o que o navegador guardou da leitura anterior', async () => {
    const captura = criar();
    await captura.tela('/clientes', 'computador');
    expect(navegador.comandos).toEqual([]);
    await captura.ler('/clientes');
    expect(navegador.comandos).toEqual(['Network.enable', 'Network.setCacheDisabled', 'Network.setBypassServiceWorker']);
  });

  it('sem demonstração, não há com quem entrar', async () => {
    await expect(criar({}, null).lerComo(0)).rejects.toThrow('não há usuário de demonstração');
    expect(navegador.abertos).toBe(0);
  });
});
