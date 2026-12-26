import { existsSync, readFileSync } from 'node:fs';
import { chromium, type Browser, type BrowserContext, type Page } from 'playwright-core';
import { eCaminhoDaAplicacao, portaDe, type RotaDoApoio } from './rotas.ts';

export interface Captura {
  tela(caminho: string, largura: 'computador' | 'celular', opcoes?: OpcoesDaTela): Promise<Buffer>;
}

/** `fiel`: a página como está nesta versão da aplicação, sem o que o navegador guardou da outra; lança se ela responder com erro. */
export interface OpcoesDaTela { fiel?: boolean }

/**
 * `sobreposicao`: o aviso de erro que o servidor de desenvolvimento pôs sobre a página. `carregando`: ela ainda buscava alguma
 * coisa quando foi lida.
 */
export interface PaginaLida { status?: number; texto: string; vazia: boolean; sobreposicao?: string; carregando?: true }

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
const ACOMODACAO_DA_LEITURA_MS = 15_000; // quem confere um texto não pode ler "Carregando…"
const LIMITE_DO_TEXTO = 200_000;

// Roda na página. Só conta o aviso que está à vista: alguns ficam sempre lá, vazios ou escondidos.
const LEITURA = `(() => {
  const avisos = ['vite-error-overlay', 'nuxt-error-overlay', 'parcel-error-overlay', '#webpack-dev-server-client-overlay', '#blazor-error-ui'];
  const aVista = (item) => !!item && getComputedStyle(item).display !== 'none' && getComputedStyle(item).visibility !== 'hidden';
  const noNext = [...document.querySelectorAll('nextjs-portal')].some((portal) => portal.shadowRoot?.querySelector('[data-nextjs-dialog]'));
  // O do Create React App não tem nome, e os chats de atendimento usam o mesmo z-index: só as frases dele o distinguem.
  const noReact = [...document.querySelectorAll('iframe[style*="z-index: 2147483647"]')].some((quadro) =>
    aVista(quadro) && /only in development|occurred during the build time/.test(quadro.contentDocument?.body?.innerText ?? ''));
  const corpo = document.body;
  const texto = corpo ? corpo.innerText : '';
  return {
    texto: texto.slice(0, ${LIMITE_DO_TEXTO}),
    vazia: !texto.trim() && !corpo?.querySelector('img, svg, canvas, video, input, button, iframe'),
    sobreposicao: avisos.find((seletor) => aVista(document.querySelector(seletor))) ?? (noNext ? 'nextjs-portal' : noReact ? 'react-error-overlay' : undefined),
  };
})()`;

interface Visita {
  largura?: 'computador' | 'celular';
  semEntrar?: boolean;
  usuario?: number; // entra com ele, numa sessão só para isto
  leitura?: boolean;
  semCache?: boolean;
}

