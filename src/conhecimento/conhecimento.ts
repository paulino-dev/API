import type { Anotacao, AnotacaoDeProduto, AnotacaoTecnica, Tecnologia } from '../../agente/src/protocolo.ts';
import type { Banco } from '../banco/banco.js';
import { eObjeto } from '../json.js';
import type { Projetos } from '../projetos/projetos.js';
import { emNfc, eNumero, motivoDaRecusa } from './filtro.js';
import { criarCitador } from './nomes.js';
import { lerTecnologia, medidorDe, type Proximidade } from './proximidade.js';

export type { Anotacao, AnotacaoDeProduto, AnotacaoTecnica, Tecnologia };
export interface Origem { projetoId: string; salaId?: string; preparoId?: string; branch: string; commit: string } // de uma sala ou de um preparo

export interface GuardadaDeProduto extends AnotacaoDeProduto { branch: string; commit: string; atualizadaEm: Date }
/** A de outro projeto vem sem nada que diga de qual: nem branch e commit, que só a própria tem. */
export interface GuardadaTecnica extends AnotacaoTecnica {
  deOutroProjeto: boolean;
  proximidade: Proximidade;
  branch?: string;
  commit?: string;
  atualizadaEm: Date;
}

type ConteudoDeProduto = Pick<AnotacaoDeProduto, 'texto'>;
type ConteudoTecnico = Pick<AnotacaoTecnica, 'tecnologias' | 'funcionou' | 'naoFuncionou'>;
type Conteudo = ConteudoDeProduto | ConteudoTecnico; // o que muda numa anotação; o assunto e o tipo dizem qual é ela
type Proposta<C> = C & Omit<Origem, 'projetoId'> & { em: string };

/** O que o administrador vê. `revisao` volta com a decisão dele, para não valer sobre o que ele não leu. */
interface ParaAdmin<C> extends Omit<Origem, 'projetoId'> {
  id: string;
  projetoId: string;
  projetoNome: string;
  assunto: string;
  atualizadaEm: Date;
  corrigida: boolean;
  revisao: number;
  proposta?: Proposta<C>;
}
/** O que faz uma retida voltar aos outros projetos. */
export type Saida = 'apagar' | 'corrigir' | 'liberar' | 'corrigir-e-liberar';
export type DeProdutoParaAdmin = ParaAdmin<ConteudoDeProduto> & ConteudoDeProduto;
export type TecnicaParaAdmin = ParaAdmin<ConteudoTecnico> & ConteudoTecnico & {
  tipo: AnotacaoTecnica['tipo'];
  nosOutros: 'nada' | 'atual' | 'anterior' | 'retida'; // retida: a liberada cita o projeto, que mudou de nome, e não vai a ninguém
  liberada?: ConteudoTecnico;         // só quando não é a atual
  saida?: Saida;                      // só na retida
};
/** A tecnologia só filtra a lista técnica. `produtos` e `tecnicas`: quantas de cada trazer, do começo. */
export interface Filtro { projetoId?: string; tecnologia?: string; produtos?: number; tecnicas?: number }
export interface ListaDoConhecimento {
  produto: DeProdutoParaAdmin[];
  tecnico: TecnicaParaAdmin[];
  haMais: { produto: boolean; tecnico: boolean };
  noLimite: { produto: string[]; tecnico: string[] }; // os nomes dos projetos em que não cabe mais nenhuma
  maximo: number;
  tecnologias: string[];              // de todas, para escolher o filtro
}

/** Algo que o administrador precisa saber; a mensagem pode ir para a tela. */
export class ErroDeConhecimento extends Error {
  constructor(mensagem: string, readonly status: 400 | 404 | 409 = 400) {
    super(mensagem);
  }
}

type Sobre = Anotacao['sobre'];
interface Linha {
  id: string;
  projeto_id: string;
  projeto_nome: string;               // este e o seguinte, só com DO_PROJETO
  projeto_repositorio: string;
  assunto: string;
  sala_id: string | null;
  preparo_id: string | null;
  branch: string;
  commit: string;
  atualizada_em: Date;
  corrigida: boolean;
  proposta: { conteudo: Conteudo; origem: Omit<Origem, 'projetoId'>; em: string } | null;
  revisao: number;
  texto: string;                      // só na de produto; os seguintes, só na técnica
  tipo: AnotacaoTecnica['tipo'];
  tecnologias: Tecnologia[];
  funcionou: string;
  nao_funcionou: string | null;
  liberada?: { conteudo: ConteudoTecnico; em: string } | null;
}

