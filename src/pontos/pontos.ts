import { LIMITES_DOS_PONTOS as LIMITES } from '../../agente/src/pontos.ts';
import type { OperacaoDePonto, PontoParaAgente, PontosDoPedido, SituacaoDoPonto } from '../../agente/src/protocolo.ts';
import type { Banco } from '../banco/banco.js';
import { emLinhas, emUmaLinha, eNumero } from '../conhecimento/filtro.js';
import { enderecoDoRepositorio } from '../github/issues.js';
import { eObjeto } from '../json.js';
import type { Projetos } from '../projetos/projetos.js';
import { eNumeroDaSala, limparMudanca, motivoDaRecusa, problemaDaDescricao, problemaDoTitulo, type MudancaLimpa, type TelaGuardada } from './filtro.js';

export interface PontoNaTela {
  numero: number;
  titulo: string;
  descricao: string;
  frase: string;                      // vazia se foi incluído de uma mudança sem pedido conhecido
  fraseDe?: string;
  tela?: string;
  simulado?: string;
  situacao: SituacaoDoPonto;
  desfeito?: 'parte' | 'tudo';        // quanto das mudanças dele foi desfeito
  enviadoEm?: string;                 // ISO 8601
  antes?: ImagemDaTela;
  depois?: ImagemDaTela;
}
export interface ImagemDaTela { mudanca: number; tela: number } // `tela`: a posição dela na mudança, como na VM
export interface ListaDePontos { revisao: number; pontos: PontoNaTela[]; foraDaLista: { mudanca: number; resumo: string }[] }

/** Para a administração. Os endereços são os do repositório da sala; faltam se ele não é conhecido. */
export interface PontoNaAdministracao extends Omit<PontoNaTela, 'situacao'> {
  situacao: SituacaoDoPonto | 'criando'; // criando: a issue já pode existir
  enviadoPor?: string;
  issue?: { numero: number; endereco?: string };
  atraso?: string;                       // por que a issue ainda não existe
  motivoDasImagens?: string;             // por que elas não estão na issue
  commits: { commit: string; endereco?: string; desfeito?: true; foraDoGithub?: true }[]; // sem nada: não se sabe se ele está lá
  podeDevolver?: true;                   // é certo que não há issue
}
export interface ListaNaAdministracao extends Pick<ListaDePontos, 'foraDaLista'> { encerrada: boolean; pontos: PontoNaAdministracao[] }

/** O que não foi enviado: rascunhos e mudanças fora da lista. */
export interface Pendentes { pontos: number; mudancas: number }

/** Para a administração. `pendentes`: não enviados. `atrasados`: enviados, e ainda sem issue por algum motivo. */
export interface ContagemDePontos { total: number; pendentes: number; atrasados: number; foraDaLista: number }

/** Até onde a branch da sala foi levada ao GitHub. Sem `commit`, ela ainda não existe lá. */
export interface NaBranch { commit?: string; pendente: boolean }

/** A mensagem pode ir para a tela. `campo`: ao lado de qual. */
export class ErroDePonto extends Error {
  constructor(mensagem: string, readonly status: 400 | 404 | 409, readonly campo?: 'titulo' | 'descricao') {
    super(mensagem);
  }
}

interface Motivo { n: number; motivo: string } // sem o conteúdo
type EstadoDoPonto = SituacaoDoPonto | 'criando' | 'removido';
interface Linha {
  numero: number;
  titulo: string;
  descricao: string;
  frase: string;
  frase_de: string | null;
  mudancas: number[];
  tela: string | null;
  simulado: string | null;
  reve: number | null;
  estado: Exclude<EstadoDoPonto, 'removido'>;
  enviado_em: Date | null;
}
interface LinhaNaAdministracao extends Linha {
  enviadoPor: string | null;
  issue: number | null;
  atraso: string | null;
  motivo_das_imagens: string | null;
  podeDevolver: boolean;
}
interface Mudanca { numero: number; commit: string; resumo: string; pedido: string; pedido_de: string | null; telas: TelaGuardada[]; desfeita: boolean }
interface Sala { projetoId: string; donoId: string; ultima: number; revisao: number }

