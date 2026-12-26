import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { eObjeto } from './json.ts';
import { LinhasNumeradas } from './linhas-numeradas.ts';
import type { ConteudoDoPonto, OperacaoDePonto, PontoParaAgente, PontosDoPedido, SituacaoDoPonto, TelaDaMudanca } from './protocolo.ts';
import { eCaminhoDaAplicacao } from './rotas.ts';
import { criarFiltro } from './segredos.ts';

/** Em caracteres, menos `pontos`, `telas` e `mudancasComImagem`, que são quantidades, e `bytesDaImagem`. */
export const LIMITES_DOS_PONTOS = {
  pontos: 50, titulo: 120, descricao: 4000, frase: 1000, tela: 300, simulado: 500,
  resumo: 200, pedido: 1000, // de uma mudança; o que passa é cortado
  telas: 3, bytesDaImagem: 5 * 1024 * 1024, mudancasComImagem: 200,
} as const;

export interface PedidoDaSala { texto: string; autor?: string } // `autor`: se não foi quem abriu a sala
export type NovoPonto = Omit<ConteudoDoPonto, 'fraseDe'>;
export type AlteracaoDoPonto = Partial<Omit<NovoPonto, 'reve'>>;

type Operacao<T extends OperacaoDePonto['tipo']> = Extract<OperacaoDePonto, { tipo: T }>;
export interface Mudanca extends Omit<Operacao<'mudanca'>, 'n' | 'tipo'> { desfeita: boolean }
export interface PontoAfetado { ponto: PontoParaAgente; restam: number[] } // as mudanças dele que ainda valem

export interface OpcoesDosPontos {
  pasta: string;
  pedidos: () => readonly PedidoDaSala[]; // os desta sala, do mais antigo ao mais novo
  segredos: string[]; // nenhum pode aparecer num ponto
  avisar: () => void; // há operação nova
}

const SITUACOES: Record<SituacaoDoPonto, true> = { rascunho: true, 'na-fila': true, enviado: true, impossivel: true };
const PORQUE_NAO_MUDA: Record<Exclude<SituacaoDoPonto, 'rascunho'>, string> = {
  'na-fila': 'já está na fila para a equipe. Só o cliente pode cancelar o envio, em "Revisar e enviar".',
  enviado: 'já foi enviado. Para mudar de ideia, registre outro, com o número deste em `reve`.',
  impossivel: 'não pôde ser enviado, e a equipe precisa olhar.',
};

/** As mudanças e os pontos definidos nesta sala, em pontos.jsonl, até a plataforma buscar. Quem guarda a lista é ela. */
export class Pontos {
  private readonly opcoes: OpcoesDosPontos;
  private readonly linhas: LinhasNumeradas<OperacaoDePonto>;
  private readonly limpar: (texto: string) => string;
  // A lista que veio com o pedido, e a última operação de antes dela, que só se sabe quando o arquivo puder ser lido.
  private recebida: PontosDoPedido & { depoisDe?: number } = { lista: [], proximo: 1, depoisDe: 0 };

  constructor(opcoes: OpcoesDosPontos) {
    this.opcoes = opcoes;
    this.limpar = criarFiltro(opcoes.segredos);
    this.linhas = new LinhasNumeradas(join(opcoes.pasta, 'pontos.jsonl'), eOperacao);
    try {
      mkdirSync(opcoes.pasta, { recursive: true });
      this.linhas.ler();
    } catch (erro) {
      console.error(`Os pontos anteriores não puderam ser lidos: ${(erro as Error).message}`);
    }
  }

  /** Como os que vêm até `desde`, lança se o arquivo não puder ser lido. */
  get lista(): PontoParaAgente[] {
    return aplicar(this.recebida.lista, this.desdeARecebida());
  }

  get mudancas(): Mudanca[] {
    const mudancas: Mudanca[] = [];
    for (const operacao of this.linhas.ler()) {
      if (operacao.tipo === 'mudanca') {
        const { n: _n, tipo: _tipo, ...mudanca } = operacao;
        mudancas.push({ ...mudanca, desfeita: false });
      } else if (operacao.tipo === 'desfeita') {
        for (const mudanca of mudancas) if (mudanca.commit === operacao.commit) mudanca.desfeita = true;
      }
    }
    return mudancas;
  }