const TABELAS: Record<Sobre, string> = { produto: 'conhecimento_do_produto', tecnico: 'conhecimento_tecnico' };
const CAMPOS: Record<Sobre, string[]> = { produto: ['texto'], tecnico: ['tecnologias', 'funcionou', 'naoFuncionou'] };
const DO_PROJETO = 'projetos.nome AS projeto_nome, projetos.repositorio AS projeto_repositorio';
// Com mais do que isto, boa parte já não apareceria nem pelo assunto numa entrega à sala, que mostra até 12.000 caracteres deles.
/** `semLugar`: o projeto está no máximo, e escrever de outro jeito não adianta. */
export interface Recusada { n: number; motivo: string; semLugar?: true }

const MAXIMO_POR_PROJETO = 200; // em cada tabela
const QUANTAS_POR_VEZ = 50; // na lista do administrador
const FORMATO_DO_ID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;

/** O que os agentes aprenderam: sobre o produto, só para o próprio projeto; sobre as tecnologias, também para os outros. */
export class Conhecimento {
  constructor(private readonly banco: Banco, private readonly projetos: Pick<Projetos, 'comSegredos'>) {}

  /**
   * Grava as que ainda não chegaram desta origem. A malformada ou a que o filtro recusa não impede as outras, e também não
   * volta. Só lança se a origem não existir ou o banco falhar: nesse caso, nada foi gravado, e a entrega pode ser repetida.
   */
  async receber(origem: Origem, anotacoes: Anotacao[]): Promise<{ recusadas: Recusada[] }> {
    const numeroDe = (anotacao: unknown) => (eObjeto(anotacao) && eNumero(anotacao.n) ? anotacao.n : 0);
    const naOrdem = [...anotacoes].sort((a, b) => numeroDe(a) - numeroDe(b));
    return this.banco.transacao(async (banco) => {
      // Uma entrega por projeto de cada vez: a mesma, repetida ao mesmo tempo, já encontra o cursor adiante.
      await banco.consultar('SELECT 1 FROM projetos WHERE id = $1 FOR NO KEY UPDATE', [origem.projetoId]);
      const contexto = await this.projetos.comSegredos(origem.projetoId, banco);
      const inicio = await lerCursor(banco, origem);
      let ultima = inicio;
      const recusadas: Recusada[] = [];
      for (const anotacao of naOrdem) {
        const n = numeroDe(anotacao);
        if (n > 0 && n <= ultima) continue;
        const motivo = motivoDaRecusa(anotacao, contexto);
        const semLugar = motivo ? undefined : await gravar(banco, origem, anotacao);
        if (motivo) recusadas.push({ n, motivo });
        else if (semLugar) recusadas.push({ n, motivo: semLugar, semLugar: true });
        ultima = Math.max(ultima, n);
      }
      if (ultima > inicio) await gravarCursor(banco, origem, ultima);
      return { recusadas };
    });
  }

  /** Os projetos com alguma anotação de produto. */
  async comProduto(): Promise<Set<string>> {
    const linhas = await this.banco.consultar<{ id: string }>('SELECT DISTINCT projeto_id AS id FROM conhecimento_do_produto');
    return new Set(linhas.map(({ id }) => id));
  }

  async doProduto(projetoId: string): Promise<GuardadaDeProduto[]> {
    const linhas = await this.banco.consultar<Linha>(
      'SELECT * FROM conhecimento_do_produto WHERE projeto_id = $1 ORDER BY atualizada_em DESC, id', [projetoId],
    );
    return linhas.map(({ assunto, texto, branch, commit, atualizada_em: atualizadaEm }) => ({ assunto, texto, branch, commit, atualizadaEm }));
  }