export const VOLTAR_A_RASCUNHO = `estado = 'rascunho', enviado_por = NULL, enviado_em = NULL, atraso = NULL, tentativas = 0, tentado_em = NULL,
  desfeito_no_envio = false`;
const PODE_CANCELAR = `(estado = 'na-fila' OR (estado = 'impossivel' AND tentado_em IS NULL))`; // é certo que não há issue
// As que valem e nunca estiveram num ponto. As de um removido não entram: o cliente já decidiu sobre elas.
const FORA_DA_LISTA = `NOT mudanca.desfeita AND NOT EXISTS (
  SELECT 1 FROM pontos WHERE pontos.sala_id = mudanca.sala_id AND mudanca.numero = ANY(pontos.mudancas))`;
const LISTA_CHEIA = `A sala já tem ${LIMITES.pontos} pontos, que é o máximo.`;

/**
 * Os pontos definidos em cada sala. A lista que vale é esta: a VM manda operações, e a recebe de volta com cada pedido. Quem muda
 * a lista trava antes a linha da sala, e só depois as dos pontos. A fila de envio só não a trava ao pegar um ponto, que disputa
 * pelo estado.
 */
export class Pontos {
  /** `aoMudar`: depois de gravado, para a fila de envio ver se há algo para ela. */
  constructor(
    private readonly banco: Banco, private readonly projetos: Pick<Projetos, 'comSegredos'>, private readonly aoMudar: () => void = () => {},
  ) {}

  /**
   * Aplica as que ainda não chegaram desta sala. A que não serve não impede as outras, e também não volta. Só lança se a sala não
   * existir ou o banco falhar: nesse caso, nada mudou, e a entrega pode ser repetida. `incompletas`: as mudanças que entraram sem
   * uma parte.
   */
  async receber(salaId: string, operacoes: OperacaoDePonto[]): Promise<{ recusadas: Motivo[]; incompletas: Motivo[] }> {
    const numeroDe = (operacao: unknown) => (eObjeto(operacao) && eNumero(operacao.n) ? operacao.n : 0);
    const naOrdem = [...operacoes].sort((a, b) => numeroDe(a) - numeroDe(b));
    const aplicadas = await this.banco.transacao(async (banco) => {
      const sala = await travar(banco, salaId);
      const { segredos } = await this.projetos.comSegredos(sala.projetoId, banco);
      let { ultima } = sala;
      let mudou = false;
      const recusadas: Motivo[] = [];
      const incompletas: Motivo[] = [];
      for (const operacao of naOrdem) {
        const n = numeroDe(operacao);
        if (n > 0 && n <= ultima) continue;
        let motivo = motivoDaRecusa(operacao, segredos);
        if (!motivo && operacao.tipo === 'mudanca') {
          const limpa = limparMudanca(operacao, segredos);
          motivo = await gravarMudanca(banco, salaId, operacao, limpa);
          if (!motivo) incompletas.push(...limpa.motivos.map((parte) => ({ n, motivo: parte })));
        } else if (!motivo) motivo = await aplicar(banco, salaId, operacao as Exclude<OperacaoDePonto, { tipo: 'mudanca' }>);
        if (motivo) recusadas.push({ n, motivo });
        else mudou = true;
        ultima = Math.max(ultima, n);
      }
      if (ultima > sala.ultima) {
        await banco.consultar(
          'UPDATE salas SET ultima_operacao = $2, revisao_dos_pontos = revisao_dos_pontos + $3::int WHERE id = $1', [salaId, ultima, mudou ? 1 : 0],
        );
      }
      return { recusadas, incompletas };
    });
    this.aoMudar();
    return aplicadas;
  }