  /** As que valem e não estão em ponto nenhum. As de um ponto removido não entram: o cliente já decidiu sobre elas. */
  get foraDaLista(): Mudanca[] {
    const comRemovidos = aplicar([], this.linhas.ler().filter(({ tipo }) => tipo !== 'remover'));
    const ligadas = new Set([...this.lista, ...comRemovidos].flatMap(({ mudancas }) => mudancas));
    return this.mudancas.filter(({ numero, desfeita }) => !desfeita && !ligadas.has(numero));
  }

  get proximaMudanca(): number {
    return Math.max(0, ...this.mudancas.map(({ numero }) => numero)) + 1;
  }

  desde(n: number): OperacaoDePonto[] {
    return this.linhas.desde(n);
  }

  /** O pedido que está em andamento, ou o último. */
  get pedido(): PedidoDaSala | undefined {
    return this.opcoes.pedidos().at(-1);
  }

  /** O que o cliente fez na tela vale no lugar do que se sabia aqui. */
  receber({ lista, proximo }: PontosDoPedido): void {
    this.recebida = { lista, proximo };
    try {
      this.desdeARecebida();
    } catch {
      // Sem ler o arquivo, também não se grava nele: a posição fica para quando der.
    }
  }

  /** Devolve o número dela. Lança se não puder ser gravada. */
  publicada({ commit, resumo, pedido, pedidoDe, telas }: Omit<Mudanca, 'numero' | 'desfeita'>): number {
    const numero = this.proximaMudanca;
    this.acrescentar({
      tipo: 'mudanca', numero, commit,
      resumo: cortar(emUmaLinha(this.limpar(resumo)), LIMITES_DOS_PONTOS.resumo) || 'Alteração sem resumo',
      pedido: cortar(this.limpar(pedido).trim(), LIMITES_DOS_PONTOS.pedido),
      ...(pedidoDe && { pedidoDe }),
      telas,
    });
    return numero;
  }

  /** Lança se não puder ser gravada. */
  desfeita(commit: string): PontoAfetado[] {
    this.acrescentar({ tipo: 'desfeita', commit });
    const { mudancas } = this;
    const saiu = new Set(mudancas.filter((mudanca) => mudanca.commit === commit).map(({ numero }) => numero));
    const valem = new Set(mudancas.filter((mudanca) => !mudanca.desfeita).map(({ numero }) => numero));
    return this.lista.filter((ponto) => ponto.mudancas.some((numero) => saiu.has(numero)))
      .map((ponto) => ({ ponto, restam: ponto.mudancas.filter((numero) => valem.has(numero)) }));
  }

  /** Devolve o número dele. Os três lançam se o que veio não servir, com o motivo para o agente, ou se não puder ser gravado. */
  registrar({ titulo, descricao, frase, mudancas, tela, simulado, reve }: NovoPonto): number {
    const { lista } = this;
    if (lista.length >= LIMITES_DOS_PONTOS.pontos) {
      throw new Error(`A sala já tem ${LIMITES_DOS_PONTOS.pontos} pontos, que é o máximo. Junte assuntos parecidos com \`alterar_ponto\`.`);
    }
    if (reve !== undefined && !['na-fila', 'enviado'].includes(lista.find(({ numero }) => numero === reve)?.situacao ?? '')) {
      throw new Error(`O ponto ${reve} não foi enviado: só se revê um ponto enviado ou na fila. Se ele estiver na lista, altere-o.`);
    }
    const { fraseDe, tela: caminho, simulado: parte, ...obrigatorios } = this.conferir({ titulo, descricao, frase, mudancas, tela, simulado });
    const conteudo = {
      ...obrigatorios, ...(fraseDe && { fraseDe }), ...(caminho && { tela: caminho }), ...(parte && { simulado: parte }), ...(reve !== undefined && { reve }),
    } as ConteudoDoPonto;
    const numero = Math.max(
      this.recebida.proximo - 1, ...lista.map((ponto) => ponto.numero), ...this.linhas.ler().map((o) => (o.tipo === 'registrar' ? o.numero : 0)),
    ) + 1;
    this.acrescentar({ tipo: 'registrar', numero, conteudo });
    return numero;
  }

  /** Só muda o que vier. Um texto opcional vazio apaga o que havia. */
  alterar(numero: number, alteracao: AlteracaoDoPonto): void {
    this.exigirRascunho(numero);
    const conteudo = this.conferir(alteracao);
    if (Object.keys(conteudo).length === 0) throw new Error('Diga o que muda no ponto.');
    this.acrescentar({ tipo: 'alterar', numero, conteudo });
  }

  remover(numero: number): void {
    this.exigirRascunho(numero);
    this.acrescentar({ tipo: 'remover', numero });
  }