  /**
   * As próprias, como estão, e a versão liberada das dos outros, menos a que cita o projeto dela: ele pode ter mudado de
   * nome depois. Primeiro as de tecnologias mais próximas das dadas.
   */
  async tecnicoPara(projetoId: string, tecnologias: Tecnologia[]): Promise<GuardadaTecnica[]> {
    const linhas = await this.banco.consultar<Linha>(
      `SELECT guardada.*, ${DO_PROJETO} FROM conhecimento_tecnico AS guardada JOIN projetos ON projetos.id = projeto_id
       WHERE projeto_id = $1 OR liberada IS NOT NULL ORDER BY atualizada_em DESC, guardada.id`, [projetoId],
    );
    const medir = medidorDe(tecnologias);
    const citadorDa = guardarCitadores();
    return linhas
      .filter((linha) => linha.projeto_id === projetoId || !citaOProjeto(linha, linha.liberada!.conteudo, citadorDa(linha)))
      .map((linha) => {
        const { tipo, assunto, branch, commit } = linha;
        const propria = linha.projeto_id === projetoId;
        const conteudo = propria ? conteudoTecnico(linha) : linha.liberada!.conteudo;
        const { proximidade, ...medida } = medir(conteudo.tecnologias);
        const guardada: GuardadaTecnica = {
          tipo, assunto, ...conteudo, deOutroProjeto: !propria, proximidade,
          ...(propria && { branch, commit }), atualizadaEm: propria ? linha.atualizada_em : new Date(linha.liberada!.em),
        };
        return { guardada, ...medida };
      })
      .sort((a, b) => b.iguais - a.iguais || b.parecidas - a.parecidas || Number(a.guardada.deOutroProjeto) - Number(b.guardada.deOutroProjeto))
      .map(({ guardada }) => guardada);
  }

  async listar({ projetoId, tecnologia, produtos = QUANTAS_POR_VEZ, tecnicas = QUANTAS_POR_VEZ }: Filtro = {}): Promise<ListaDoConhecimento> {
    const ler = (sobre: Sobre, colunas: string, filtro = '', parametros: unknown[] = []) => this.banco.consultar<Linha>(
      `SELECT ${colunas} FROM ${TABELAS[sobre]} AS guardada JOIN projetos ON projetos.id = projeto_id ${filtro}`, parametros,
    );
    const ORDEM = 'ORDER BY lower(projetos.nome), projeto_id, lower(assunto), guardada.id';
    const TUDO = `guardada.*, ${DO_PROJETO}`;
    const cheios = (sobre: Sobre) => ler(
      sobre, 'projetos.nome AS projeto_nome',
      'WHERE $1::text IS NULL OR projeto_id = $1 GROUP BY projetos.id HAVING count(*) >= $2 ORDER BY lower(projetos.nome), projetos.id',
      [projetoId ?? null, MAXIMO_POR_PROJETO],
    );
    const [produto, resumos, cheiosDeProduto, cheiosDeTecnico] = await Promise.all([
      ler('produto', TUDO, `WHERE $1::text IS NULL OR projeto_id = $1 ${ORDEM} LIMIT $2`, [projetoId ?? null, produtos + 1]),
      ler('tecnico', 'guardada.id, projeto_id, guardada.tecnologias', ORDEM), // sem os textos, para comparar as tecnologias aqui
      cheios('produto'), cheios('tecnico'),
    ]);
    const nomes = new Map<string, string>(); // um para cada tecnologia, como a primeira anotação a escreveu
    for (const { nome } of resumos.flatMap(({ tecnologias }) => tecnologias)) {
      const { chave } = lerTecnologia({ nome });
      if (!nomes.has(chave)) nomes.set(chave, nome);
    }
    const procurada = tecnologia && lerTecnologia({ nome: tecnologia }).chave;
    const escolhidas = resumos.filter((linha) => (!projetoId || linha.projeto_id === projetoId)
      && (!procurada || linha.tecnologias.some(({ nome }) => lerTecnologia({ nome }).chave === procurada)));
    const tecnico = await ler('tecnico', TUDO, `WHERE guardada.id = ANY($1) ${ORDEM}`, [escolhidas.slice(0, tecnicas).map(({ id }) => id)]);
    const citadorDa = guardarCitadores();
    const nomesDos = (linhas: Linha[]) => linhas.map(({ projeto_nome: nome }) => nome);
    return {
      produto: produto.slice(0, produtos).map((linha) => ({ ...paraAdmin<ConteudoDeProduto>(linha), texto: linha.texto })),
      tecnico: tecnico.map((linha) => {
        const saida = saidaDa(linha, citadorDa(linha));
        const nosOutros = !linha.liberada ? 'nada' : saida ? 'retida' : estaLiberada(linha) ? 'atual' : 'anterior';
        return {
          ...paraAdmin<ConteudoTecnico>(linha), tipo: linha.tipo, ...conteudoTecnico(linha), nosOutros, ...(saida && { saida }),
          ...(linha.liberada && !estaLiberada(linha) && { liberada: linha.liberada.conteudo }),
        };
      }),
      haMais: { produto: produto.length > produtos, tecnico: escolhidas.length > tecnicas },
      noLimite: { produto: nomesDos(cheiosDeProduto), tecnico: nomesDos(cheiosDeTecnico) },
      maximo: MAXIMO_POR_PROJETO,
      tecnologias: [...nomes.values()].sort((a, b) => a.localeCompare(b, 'pt-BR')),
    };
  }