  async daSala(salaId: string): Promise<ListaDePontos> {
    // A revisão antes: se a lista mudar entre as consultas, quem enviar com esta terá de conferir de novo.
    const [sala] = await this.banco.consultar<{ revisao: number }>('SELECT revisao_dos_pontos AS revisao FROM salas WHERE id = $1', [salaId]);
    if (!sala) throw salaNaoEncontrada();
    const pontos = await this.ler(salaId);
    const mudancas = await this.lerMudancas(salaId);
    return { revisao: sala.revisao, pontos: pontos.map((linha) => paraTela(linha, mudancas)), foraDaLista: await this.lerForaDaLista(salaId) };
  }

  /** De sala aberta ou encerrada, com o andamento de cada issue. */
  async paraAdministracao(salaId: string): Promise<ListaNaAdministracao> {
    const [sala] = await this.banco.consultar<{ encerrada: boolean; repositorio: string | null; commit: string | null; pendente: boolean }>(
      `SELECT encerrada_em IS NOT NULL AS encerrada, repositorio, branch_commit AS commit, branch_pendente AS pendente FROM salas WHERE id = $1`, [salaId],
    );
    if (!sala) throw salaNaoEncontrada();
    const pontos = await this.banco.consultar<LinhaNaAdministracao>(
      `SELECT pontos.*, usuarios.nome AS "enviadoPor", ${PODE_CANCELAR} AS "podeDevolver" FROM pontos LEFT JOIN usuarios ON usuarios.id = enviado_por
       WHERE sala_id = $1 AND estado <> 'removido' ORDER BY numero`, [salaId],
    );
    const mudancas = await this.lerMudancas(salaId);
    const endereco = sala.repositorio === null ? undefined : enderecoSePuder(sala.repositorio);
    const naBranch = { commit: sala.commit ?? undefined, pendente: sala.pendente };
    return {
      encerrada: sala.encerrada, pontos: pontos.map((linha) => paraAdministracao(linha, mudancas, naBranch, endereco)), foraDaLista: await this.lerForaDaLista(salaId),
    };
  }

  /** Vai com cada pedido. O que é opcional falta, em vez de ir vazio: a VM recusaria a lista. */
  async paraAgente(salaId: string): Promise<PontosDoPedido> {
    const pontos = await this.ler(salaId);
    return { lista: pontos.map(paraAgente), proximo: await proximoNumero(this.banco, salaId) };
  }

  /** Cria um ponto com uma mudança fora da lista, sem chamar o agente. */
  async incluir(salaId: string, mudanca: number, revisao: number): Promise<void> {
    await this.mexer(salaId, revisao, async (banco) => {
      const [achada] = eNumeroDaSala(mudanca) ? await banco.consultar<Mudanca>(
        `SELECT resumo, pedido, pedido_de, telas FROM mudancas AS mudanca WHERE sala_id = $1 AND numero = $2 AND ${FORA_DA_LISTA}`, [salaId, mudanca],
      ) : [];
      if (!achada) throw new ErroDePonto('Esta mudança não está mais fora da lista.', 404);
      if (await estaCheia(banco, salaId)) throw new ErroDePonto(LISTA_CHEIA, 409);
      const numero = await proximoNumero(banco, salaId);
      if (!eNumeroDaSala(numero)) throw new ErroDePonto('Não cabem mais pontos nesta sala. Fale com a equipe.', 409);
      await inserir(banco, salaId, numero, {
        titulo: cortar(achada.resumo, LIMITES.titulo), descricao: achada.resumo, frase: cortar(achada.pedido, LIMITES.frase),
        frase_de: achada.pedido ? achada.pedido_de : null, mudancas: [mudanca], tela: achada.telas[0]?.caminho ?? null,
      });
    });
  }