interface Chegada { status?: number; carregando: boolean }
type Uso<T> = (pagina: Page, chegada: Chegada) => Promise<T>;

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

  async tela(caminho: string, largura: 'computador' | 'celular', { fiel = false }: OpcoesDaTela = {}): Promise<Buffer> {
    // O erro só é lançado fora da visita, que ao falhar fecharia o navegador: uma tela que ainda não existe é um caso comum.
    const imagem = await this.visitar(caminho, { largura, semCache: fiel }, async (pagina, { status = 200 }) =>
      fiel && status >= 400 ? status : pagina.screenshot());
    if (typeof imagem === 'number') throw new Error(`a página respondeu ${imagem}.`);
    return imagem;
  }

  /** `semEntrar`: como quem acabou de chegar. */
  async ler(caminho: string, { semEntrar = false }: { semEntrar?: boolean } = {}): Promise<PaginaLida> {
    return this.visitar(caminho, { semEntrar, leitura: true, semCache: true }, lerPagina);
  }

  /** O que o usuário de demonstração com esta posição vê na página inicial, depois de entrar. */
  async lerComo(usuario: number): Promise<PaginaLida> {
    return this.visitar('/', { usuario, leitura: true }, lerPagina);
  }

  private async visitar<T>(caminho: string, visita: Visita, usar: Uso<T>): Promise<T> {
    if (!eCaminhoDaAplicacao(caminho)) throw new Error(CAMINHO_INVALIDO);
    const endereco = this.enderecoDe(caminho);
    const resultado = this.fila.then(() => this.noPrazo(() => this.abrir(endereco, visita, usar)));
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
    const endereco = new URL(caminho, this.base);
    if (endereco.origin !== this.base) throw new Error(CAMINHO_INVALIDO);
    return endereco;
  }

  private async noPrazo<T>(visitar: () => Promise<T>): Promise<T> {
    clearTimeout(this.ocioso);
    let prazo: NodeJS.Timeout | undefined;
    try {
      const estouro = new Promise<never>((_, rejeitar) => {
        const segundos = this.opcoes.prazoMs / 1000;
        prazo = setTimeout(() => rejeitar(new Error(`o prazo de ${segundos} s terminou.`)), this.opcoes.prazoMs);
      });
      const resultado = await Promise.race([visitar(), estouro]);
      this.ocioso = setTimeout(() => void this.fechar(), this.opcoes.ociosoMs).unref();
      return resultado;
    } catch (erro) {
      // A próxima começa do zero; e, no estouro, é isto que solta o que ficou esperando.
      void this.fechar();
      // As mensagens do playwright trazem um registro longo depois da primeira linha.
      throw new Error((erro as Error).message.split('\n')[0]);
    } finally {
      clearTimeout(prazo);
    }
  }

  private async abrir<T>(endereco: URL, visita: Visita, usar: Uso<T>): Promise<T> {
    const { semEntrar, usuario } = visita;
    const demonstracao = semEntrar ? undefined : lerDemonstracao(this.opcoes.demonstracao);
    if (usuario !== undefined && !demonstracao) throw new Error(SEM_USUARIO);
    const navegador = await (this.navegador ??= this.opcoes.abrir());
    // A própria tela de entrada só aparece para quem não entrou.
    const semLogin = usuario === undefined && (!demonstracao || endereco.pathname === demonstracao.entrar.caminho);
    if (semLogin || usuario !== undefined) {
      const contexto = await this.novoContexto(navegador);
      try {
        return await this.irPara(await contexto.newPage(), endereco, visita, usar, semLogin ? undefined : demonstracao);
      } finally {
        await contexto.close();
      }
    }

    const jaEntrou = this.comLogin !== undefined;
    const contexto = (this.comLogin ??= await this.novoContexto(navegador));
    const pagina = await contexto.newPage();
    try {
      if (visita.semCache) await semCache(contexto, pagina);
      return await this.irPara(pagina, endereco, visita, usar, demonstracao, jaEntrou);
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

  private async irPara<T>(
    pagina: Page,
    endereco: URL,
    { largura = 'computador', usuario, leitura }: Visita,
    usar: Uso<T>,
    demonstracao?: Demonstracao,
    jaEntrou = false,
  ): Promise<T> {
    let status: number | undefined; // da última navegação, também a que o login ou a própria página fizer
    pagina.on('response', (resposta) => {
      if (resposta.request().isNavigationRequest() && resposta.frame() === pagina.mainFrame()) status = resposta.status();
    });
    await pagina.setViewportSize(TAMANHOS[largura]);
    if (demonstracao && !jaEntrou) await this.entrar(pagina, demonstracao, usuario);
    // Se a tela de entrada é a página inicial, a prova fica na página a que o login levou.
    const jaChegou = usuario !== undefined && demonstracao?.entrar.caminho === endereco.pathname;
    if (!jaChegou) await pagina.goto(endereco.href);

    const pediuLogin = () => demonstracao && new URL(pagina.url()).pathname === demonstracao.entrar.caminho;
    const conferirOrigem = () => {
      if (new URL(pagina.url()).origin !== this.base) throw new Error('a página leva para fora da aplicação.');
    };
    /** Devolve se terminou de carregar. Quem descobre que a sessão se perdeu pode ser a própria página, só aqui. */
    const acomodar = async () => {
      if (pediuLogin()) return true;
      conferirOrigem();
      const prazo = { timeout: leitura ? ACOMODACAO_DA_LEITURA_MS : ACOMODACAO_MS };
      return pagina.waitForLoadState('networkidle', prazo).then(() => true, () => false);
    };
    let acomodou = await acomodar();
    if (demonstracao && jaEntrou && (pediuLogin() || status === 401)) {
      await this.entrar(pagina, demonstracao);
      await pagina.goto(endereco.href);
      acomodou = await acomodar();
    }
    if (pediuLogin()) throw new Error(LOGIN_RECUSADO);
    conferirOrigem();
    return usar(pagina, { status, carregando: !acomodou });
  }

  private async entrar(pagina: Page, { entrar, usuarios }: Demonstracao, posicao = 0): Promise<void> {
    const escolhido = usuarios[posicao];
    if (!escolhido) throw new Error(SEM_USUARIO);
    await pagina.goto(this.enderecoDe(entrar.caminho).href);
    await pagina.fill(entrar.campoUsuario, escolhido.usuario);
    await pagina.fill(entrar.campoSenha, escolhido.senha);
    await pagina.click(entrar.botao);
    await pagina.waitForURL((url) => url.pathname !== entrar.caminho, { timeout: this.opcoes.prazoMs / 2 }).catch(() => {
      throw new Error(LOGIN_RECUSADO);
    });
  }
}

/** A sessão é reaproveitada, mas o que o navegador guardou da versão anterior da aplicação, não. */
async function semCache(contexto: BrowserContext, pagina: Page): Promise<void> {
  const sessao = await contexto.newCDPSession(pagina);
  await sessao.send('Network.enable'); // sem isto, os dois seguintes são aceitos e não valem
  await sessao.send('Network.setCacheDisabled', { cacheDisabled: true });
  await sessao.send('Network.setBypassServiceWorker', { bypass: true });
}

/** A página não é confiável: o que ela devolve é conferido e limitado. */
async function lerPagina(pagina: Page, { status, carregando }: Chegada): Promise<PaginaLida> {
  const { texto, vazia, sobreposicao } = ((await pagina.evaluate(LEITURA)) ?? {}) as Record<string, unknown>;
  return {
    ...(status !== undefined && { status }),
    texto: typeof texto === 'string' ? texto.slice(0, LIMITE_DO_TEXTO) : '',
    vazia: vazia === true,
    ...(typeof sobreposicao === 'string' && { sobreposicao: sobreposicao.slice(0, 100) }),
    ...(carregando && { carregando }),
  };
}

const CAMINHO_INVALIDO = 'O caminho precisa ser da aplicação, começar com uma única barra e não ter espaços.';
const LOGIN_RECUSADO = 'o login de demonstração não foi aceito.';
const SEM_USUARIO = 'não há usuário de demonstração.';

/** Lido a cada uso: o arquivo pode chegar depois de o serviço começar. */
export function lerDemonstracao(caminho: string): Demonstracao | undefined {
  if (!existsSync(caminho)) return undefined;
  try {
    return JSON.parse(readFileSync(caminho, 'utf8')) as Demonstracao;
  } catch {
    throw new Error('os dados do usuário de demonstração estão ilegíveis.');
  }
}