  /**
   * Muda só o que foi informado, e nunca o assunto nem o tipo: com outro, a próxima do agente traria a antiga de volta. Se os
   * outros projetos recebiam a versão corrigida, passam a receber a correção.
   */
  async corrigir(id: string, dados: Partial<ConteudoDeProduto & ConteudoTecnico>, revisao?: number): Promise<void> {
    await this.decidir(id, revisao, (linha, sobre, recusar) => {
      const novos = CAMPOS[sobre].filter((campo) => (dados as Record<string, unknown>)[campo] !== undefined);
      if (novos.length === 0) throw new ErroDeConhecimento('Informe o que corrigir.');
      const corrigida = { ...conteudoDe(linha, sobre), ...Object.fromEntries(novos.map((campo) => [campo, (dados as Record<string, unknown>)[campo]])) };
      const anotacao = { n: 1, sobre, tipo: linha.tipo, assunto: linha.assunto, ...corrigida } as Anotacao;
      recusar(anotacao);
      const conteudo = conteudoLimpo(anotacao);
      return { ...colunasDe(conteudo), corrigida: true, ...(estaLiberada(linha) && { liberada: liberar(conteudo) }) };
    });
  }

  /** O texto que o agente trouxe depois de uma correção: aceito, toma o lugar dela. */
  async responderProposta(id: string, aceitar: boolean, revisao?: number): Promise<void> {
    await this.decidir(id, revisao, (linha, sobre, recusar) => {
      if (!linha.proposta) throw new ErroDeConhecimento('Esta anotação não tem mais proposta para responder.', 409);
      if (!aceitar) return { proposta: null };
      const { conteudo, origem, em } = linha.proposta;
      recusar({ n: 1, sobre, tipo: linha.tipo, assunto: linha.assunto, ...conteudo } as Anotacao);
      return { ...daOrigem(conteudo, origem, em), corrigida: false };
    });
  }

  async apagar(id: string): Promise<void> {
    if (FORMATO_DO_ID.test(id)) {
      for (const tabela of Object.values(TABELAS)) {
        if ((await this.banco.consultar(`DELETE FROM ${tabela} WHERE id = $1 RETURNING 1`, [id])).length > 0) return;
      }
    }
    throw naoEncontrada();
  }

  /** Os outros projetos passam a receber a versão atual. */
  async liberar(id: string, revisao?: number): Promise<void> {
    await this.decidir(id, revisao, (linha, sobre, recusar) => {
      if (sobre !== 'tecnico') throw naoEncontrada();
      const conteudo = conteudoTecnico(linha);
      recusar({ n: 1, sobre, tipo: linha.tipo, assunto: linha.assunto, ...conteudo }); // o projeto pode ter mudado de nome
      return { liberada: liberar(conteudo) };
    });
  }

  /** `mudar` devolve as colunas a gravar. */
  private async decidir(
    id: string, revisao: number | undefined,
    mudar: (linha: Linha, sobre: Sobre, recusar: (anotacao: Anotacao) => void) => Record<string, unknown>,
  ): Promise<void> {
    const achada = FORMATO_DO_ID.test(id) ? await this.achar(id) : undefined;
    if (!achada) throw naoEncontrada();
    const { sobre, projetoId } = achada;
    await this.banco.transacao(async (banco) => {
      const [linha] = await banco.consultar<Linha>(`SELECT * FROM ${TABELAS[sobre]} WHERE id = $1 FOR UPDATE`, [id]);
      if (!linha) throw naoEncontrada();
      if (revisao !== undefined && linha.revisao !== revisao) {
        throw new ErroDeConhecimento('Esta anotação mudou depois que você a leu. Confira a versão atual e tente de novo.', 409);
      }
      const contexto = await this.projetos.comSegredos(projetoId, banco);
      await atualizar(banco, sobre, id, mudar(linha, sobre, (anotacao) => {
        const motivo = motivoDaRecusa(anotacao, contexto);
        if (motivo) throw new ErroDeConhecimento(motivo);
      }));
    });
  }

  private async achar(id: string): Promise<{ sobre: Sobre; projetoId: string } | undefined> {
    const [achada] = await this.banco.consultar<{ sobre: Sobre; projetoId: string }>(
      Object.entries(TABELAS).map(([sobre, tabela]) => `SELECT '${sobre}' AS sobre, projeto_id AS "projetoId" FROM ${tabela} WHERE id = $1`).join(' UNION ALL '),
      [id],
    );
    return achada;
  }
}