  async editar(salaId: string, numero: number, dados: { titulo?: string; descricao?: string }, revisao: number): Promise<void> {
    await this.mexer(salaId, revisao, async (banco, { projetoId }) => {
      const { segredos } = await this.projetos.comSegredos(projetoId, banco);
      const titulo = typeof dados.titulo === 'string' ? emUmaLinha(dados.titulo) : dados.titulo;
      const { descricao } = dados;
      if (titulo === undefined && descricao === undefined) throw new ErroDePonto('Informe o que muda no ponto.', 400);
      const problemas = {
        titulo: titulo === undefined ? undefined : problemaDoTitulo(titulo, segredos),
        descricao: descricao === undefined ? undefined : problemaDaDescricao(descricao, segredos),
      };
      for (const campo of ['titulo', 'descricao'] as const) {
        if (problemas[campo]) throw new ErroDePonto(problemas[campo], 400, campo);
      }
      await mudarRascunho(banco, salaId, numero, {
        ...(titulo !== undefined && { titulo }), ...(descricao !== undefined && { descricao: emLinhas(descricao) }),
      });
    });
  }

  async remover(salaId: string, numero: number, revisao: number): Promise<void> {
    await this.mexer(salaId, revisao, (banco) => mudarRascunho(banco, salaId, numero, { estado: 'removido' }));
  }

  /** Põe todos na fila, ou nenhum. Em nome de quem abriu a sala, que é o único que pode: quem chama confere. */
  async enviar(salaId: string, numeros: number[], revisao: number): Promise<void> {
    if (!Array.isArray(numeros) || numeros.length === 0 || !numeros.every(eNumeroDaSala)) throw new ErroDePonto('Escolha ao menos um ponto para enviar.', 400);
    const escolhidos = [...new Set(numeros)];
    await this.mexer(salaId, revisao, async (banco, { donoId }) => {
      const enviados = await banco.consultar(
        `UPDATE pontos SET estado = 'na-fila', enviado_por = $3, enviado_em = now()
         WHERE sala_id = $1 AND numero = ANY($2) AND estado = 'rascunho' RETURNING numero`, [salaId, escolhidos, donoId],
      );
      if (enviados.length < escolhidos.length) throw new ErroDePonto('Um dos pontos escolhidos já foi enviado ou saiu da lista.', 409);
    }, 'A lista mudou. Confira de novo antes de enviar.');
  }

  /** Tira da fila, ou do que não pôde ser enviado, enquanto é certo que não há issue. Para quem enviou e para a administração. */
  async cancelar(salaId: string, numero: number): Promise<void> {
    await this.mexer(salaId, 'qualquer', async (banco) => {
      const [cancelado] = eNumeroDaSala(numero) ? await banco.consultar(
        `UPDATE pontos SET ${VOLTAR_A_RASCUNHO} WHERE sala_id = $1 AND numero = $2
         AND ${PODE_CANCELAR} RETURNING numero`, [salaId, numero],
      ) : [];
      if (cancelado) return;
      await exigirPonto(banco, salaId, numero);
      throw new ErroDePonto('Este ponto não está mais na fila, e o envio não pode ser cancelado.', 409);
    });
  }

  /** Quantos rascunhos e mudanças fora da lista há em cada sala; falta a que não tem nenhum. */
  async pendentes(salaIds: string[]): Promise<Map<string, Pendentes>> {
    if (salaIds.length === 0) return new Map();
    const linhas = await this.banco.consultar<Pendentes & { salaId: string }>(
      `SELECT sala_id AS "salaId", count(*) FILTER (WHERE e_ponto)::int AS pontos, count(*) FILTER (WHERE NOT e_ponto)::int AS mudancas FROM (
         SELECT sala_id, true AS e_ponto FROM pontos WHERE sala_id = ANY($1) AND estado = 'rascunho'
         UNION ALL SELECT sala_id, false FROM mudancas AS mudanca WHERE sala_id = ANY($1) AND ${FORA_DA_LISTA}
       ) AS pendentes GROUP BY sala_id`, [salaIds],
    );
    return new Map(linhas.map(({ salaId, ...pendentes }) => [salaId, pendentes]));
  }