  private acrescentar(operacao: Parameters<LinhasNumeradas<OperacaoDePonto>['acrescentar']>[0]): void {
    this.linhas.acrescentar(operacao);
    this.opcoes.avisar();
  }

  private desdeARecebida(): OperacaoDePonto[] {
    const operacoes = this.linhas.ler();
    const depoisDe = (this.recebida.depoisDe ??= operacoes.at(-1)?.n ?? 0);
    return operacoes.filter(({ n }) => n > depoisDe);
  }

  private exigirRascunho(numero: number): void {
    const ponto = this.lista.find((item) => item.numero === numero);
    if (!ponto) throw new Error(`Não há o ponto ${numero} na lista. Confira com \`ver_pontos\`.`);
    if (ponto.situacao !== 'rascunho') throw new Error(`O ponto ${numero} ${PORQUE_NAO_MUDA[ponto.situacao]}`);
  }

  /** O que veio, como será guardado. */
  private conferir({ titulo, descricao, frase, mudancas, tela, simulado }: AlteracaoDoPonto): Partial<Omit<ConteudoDoPonto, 'reve'>> {
    return {
      ...(titulo !== undefined && { titulo: this.texto('O título', emUmaLinha(titulo), LIMITES_DOS_PONTOS.titulo) }),
      ...(descricao !== undefined && { descricao: this.texto('A descrição', descricao, LIMITES_DOS_PONTOS.descricao) }),
      ...(frase !== undefined && this.acharFrase(frase)),
      ...(mudancas !== undefined && { mudancas: this.conferirMudancas(mudancas) }),
      ...(tela !== undefined && { tela: tela.trim() && this.conferirTela(tela) }),
      ...(simulado !== undefined && { simulado: simulado.trim() && this.texto('O que foi simulado', simulado, LIMITES_DOS_PONTOS.simulado) }),
    };
  }

  /** Também para as telas de uma publicação. Devolve o caminho sem os espaços das pontas. */
  conferirTela(tela: string): string {
    const caminho = this.texto('O caminho da tela', tela, LIMITES_DOS_PONTOS.tela);
    if (!eCaminhoDaAplicacao(caminho)) throw new Error('O caminho da tela precisa começar com uma única barra, como /clientes, e não ter espaços.');
    return caminho;
  }

  private texto(qual: string, valor: string, limite: number): string {
    const texto = valor.normalize('NFC').trim(); // como a plataforma mede
    if (!texto) throw new Error(`${qual} não pode ficar sem texto.`);
    if (texto.length > limite) throw new Error(`${qual} tem ${texto.length} caracteres, e o máximo é ${limite}. Resuma e tente de novo.`);
    if (this.limpar(texto) !== texto) throw new Error(`${qual} traz o valor de um segredo de teste, que não pode sair da sala.`);
    return texto;
  }

  private conferirMudancas(numeros: number[]): number[] {
    const conhecidas = new Map(this.mudancas.map((mudanca) => [mudanca.numero, mudanca]));
    for (const numero of numeros) {
      const mudanca = conhecidas.get(numero);
      if (!mudanca) throw new Error(`A mudança ${numero} não existe. Os números são os que \`publicar\` devolve; \`ver_pontos\` também os mostra.`);
      if (mudanca.desfeita) throw new Error(`A mudança ${numero} foi desfeita, e não pode ser ligada a um ponto.`);
    }
    return [...new Set(numeros)].sort((a, b) => a - b);
  }

  /** Como foi escrita. `fraseDe` vazio apaga, ao alterar, o nome de quem escreveu a anterior. */
  private acharFrase(frase: string): Pick<ConteudoDoPonto, 'frase' | 'fraseDe'> {
    const procurada = comparavel(frase).texto.trim();
    if (!procurada) throw new Error('A frase não pode ficar vazia.');
    const pedidos = this.opcoes.pedidos().toReversed();
    // Se os dois a escreveram, ela é de quem abriu a sala.
    for (const { texto, autor = '' } of [...pedidos.filter((pedido) => !pedido.autor), ...pedidos.filter((pedido) => pedido.autor)]) {
      const achada = trechoDe(texto, procurada);
      if (achada !== undefined) return { frase: this.texto('A frase', achada, LIMITES_DOS_PONTOS.frase), fraseDe: autor };
    }
    throw new Error('A frase precisa ser um trecho do que o cliente escreveu.');
  }
}

