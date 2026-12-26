import { existsSync, readFileSync } from 'node:fs';
import { chromium, type Browser, type BrowserContext, type Page } from 'playwright-core';
import { portaDe, type RotaDoApoio } from './rotas.ts';

export interface Captura {
  tela(caminho: string, largura: 'computador' | 'celular'): Promise<Buffer>;
}

export interface OpcoesDaCaptura {
  porta: number; // da aplicação
  apoio?: { porta: number; caminhos?: string[] }[]; // os outros processos dela
  demonstracao: string; // caminho do demonstracao.json, que pode não existir
  abrir?: () => Promise<Browser>;
  prazoMs?: number;
  ociosoMs?: number;
}

interface Demonstracao {
  entrar: { caminho: string; campoUsuario: string; campoSenha: string; botao: string };
  usuarios: { perfil: string; usuario: string; senha: string }[];
}

const TAMANHOS = { computador: { width: 1366, height: 820 }, celular: { width: 390, height: 844 } };
const PRAZO_MS = 30_000;
const OCIOSO_MS = 5 * 60_000;
const ACOMODACAO_MS = 3000; // para o que a página busca depois de carregar

/** Navegador sem janela, aberto sob demanda, uma captura por vez. */
export class CapturaDoNavegador implements Captura {
  private readonly opcoes: Required<Omit<OpcoesDaCaptura, 'apoio'>>;
  private readonly base: string;
  private readonly rotas: RotaDoApoio[];
  private navegador: Promise<Browser> | undefined;
  private comLogin: BrowserContext | undefined;
  private ocioso: NodeJS.Timeout | undefined;
  private fila: Promise<unknown> = Promise.resolve();

  constructor(opcoes: OpcoesDaCaptura) {
    // O playwright acha o executável por PLAYWRIGHT_BROWSERS_PATH.
    this.opcoes = { abrir: () => chromium.launch(), prazoMs: PRAZO_MS, ociosoMs: OCIOSO_MS, ...opcoes };
    this.base = `http://127.0.0.1:${opcoes.porta}`;
    this.rotas = (opcoes.apoio ?? []).flatMap(({ porta, caminhos }) => (caminhos ? [{ porta, caminhos }] : []));
  }

  async tela(caminho: string, largura: 'computador' | 'celular'): Promise<Buffer> {
    const endereco = this.enderecoDe(caminho);
    const resultado = this.fila.then(() => this.noPrazo(() => this.capturar(endereco, largura)));
    this.fila = resultado.catch(() => {});
    return resultado;
  }

  async fechar(): Promise<void> {
    clearTimeout(this.ocioso);
    const navegador = this.navegador;
    this.navegador = undefined;
    this.comLogin = undefined;
    await navegador?.then((aberto) => aberto.close()).catch(() => {});
  }

  private enderecoDe(caminho: string): URL {
    // O navegador ignora tabulações e lê `\` como `/`: "/\fora.com" sairia da aplicação.
    const endereco = /^\/(?![/\\])/.test(caminho) ? new URL(caminho, this.base) : undefined;
    if (endereco?.origin !== this.base) throw new Error('O caminho precisa ser da aplicação e começar com uma única barra.');
    return endereco;
  }

  private async noPrazo(capturar: () => Promise<Buffer>): Promise<Buffer> {
    clearTimeout(this.ocioso);
    let prazo: NodeJS.Timeout | undefined;
    try {
      const estouro = new Promise<never>((_, rejeitar) => {
        const segundos = this.opcoes.prazoMs / 1000;
        prazo = setTimeout(() => rejeitar(new Error(`o prazo de ${segundos} s terminou.`)), this.opcoes.prazoMs);
      });
      const imagem = await Promise.race([capturar(), estouro]);
      this.ocioso = setTimeout(() => void this.fechar(), this.opcoes.ociosoMs).unref();
      return imagem;
    } catch (erro) {
      // A próxima começa do zero; e, no estouro, é isto que solta o que ficou esperando.
      void this.fechar();
      // As mensagens do playwright trazem um registro longo depois da primeira linha.
      throw new Error((erro as Error).message.split('\n')[0]);
    } finally {
      clearTimeout(prazo);
    }
  }