  /** De cada sala, aberta ou encerrada; falta a que não tem ponto nem mudança fora da lista. */
  async contar(salaIds: string[]): Promise<Map<string, ContagemDePontos>> {
    if (salaIds.length === 0) return new Map();
    const linhas = await this.banco.consultar<ContagemDePontos & { salaId: string }>(
      `SELECT sala_id AS "salaId", count(estado)::int AS total, (count(*) FILTER (WHERE estado = 'rascunho'))::int AS pendentes,
         (count(*) FILTER (WHERE estado IN ('na-fila', 'criando', 'impossivel') AND atraso IS NOT NULL))::int AS atrasados,
         (count(*) FILTER (WHERE estado IS NULL))::int AS "foraDaLista"
       FROM (
         SELECT sala_id, estado, atraso FROM pontos WHERE sala_id = ANY($1) AND estado <> 'removido'
         UNION ALL SELECT sala_id, NULL, NULL FROM mudancas AS mudanca WHERE sala_id = ANY($1) AND ${FORA_DA_LISTA}
       ) AS contados GROUP BY sala_id`, [salaIds],
    );
    return new Map(linhas.map(({ salaId, ...contagem }) => [salaId, contagem]));
  }

  /** De onde a busca continua, e as mudanças que já se tem; `undefined` se a sala não existe. */
  async recebidas(salaId: string): Promise<{ ultima: number; mudancas: number[] } | undefined> {
    const [sala] = await this.banco.consultar<{ ultima: number; mudancas: number[] }>(
      `SELECT ultima_operacao AS ultima, ARRAY(SELECT numero FROM mudancas WHERE sala_id = salas.id) AS mudancas
       FROM salas WHERE id = $1`, [salaId],
    );
    return sala;
  }

  /** O que não pode aparecer no que vem da sala. Nunca em resposta ou log. */
  async segredosDa(salaId: string): Promise<string[]> {
    const [sala] = await this.banco.consultar<{ projetoId: string }>('SELECT projeto_id AS "projetoId" FROM salas WHERE id = $1', [salaId]);
    if (!sala) throw salaNaoEncontrada();
    return (await this.projetos.comSegredos(sala.projetoId)).segredos;
  }

  private ler(salaId: string): Promise<Linha[]> {
    return this.banco.consultar<Linha>(`SELECT * FROM pontos WHERE sala_id = $1 AND estado <> 'removido' ORDER BY numero`, [salaId]);
  }

  private lerMudancas(salaId: string): Promise<Mudanca[]> {
    return this.banco.consultar<Mudanca>('SELECT numero, commit, resumo, telas, desfeita FROM mudancas WHERE sala_id = $1 ORDER BY numero', [salaId]);
  }

  private lerForaDaLista(salaId: string): Promise<ListaDePontos['foraDaLista']> {
    return this.banco.consultar(
      `SELECT numero AS mudanca, resumo FROM mudancas AS mudanca WHERE sala_id = $1 AND ${FORA_DA_LISTA} ORDER BY numero`, [salaId],
    );
  }

  /** Com `revisao`, só se a lista ainda for a que a pessoa viu. */
  private async mexer(
    salaId: string, revisao: number | 'qualquer', mudar: (banco: Banco, sala: Sala) => Promise<void>, seMudou = 'A lista mudou. Confira de novo.',
  ): Promise<void> {
    await this.banco.transacao(async (banco) => {
      const sala = await travar(banco, salaId);
      if (revisao !== 'qualquer' && revisao !== sala.revisao) throw new ErroDePonto(seMudou, 409);
      await mudar(banco, sala);
      await banco.consultar('UPDATE salas SET revisao_dos_pontos = revisao_dos_pontos + 1 WHERE id = $1', [salaId]);
    });
    this.aoMudar();
  }
}

/** Uma alteração de cada vez na lista de uma sala. */
async function travar(banco: Banco, salaId: string): Promise<Sala> {
  const [sala] = await banco.consultar<Sala>(
    `SELECT projeto_id AS "projetoId", usuario_id AS "donoId", ultima_operacao AS ultima, revisao_dos_pontos AS revisao
     FROM salas WHERE id = $1 FOR NO KEY UPDATE`, [salaId],
  );
  if (!sala) throw salaNaoEncontrada();
  return sala;
}