async function lerCursor(banco: Banco, { projetoId, salaId, preparoId }: Origem): Promise<number> {
  if ((salaId === undefined) === (preparoId === undefined)) throw new Error('A origem de uma anotação é uma sala ou um preparo.');
  const [origem] = await banco.consultar<{ ultima: number }>(
    `SELECT ultima_anotacao AS ultima FROM ${salaId === undefined ? 'preparos' : 'salas'} WHERE id = $1 AND projeto_id = $2`, [salaId ?? preparoId, projetoId],
  );
  if (!origem) throw new Error(`${salaId === undefined ? `O preparo ${preparoId}` : `A sala ${salaId}`} não é do projeto "${projetoId}".`);
  return origem.ultima;
}

async function gravarCursor(banco: Banco, { salaId, preparoId }: Origem, ultima: number): Promise<void> {
  await banco.consultar(`UPDATE ${salaId === undefined ? 'preparos' : 'salas'} SET ultima_anotacao = $2 WHERE id = $1`, [salaId ?? preparoId, ultima]);
}

/**
 * Cria a do assunto ou atualiza a que existe no projeto. A corrigida pelo administrador não muda: a nova fica como proposta.
 * Devolve o motivo se não couber mais nenhuma.
 */
async function gravar(banco: Banco, { projetoId, ...origem }: Origem, anotacao: Anotacao): Promise<string | undefined> {
  const { sobre } = anotacao;
  const assunto = emUmaLinha(anotacao.assunto);
  const identidade = { projeto_id: projetoId, assunto, ...(anotacao.sobre === 'tecnico' && { tipo: anotacao.tipo }) };
  const conteudo = conteudoLimpo(anotacao);
  const [atual] = await banco.consultar<Linha>(
    `SELECT * FROM ${TABELAS[sobre]} WHERE projeto_id = $1 AND lower(assunto) = lower($2) ${sobre === 'tecnico' ? 'AND tipo = $3' : ''} FOR UPDATE`,
    Object.values(identidade),
  );
  const em = new Date().toISOString();
  if (!atual) {
    const [{ total }] = await banco.consultar<{ total: number }>(
      `SELECT count(*)::int AS total FROM ${TABELAS[sobre]} WHERE projeto_id = $1`, [projetoId]) as [{ total: number }];
    if (total >= MAXIMO_POR_PROJETO) {
      return `O projeto já tem ${MAXIMO_POR_PROJETO} anotações ${sobre === 'produto' ? 'de produto' : 'técnicas'}, que é o máximo: só dá para atualizar as que existem.`;
    }
    const valores = { ...identidade, ...daOrigem(conteudo, origem, em) };
    const colunas = Object.keys(valores);
    await banco.consultar(
      `INSERT INTO ${TABELAS[sobre]} (${colunas.join(', ')}) VALUES (${colunas.map((_, i) => `$${i + 1}`).join(', ')})`, Object.values(valores),
    );
  } else if (atual.corrigida && !mesmoConteudo(conteudo, conteudoDe(atual, sobre))) {
    await atualizar(banco, sobre, atual.id, { proposta: JSON.stringify({ conteudo, origem, em }) });
  } else {
    await atualizar(banco, sobre, atual.id, daOrigem(conteudo, origem, em));
  }
  return undefined;
}

/** As colunas do que o agente escreveu. A técnica que vem de um preparo vale logo para os outros projetos. */
function daOrigem(conteudo: Conteudo, { salaId, preparoId, branch, commit }: Omit<Origem, 'projetoId'>, em: string): Record<string, unknown> {
  return {
    ...colunasDe(conteudo), sala_id: salaId ?? null, preparo_id: preparoId ?? null, branch, commit, atualizada_em: em, proposta: null,
    ...(preparoId !== undefined && !('texto' in conteudo) && { liberada: liberar(conteudo) }),
  };
}

async function atualizar(banco: Banco, sobre: Sobre, id: string, valores: Record<string, unknown>): Promise<void> {
  const mudancas = Object.keys(valores).map((coluna, i) => `${coluna} = $${i + 2}`);
  await banco.consultar(`UPDATE ${TABELAS[sobre]} SET ${mudancas.join(', ')}, revisao = revisao + 1 WHERE id = $1`, [id, ...Object.values(valores)]);
}