  private async capturar(endereco: URL, largura: 'computador' | 'celular'): Promise<Buffer> {
    const demonstracao = lerDemonstracao(this.opcoes.demonstracao);
    const navegador = await (this.navegador ??= this.opcoes.abrir());
    // A própria tela de entrada só aparece para quem não entrou.
    if (!demonstracao || endereco.pathname === demonstracao.entrar.caminho) {
      const contexto = await this.novoContexto(navegador);
      try {
        return await this.fotografar(await contexto.newPage(), endereco, largura);
      } finally {
        await contexto.close();
      }
    }

    const jaEntrou = this.comLogin !== undefined;
    const contexto = (this.comLogin ??= await this.novoContexto(navegador));
    const pagina = await contexto.newPage();
    try {
      return await this.fotografar(pagina, endereco, largura, demonstracao, jaEntrou);
    } finally {
      await pagina.close();
    }
  }

  /** Aqui não há o proxy da plataforma, que leva os caminhos dos processos de apoio à porta deles. Não vale para WebSocket. */
  private async novoContexto(navegador: Browser): Promise<BrowserContext> {
    const contexto = await navegador.newContext();
    if (this.rotas.length === 0) return contexto;
    const { porta } = this.opcoes;
    const portaDoPedido = (url: URL) => portaDe(url.pathname, porta, this.rotas);
    await contexto.route((url) => url.origin === this.base && portaDoPedido(url) !== porta, async (rota) => {
      const url = new URL(rota.request().url());
      url.port = String(portaDoPedido(url));
      await rota.continue({ url: url.href });
    });
    return contexto;
  }

  private async fotografar(
    pagina: Page,
    endereco: URL,
    largura: 'computador' | 'celular',
    demonstracao?: Demonstracao,
    jaEntrou = false,
  ): Promise<Buffer> {
    await pagina.setViewportSize(TAMANHOS[largura]);
    if (demonstracao && !jaEntrou) await this.entrar(pagina, demonstracao);
    await pagina.goto(endereco.href);
    const pediuLogin = () => demonstracao && new URL(pagina.url()).pathname === demonstracao.entrar.caminho;
    if (demonstracao && jaEntrou && pediuLogin()) {
      await this.entrar(pagina, demonstracao);
      await pagina.goto(endereco.href);
    }
    if (pediuLogin()) throw new Error('o login de demonstração não foi aceito.');
    if (new URL(pagina.url()).origin !== this.base) throw new Error('a página leva para fora da aplicação.');
    await pagina.waitForLoadState('networkidle', { timeout: ACOMODACAO_MS }).catch(() => {});
    return pagina.screenshot();
  }

  private async entrar(pagina: Page, { entrar, usuarios }: Demonstracao): Promise<void> {
    const [primeiro] = usuarios;
    if (!primeiro) throw new Error('não há usuário de demonstração.');
    await pagina.goto(this.enderecoDe(entrar.caminho).href);
    await pagina.fill(entrar.campoUsuario, primeiro.usuario);
    await pagina.fill(entrar.campoSenha, primeiro.senha);
    await pagina.click(entrar.botao);
    await pagina.waitForURL((url) => url.pathname !== entrar.caminho, { timeout: this.opcoes.prazoMs / 2 }).catch(() => {
      throw new Error('o login de demonstração não foi aceito.');
    });
  }
}

/** Lido a cada uso: o arquivo pode chegar depois de o serviço começar. */
export function lerDemonstracao(caminho: string): Demonstracao | undefined {
  if (!existsSync(caminho)) return undefined;
  try {
    return JSON.parse(readFileSync(caminho, 'utf8')) as Demonstracao;
  } catch {
    throw new Error('os dados do usuário de demonstração estão ilegíveis.');
  }
}