/** Devolve o motivo se o número já for de outra. */
async function gravarMudanca(
  banco: Banco, salaId: string, { numero, commit }: { numero: number; commit: string }, { resumo, pedido, pedidoDe, telas }: MudancaLimpa,
): Promise<string | undefined> {
  const gravadas = await banco.consultar(
    `INSERT INTO mudancas (sala_id, numero, commit, resumo, pedido, pedido_de, telas) VALUES ($1, $2, $3, $4, $5, $6, $7)
     ON CONFLICT (sala_id, numero) DO NOTHING RETURNING numero`,
    [salaId, numero, commit, emUmaLinha(resumo), emLinhas(pedido), pedidoDe === undefined ? null : emUmaLinha(pedidoDe),
      JSON.stringify(telas.map((tela) => ({ ...tela, caminho: emUmaLinha(tela.caminho) })))],
  );
  return gravadas.length > 0 ? undefined : 'O número da mudança já foi usado.';
}

/** A operação já foi conferida. Devolve o motivo se ela não couber na lista como está. */
async function aplicar(banco: Banco, salaId: string, operacao: Exclude<OperacaoDePonto, { tipo: 'mudanca' }>): Promise<string | undefined> {
  switch (operacao.tipo) {
    case 'desfeita': return desfazer(banco, salaId, operacao.commit);
    case 'registrar': {
      if (await estaCheia(banco, salaId)) return LISTA_CHEIA;
      return (await inserir(banco, salaId, operacao.numero, colunasDe(operacao.conteudo))) ? undefined : 'O número do ponto já foi usado.';
    }
    case 'alterar': return tentarMudar(banco, salaId, operacao.numero, colunasDe(operacao.conteudo));
    case 'remover': return tentarMudar(banco, salaId, operacao.numero, { estado: 'removido' });
  }
}

/**
 * O ponto que ficou sem nenhuma mudança por causa desta sai da fila. Se a issue dele já começou a ser criada, ou se ele não
 * pôde ser enviado, só fica marcado: a fila o tira se ela acabar não existindo. A ordem importa: a fila pode passar um ponto a
 * `criando` entre as duas instruções, mas, para o devolver, espera a trava da sala.
 */
async function desfazer(banco: Banco, salaId: string, commit: string): Promise<string | undefined> {
  const desfeitas = await banco.consultar<{ numero: number }>(
    'UPDATE mudancas SET desfeita = true WHERE sala_id = $1 AND commit = $2 AND NOT desfeita RETURNING numero', [salaId, commit],
  );
  if (desfeitas.length === 0) return 'A mudança desfeita não é conhecida, ou já estava desfeita.';
  for (const [estados, mudar] of [[['na-fila'], VOLTAR_A_RASCUNHO], [['criando', 'impossivel'], 'desfeito_no_envio = true']]) {
    await banco.consultar(
      `UPDATE pontos SET ${mudar} WHERE sala_id = $1 AND estado = ANY($3) AND pontos.mudancas && $2::int[]
       AND pontos.mudancas <@ ARRAY(SELECT desfeita.numero FROM mudancas AS desfeita WHERE desfeita.sala_id = $1 AND desfeita.desfeita)`,
      [salaId, desfeitas.map(({ numero }) => numero), estados],
    );
  }
  return undefined;
}

const LIMPAR = {
  titulo: ['titulo', emUmaLinha], descricao: ['descricao', emLinhas], frase: ['frase', emLinhas],
  fraseDe: ['frase_de', emUmaLinha], tela: ['tela', emUmaLinha], simulado: ['simulado', emLinhas],
} as const;

