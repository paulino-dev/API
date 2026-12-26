import { readFileSync } from 'node:fs';
import { expect, vi } from 'vitest';

type Ouvinte = (evento: Record<string, unknown>) => unknown;

/** O bastante de um elemento, documento ou janela para os módulos de `public/` rodarem sem navegador. */
export class NoFalso {
  [campo: string]: any;
  readonly ouvintes = new Map<string, Set<Ouvinte>>();
  readonly filhos: NoFalso[] = [];
  readonly atributos = new Map<string, string>();
  dataset: Record<string, string> = {};
  textContent = '';
  hidden = false;
  disabled = false;
  open = false;
  constructor(readonly nome = '', campos: Record<string, unknown> = {}) { Object.assign(this, campos); }

  addEventListener(tipo: string, ouvinte: Ouvinte) {
    if (!this.ouvintes.has(tipo)) this.ouvintes.set(tipo, new Set());
    this.ouvintes.get(tipo)!.add(ouvinte);
  }
  /** Como se viesse do aparelho, a não ser que se diga outra coisa. */
  emitir(tipo: string, campos: Record<string, unknown> = {}) {
    for (const ouvinte of this.ouvintes.get(tipo) ?? []) {
      ouvinte({ type: tipo, target: this, isTrusted: true, preventDefault() {}, composedPath: () => [this], ...campos });
    }
  }
  append(...nos: (NoFalso | string)[]) {
    for (const no of nos) {
      if (typeof no === 'string') this.textContent += no;
      if (!(no instanceof NoFalso)) continue;
      if (no.pai) no.remove(); // como no navegador, muda de lugar
      no.pai = this;
      this.filhos.push(no);
    }
  }
  insertBefore(no: NoFalso, antes: NoFalso | null) {
    if (no.pai) no.remove();
    no.pai = this;
    this.filhos.splice(antes ? this.filhos.indexOf(antes) : this.filhos.length, 0, no);
  }
  get children() { return this.filhos; }
  get isConnected(): boolean { return this.pai ? this.pai.isConnected : 'id' in this || this.nome === 'body'; }
  remove() {
    this.pai?.filhos.splice(this.pai.filhos.indexOf(this), 1);
    this.pai = undefined;
    const documento = globalThis.document as unknown as NoFalso | undefined;
    if (documento?.activeElement === this) documento.activeElement = documento.body; // como no navegador
  }
  replaceChildren(...nos: (NoFalso | string)[]) {
    for (const no of [...this.filhos]) no.remove();
    this.textContent = '';
    this.append(...nos);
  }
  querySelector(nome: string): NoFalso | null { return this.filhos.find((no) => no.nome === nome) ?? null; }
  contains(no?: NoFalso | null): boolean { return no === this || (no?.pai ? this.contains(no.pai) : false); }
  setAttribute(nome: string, valor: string) { this.atributos.set(nome, valor); }
  removeAttribute(nome: string) {
    this.atributos.delete(nome);
    if (nome === 'href') delete this.href;
  }
  hasAttribute(nome: string) { return this.atributos.has(nome); }
  focus() { (globalThis.document as unknown as NoFalso).activeElement = this; }
  blur() {
    const documento = globalThis.document as unknown as NoFalso;
    if (documento.activeElement === this) documento.activeElement = documento.body;
  }
  select() {}
  close() {
    if (!this.open) return;
    this.open = false;
    this.emitir('close');
  }
  showModal() { this.open = true; }
}

/** `texto`: o corpo tal como vem, para o que não é da plataforma, como as páginas do túnel. */
type Resposta = { status?: number; dados?: unknown; texto?: string };

/** Os globais do navegador, com os elementos que têm id em `html`. `responder` faz o papel da plataforma. `guardados`: o que há no `sessionStorage`; `null` se o navegador o recusa. */
export function montarPagina(html: string, responder: (caminho: string, metodo: string) => Resposta, search = '', guardados: Map<string, string> | null = new Map()) {
  const elementos = new Map([...html.matchAll(/<(\w+)[^>]*\sid="([^"]+)"/g)].map(([, nome, id]) => [id!, new NoFalso(nome, { id })]));
  const principal = new NoFalso('main');
  const documento = new NoFalso('document', {
    body: new NoFalso('body'), documentElement: new NoFalso('html'),
    querySelectorAll: (seletor: string) => (seletor === '[id]' ? [...elementos.values()] : []),
    querySelector: () => principal,
    getElementById: (id: string) => elementos.get(id) ?? null,
    createElement: (nome: string) => new NoFalso(nome),
  });
  documento.activeElement = documento.body;
  const janela = new NoFalso('window');
  janela.parent = janela;
  const local = { origin: 'http://sala.invalid', pathname: '/', search, reload: vi.fn(), replace: vi.fn(), assign: vi.fn() };
  const pedidos: string[] = [];
  const corpos: any[] = []; // o de cada pedido
  vi.stubGlobal('window', janela);
  vi.stubGlobal('document', documento);
  vi.stubGlobal('location', local);
  const armazenamento = () => guardados ?? expect.unreachable('o navegador recusa');
  vi.stubGlobal('sessionStorage', {
    getItem: (chave: string) => armazenamento().get(chave) ?? null, setItem: (chave: string, valor: string) => armazenamento().set(chave, valor),
    removeItem: (chave: string) => armazenamento().delete(chave),
  });
  const mudarEndereco = () => vi.fn((_estado: unknown, _titulo: string, endereco: string) => (local.search = endereco.replace(/^[^?]*/, '')));
  vi.stubGlobal('history', { pushState: mudarEndereco(), replaceState: mudarEndereco() });
  vi.stubGlobal('fetch', async (endereco: string, { method = 'GET', body }: { method?: string; body?: string } = {}) => {
    const caminho = endereco.replace(`${local.origin}/_plataforma/api/`, '');
    pedidos.push(`${method} ${caminho}`);
    corpos.push(body === undefined ? undefined : JSON.parse(body));
    const { status = 200, dados = null, texto = status === 204 ? '' : JSON.stringify(dados) } = responder(caminho, method);
    return new Response(status === 204 ? null : texto, { status });
  });
  return {
    janela, documento, local, pedidos, corpos, guardados: guardados ?? new Map<string, string>(),
    elemento: (id: string) => elementos.get(id)!,
    usos: () => pedidos.filter((pedido) => pedido.startsWith('POST sala/uso')),
  };
}

export const lerPublico = (arquivo: string) => readFileSync(new URL(`../../public/${arquivo}`, import.meta.url), 'utf8');