const liberar = (conteudo: Conteudo) => JSON.stringify({ conteudo, em: new Date().toISOString() });
const naoEncontrada = () => new ErroDeConhecimento('Anotação não encontrada.', 404);
const emUmaLinha = (texto: string) => emNfc(texto).trim().replace(/\s+/g, ' ');
const emLinhas = (texto: string) => emNfc(texto).replace(/\r\n?/g, '\n').trim();

/** Só os campos conhecidos: o que mais a anotação trouxer não é guardado. */
function conteudoLimpo(anotacao: Anotacao): Conteudo {
  if (anotacao.sobre === 'produto') return { texto: emLinhas(anotacao.texto) };
  const { tecnologias, funcionou, naoFuncionou } = anotacao;
  return {
    tecnologias: tecnologias.map(({ nome, versao }) => ({ nome: emUmaLinha(nome), ...(versao && { versao: emUmaLinha(versao) }) })),
    funcionou: emLinhas(funcionou),
    ...(naoFuncionou && { naoFuncionou: emLinhas(naoFuncionou) }),
  };
}

function colunasDe(conteudo: Conteudo): Record<string, unknown> {
  if ('texto' in conteudo) return { texto: conteudo.texto };
  const { tecnologias, funcionou, naoFuncionou } = conteudo;
  return { tecnologias: JSON.stringify(tecnologias), funcionou, nao_funcionou: naoFuncionou ?? null };
}

function conteudoTecnico({ tecnologias, funcionou, nao_funcionou: naoFuncionou }: Linha): ConteudoTecnico {
  return { tecnologias, funcionou, ...(naoFuncionou !== null && { naoFuncionou }) };
}

function conteudoDe(linha: Linha, sobre: Sobre): Conteudo {
  return sobre === 'produto' ? { texto: linha.texto } : conteudoTecnico(linha);
}

/** O banco não guarda a ordem dos campos de um `jsonb`. */
function mesmoConteudo(a: Conteudo, b: Conteudo): boolean {
  const emTexto = (conteudo: Conteudo) => JSON.stringify('texto' in conteudo ? conteudo.texto : [
    conteudo.tecnologias.map(({ nome, versao }) => [nome, versao]), conteudo.funcionou, conteudo.naoFuncionou,
  ]);
  return emTexto(a) === emTexto(b);
}

function estaLiberada(linha: Linha): boolean {
  return Boolean(linha.liberada) && mesmoConteudo(linha.liberada!.conteudo, conteudoTecnico(linha));
}

type Citador = (texto: string) => boolean;

/** Um para cada projeto, com o nome que ele tem agora: montá-lo a cada anotação custaria mais. */
function guardarCitadores(): (linha: Linha) => Citador {
  const citadores = new Map<string, Citador>();
  return ({ projeto_id: id, projeto_nome: nome, projeto_repositorio: repositorio }) => {
    if (!citadores.has(id)) citadores.set(id, criarCitador({ id, nome, repositorio }));
    return citadores.get(id)!;
  };
}

function citaOProjeto({ assunto }: Linha, { tecnologias, funcionou, naoFuncionou = '' }: ConteudoTecnico, cita: Citador): boolean {
  return [assunto, funcionou, naoFuncionou, ...tecnologias.map(({ nome, versao = '' }) => `${nome} ${versao}`)].some(cita);
}

/** `undefined` se ela não foi liberada, ou se a versão liberada não cita o projeto e, por isso, não está retida. */
function saidaDa(linha: Linha, cita: Citador): Saida | undefined {
  if (!linha.liberada || !citaOProjeto(linha, linha.liberada.conteudo, cita)) return undefined;
  if (cita(linha.assunto)) return 'apagar'; // o assunto não muda
  if (estaLiberada(linha)) return 'corrigir';
  return citaOProjeto(linha, conteudoTecnico(linha), cita) ? 'corrigir-e-liberar' : 'liberar';
}

function paraAdmin<C>(linha: Linha): ParaAdmin<C> {
  const { id, projeto_id: projetoId, projeto_nome: projetoNome, assunto, sala_id: salaId, preparo_id: preparoId, branch, commit, proposta } = linha;
  return {
    id, projetoId, projetoNome, assunto, branch, commit, atualizadaEm: linha.atualizada_em, corrigida: linha.corrigida, revisao: linha.revisao,
    ...(salaId !== null && { salaId }), ...(preparoId !== null && { preparoId }),
    ...(proposta && { proposta: { ...(proposta.conteudo as C), ...proposta.origem, em: proposta.em } }),
  };
}