/** Só o que veio, e só os campos conhecidos. Um texto vazio apaga o que havia. */
function colunasDe(conteudo: Partial<Record<keyof typeof LIMPAR, string>> & { mudancas?: number[]; reve?: number }): Record<string, unknown> {
  const colunas: Record<string, unknown> = {};
  for (const [campo, [coluna, limpar]] of Object.entries(LIMPAR)) {
    const valor = conteudo[campo as keyof typeof LIMPAR];
    if (valor !== undefined) colunas[coluna] = limpar(valor) || null;
  }
  if (conteudo.mudancas) colunas.mudancas = [...new Set(conteudo.mudancas)].sort((a, b) => a - b);
  if (conteudo.reve !== undefined) colunas.reve = conteudo.reve;
  return colunas;
}

/** Devolve `false` se o número já foi usado. */
async function inserir(banco: Banco, salaId: string, numero: number, valores: Record<string, unknown>): Promise<boolean> {
  const todos = { sala_id: salaId, numero, ...valores };
  const colunas = Object.keys(todos);
  const inseridos = await banco.consultar(
    `INSERT INTO pontos (${colunas.join(', ')}) VALUES (${colunas.map((_, i) => `$${i + 1}`).join(', ')})
     ON CONFLICT (sala_id, numero) DO NOTHING RETURNING numero`, Object.values(todos),
  );
  return inseridos.length > 0;
}

/** Devolve o motivo se ele não for um rascunho. */
async function tentarMudar(banco: Banco, salaId: string, numero: number, valores: Record<string, unknown>): Promise<string | undefined> {
  const mudancas = Object.keys(valores).map((coluna, i) => `${coluna} = $${i + 3}`);
  const mudados = await banco.consultar(
    `UPDATE pontos SET ${mudancas.join(', ')} WHERE sala_id = $1 AND numero = $2 AND estado = 'rascunho' RETURNING numero`,
    [salaId, numero, ...Object.values(valores)],
  );
  return mudados.length > 0 ? undefined : 'O ponto não está mais na lista, ou já foi enviado.';
}

async function mudarRascunho(banco: Banco, salaId: string, numero: number, valores: Record<string, unknown>): Promise<void> {
  await exigirPonto(banco, salaId, numero);
  const motivo = await tentarMudar(banco, salaId, numero, valores);
  if (motivo) throw new ErroDePonto('Este ponto já foi enviado, e não muda mais.', 409);
}

async function exigirPonto(banco: Banco, salaId: string, numero: number): Promise<void> {
  const achados = eNumeroDaSala(numero)
    ? await banco.consultar(`SELECT 1 FROM pontos WHERE sala_id = $1 AND numero = $2 AND estado <> 'removido'`, [salaId, numero]) : [];
  if (achados.length === 0) throw new ErroDePonto('Este ponto não está mais na lista.', 404);
}

async function estaCheia(banco: Banco, salaId: string): Promise<boolean> {
  const [linha] = await banco.consultar<{ total: number }>(
    `SELECT count(*)::int AS total FROM pontos WHERE sala_id = $1 AND estado <> 'removido'`, [salaId],
  );
  return linha!.total >= LIMITES.pontos;
}

/** Os removidos também contam: a conversa pode falar deles pelo número. */
async function proximoNumero(banco: Banco, salaId: string): Promise<number> {
  const [linha] = await banco.consultar<{ proximo: number }>('SELECT coalesce(max(numero), 0) + 1 AS proximo FROM pontos WHERE sala_id = $1', [salaId]);
  return linha!.proximo;
}

const situacaoDe = ({ estado }: Linha): SituacaoDoPonto => (estado === 'criando' ? 'na-fila' : estado);

function opcionaisDe({ frase_de: fraseDe, tela, simulado }: Linha) {
  return { ...(fraseDe !== null && { fraseDe }), ...(tela !== null && { tela }), ...(simulado !== null && { simulado }) };
}

function paraAgente(linha: Linha): PontoParaAgente {
  const { numero, titulo, descricao, frase, mudancas, reve } = linha;
  return { numero, titulo, descricao, frase, mudancas, ...opcionaisDe(linha), ...(reve !== null && { reve }), situacao: situacaoDe(linha) };
}