function aplicar(lista: PontoParaAgente[], operacoes: OperacaoDePonto[]): PontoParaAgente[] {
  const pontos = new Map(lista.map((ponto) => [ponto.numero, ponto]));
  for (const operacao of operacoes) {
    if (operacao.tipo === 'registrar') pontos.set(operacao.numero, { ...operacao.conteudo, numero: operacao.numero, situacao: 'rascunho' });
    else if (operacao.tipo === 'remover') pontos.delete(operacao.numero);
    else if (operacao.tipo === 'alterar') {
      const ponto = pontos.get(operacao.numero);
      if (!ponto) continue;
      const novo = { ...ponto, ...operacao.conteudo };
      for (const campo of ['tela', 'simulado', 'fraseDe'] as const) if (!novo[campo]) delete novo[campo];
      pontos.set(operacao.numero, novo);
    }
  }
  return [...pontos.values()];
}

/** O texto em minúsculas, com um espaço no lugar de cada sequência deles, e de onde veio cada caractere. */
function comparavel(original: string): { texto: string; posicoes: number[] } {
  let texto = '';
  const posicoes: number[] = [];
  let posicao = 0;
  for (const caractere of original.normalize('NFC')) {
    const novo = /\s/.test(caractere) ? (texto.endsWith(' ') ? '' : ' ') : caractere.toLowerCase();
    texto += novo;
    for (let i = 0; i < novo.length; i++) posicoes.push(posicao);
    posicao += caractere.length;
  }
  return { texto, posicoes };
}

function trechoDe(original: string, procurada: string): string | undefined {
  const { texto, posicoes } = comparavel(original);
  const inicio = texto.indexOf(procurada);
  if (inicio < 0) return undefined;
  const depois = inicio + procurada.length;
  return original.normalize('NFC').slice(posicoes[inicio], posicoes[depois]);
}

const emUmaLinha = (texto: string) => texto.replace(/[\s\p{Cc}]+/gu, ' ').trim();

/** Sem deixar metade de um caractere no fim. */
function cortar(texto: string, limite: number): string {
  return texto.normalize('NFC').slice(0, limite).replace(/[\ud800-\udbff]$/, '');
}

const eNumero = (valor: unknown): valor is number => Number.isSafeInteger(valor) && (valor as number) > 0;
const eTexto = (valor: unknown): valor is string => typeof valor === 'string';
const eOpcional = (serve: (valor: unknown) => boolean) => (valor: unknown) => valor === undefined || serve(valor);

const CAMPOS_DO_PONTO: Record<keyof ConteudoDoPonto, (valor: unknown) => boolean> = {
  titulo: eTexto, descricao: eTexto, frase: eTexto, mudancas: (valor) => Array.isArray(valor) && valor.every(eNumero),
  fraseDe: eOpcional(eTexto), tela: eOpcional(eTexto), simulado: eOpcional(eTexto), reve: eOpcional(eNumero),
};

function eConteudo(valor: unknown, parcial = false): valor is ConteudoDoPonto {
  return eObjeto(valor) && Object.entries(CAMPOS_DO_PONTO).every(([campo, serve]) => (parcial && valor[campo] === undefined) || serve(valor[campo]));
}

function eOperacao(operacao: OperacaoDePonto): boolean {
  if (operacao.tipo === 'desfeita') return eTexto(operacao.commit);
  if (!eNumero(operacao.numero)) return false;
  switch (operacao.tipo) {
    case 'mudanca':
      return [operacao.commit, operacao.resumo, operacao.pedido].every(eTexto) && eOpcional(eTexto)(operacao.pedidoDe)
        && Array.isArray(operacao.telas) && operacao.telas.every(eTela);
    case 'registrar': return eConteudo(operacao.conteudo);
    case 'alterar': return eConteudo(operacao.conteudo, true);
    case 'remover': return true;
    default: return false;
  }
}

const eTela = (tela: unknown): tela is TelaDaMudanca =>
  eObjeto(tela) && eTexto(tela.caminho) && (tela.largura === 'computador' || tela.largura === 'celular')
  && typeof tela.antes === 'boolean' && typeof tela.depois === 'boolean';

/** `undefined` se não tiver a forma certa. */
export function lerPontosDoPedido(valor: unknown): PontosDoPedido | undefined {
  if (!eObjeto(valor) || !eNumero(valor.proximo) || !Array.isArray(valor.lista)) return undefined;
  const serve = valor.lista.every((ponto: unknown) =>
    eObjeto(ponto) && eNumero(ponto.numero) && eTexto(ponto.situacao) && Object.hasOwn(SITUACOES, ponto.situacao) && eConteudo(ponto));
  return serve ? { lista: valor.lista as PontoParaAgente[], proximo: valor.proximo } : undefined;
}