function paraTela(linha: Linha, mudancas: Mudanca[]): PontoNaTela {
  const { numero, titulo, descricao, frase, enviado_em: enviadoEm } = linha;
  const ligadas = mudancas.filter((mudanca) => linha.mudancas.includes(mudanca.numero));
  const valem = ligadas.filter(({ desfeita }) => !desfeita);
  const desfeitas = ligadas.length - valem.length;
  return {
    numero, titulo, descricao, frase, ...opcionaisDe(linha), situacao: situacaoDe(linha),
    ...(desfeitas > 0 && { desfeito: desfeitas === linha.mudancas.length ? 'tudo' : 'parte' }),
    ...(enviadoEm && { enviadoEm: enviadoEm.toISOString() }), ...imagensDe(linha.tela, valem),
  };
}

function paraAdministracao(linha: LinhaNaAdministracao, mudancas: Mudanca[], naBranch: NaBranch, repositorio?: string): PontoNaAdministracao {
  const { estado, enviadoPor, issue, atraso, motivo_das_imagens: motivoDasImagens, podeDevolver } = linha;
  const ate = ultimaNaBranch(mudancas, naBranch);
  const pontaConhecida = !naBranch.commit || mudancas.some(({ commit }) => commit === naBranch.commit);
  const commits = mudancas.filter(({ numero }) => linha.mudancas.includes(numero)).map(({ numero, commit, desfeita }) => {
    if (desfeita) return { commit, desfeito: true as const };
    if (!repositorio) return { commit };
    if (numero <= ate) return { commit, endereco: `${repositorio}/commit/${commit}` };
    return { commit, ...(pontaConhecida && { foraDoGithub: true as const }) };
  });
  return {
    ...paraTela(linha, mudancas), situacao: estado, commits,
    ...(enviadoPor !== null && { enviadoPor }), ...(atraso !== null && { atraso }), ...(motivoDasImagens !== null && { motivoDasImagens }),
    ...(issue !== null && { issue: { numero: issue, ...(repositorio && { endereco: `${repositorio}/issues/${issue}` }) } }),
    ...(podeDevolver && { podeDevolver }),
  };
}

/**
 * O histórico da sala é uma linha só: até esta mudança, todas as que valem estão na branch do GitHub. Se a ponta dela não é uma
 * mudança conhecida, nenhuma é certa enquanto houver envio pendente.
 */
export function ultimaNaBranch(mudancas: Pick<Mudanca, 'numero' | 'commit'>[], { commit: ponta, pendente }: NaBranch): number {
  if (!ponta) return 0;
  return mudancas.find(({ commit }) => commit === ponta)?.numero ?? (pendente ? 0 : Infinity);
}

function enderecoSePuder(repositorio: string): string | undefined {
  try {
    return enderecoDoRepositorio(repositorio);
  } catch {
    return undefined; // não é do GitHub
  }
}

/**
 * De uma só tela e largura, da primeira mudança com imagem dela à última. Se a primeira não tem "antes", a tela nasceu nela ou a
 * captura falhou: o "antes" de outra já mostraria parte do que mudou.
 */
export function imagensDe(tela: string | null, mudancas: Pick<Mudanca, 'numero' | 'telas'>[]): Pick<PontoNaTela, 'antes' | 'depois'> {
  const todas = mudancas.flatMap(({ numero, telas }) => telas.map((item) => ({ ...item, onde: { mudanca: numero, tela: item.posicao } })))
    .filter(({ caminho, antes, depois }) => (tela === null || caminho === tela) && (antes || depois));
  const primeira = todas[0];
  if (!primeira) return {};
  const ultima = todas.findLast(({ caminho, largura }) => caminho === primeira.caminho && largura === primeira.largura)!;
  return { ...(primeira.antes && { antes: primeira.onde }), ...(ultima.depois && { depois: ultima.onde }) };
}

const salaNaoEncontrada = () => new ErroDePonto('Sala não encontrada.', 404);

/** Sem deixar metade de um caractere nem espaço no fim. */
const cortar = (texto: string, limite: number) => texto.slice(0, limite).replace(/[\ud800-\udbff]$/, '').trimEnd();
