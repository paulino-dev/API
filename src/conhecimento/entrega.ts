import { emLinha } from '../../agente/src/conhecimento.ts';
import type { Conhecida, EntregaDeConhecimento } from '../../agente/src/protocolo.ts';
import { comLimite } from '../com-limite.js';
import type { Conhecimento, GuardadaDeProduto, GuardadaTecnica, Tecnologia } from './conhecimento.js';

/** `arquivos` pode trazer só os primeiros. */
export interface Alterados { arquivos: string[]; total: number }

export interface DependenciasDaEntrega {
  conhecimento: Pick<Conhecimento, 'doProduto' | 'tecnicoPara'>;
  alterados: (de: string, ate: string) => Promise<Alterados | undefined>; // `undefined` se não dá para saber
  prazoDasComparacoesMs?: number; // de todas
}

// Em caracteres, como aparecem nas instruções do agente.
const LIMITE_DAS_INTEIRAS = 24_000;
const PARTE_DO_PRODUTO = LIMITE_DAS_INTEIRAS / 2; // o que um lado não usar fica para o outro
const LIMITE_DOS_ASSUNTOS = 12_000;
const LIMITE_DO_ARQUIVO = 2_000_000; // com o que só aparece ao procurar
const PRAZO_DAS_COMPARACOES_MS = 5000;
const COMMITS_COMPARADOS = 30; // das anotações mais recentes

/**
 * O que o agente recebe ao começar: o que se sabe do produto e o técnico das tecnologias dele. Nada diz que uma anotação é de
 * outro projeto. `comOutrasTecnologias`: vêm também, só pelo assunto, as de tecnologias que não se sabe se o projeto usa; é para
 * o preparo, que ainda vai descobrir quais são.
 */
export async function montarEntrega(
  d: DependenciasDaEntrega, projeto: { projetoId: string; tecnologias: Tecnologia[]; commit: string; comOutrasTecnologias?: boolean },
): Promise<EntregaDeConhecimento> {
  const { projetoId, tecnologias, commit, comOutrasTecnologias = false } = projeto;
  const [doProduto, tecnicas] = await Promise.all([d.conhecimento.doProduto(projetoId), d.conhecimento.tecnicoPara(projetoId, tecnologias)]);
  const mudancas = await compararCommits(d, doProduto.map((guardada) => guardada.commit), commit);
  const produto = doProduto.map((guardada) => deProduto(guardada, mudancas.get(guardada.commit)));
  const deOutra = ({ deOutroProjeto, proximidade }: GuardadaTecnica) => deOutroProjeto && proximidade === 'outra-tecnologia';
  const tecnico = tecnicas.filter((guardada) => !deOutra(guardada)).map(tecnica);
  const outras = comOutrasTecnologias ? tecnicas.filter(deOutra).map(tecnica) : [];

  let livre = LIMITE_DAS_INTEIRAS;
  livre -= mostrar(produto, 'inteira', PARTE_DO_PRODUTO);
  livre -= mostrar(tecnico, 'inteira', livre);
  mostrar(produto, 'inteira', livre);
  const todas = [...produto, ...tecnico, ...outras];
  mostrar(todas, 'assunto', LIMITE_DOS_ASSUNTOS);

  const noArquivo = (conhecida: Conhecida) => JSON.stringify(conhecida).length;
  let tamanho = todas.filter(({ detalhe }) => detalhe !== 'busca').reduce((soma, conhecida) => soma + noArquivo(conhecida), 0);
  return { anotacoes: todas.filter((conhecida) => conhecida.detalhe !== 'busca' || (tamanho += noArquivo(conhecida)) <= LIMITE_DO_ARQUIVO) };
}

/** Por commit, o que mudou dele até o da sala; falta em quem não mudou nada. */
async function compararCommits(
  { alterados, prazoDasComparacoesMs = PRAZO_DAS_COMPARACOES_MS }: DependenciasDaEntrega, commits: string[], atual: string,
): Promise<Map<string, NonNullable<Conhecida['mudou']>>> {
  const mudancas = new Map<string, NonNullable<Conhecida['mudou']>>();
  const outros = [...new Set(commits)].filter((commit) => commit !== atual || !commit);
  const prazo = performance.now() + prazoDasComparacoesMs;
  let venceu = false; // o relógio do prazo pode tocar um pouco antes da hora
  for (const [i, commit] of outros.entries()) {
    const restaMs = prazo - performance.now();
    venceu ||= restaMs <= 0;
    const mudou = i < COMMITS_COMPARADOS && !venceu
      ? await comLimite(restaMs, () => alterados(commit, atual), () => void (venceu = true))
      : undefined;
    if (mudou?.total !== 0) mudancas.set(commit, mudou ?? 'nao-se-sabe');
  }
  return mudancas;
}

function deProduto({ assunto, texto }: GuardadaDeProduto, mudou: Conhecida['mudou']): Conhecida {
  return { detalhe: 'busca', sobre: 'produto', assunto, texto, ...(mudou && { mudou }) };
}

function tecnica({ tipo, tecnologias, assunto, funcionou, naoFuncionou, proximidade }: GuardadaTecnica): Conhecida {
  return {
    detalhe: 'busca', sobre: 'tecnico', tipo, tecnologias, assunto, funcionou, ...(naoFuncionou !== undefined && { naoFuncionou }),
    ...(proximidade === 'outra-versao' && { outraVersao: true }),
  };
}

/** Passa a mostrar as que ainda não aparecem e cabem no limite. Devolve quantos caracteres usou. */
function mostrar(conhecidas: Conhecida[], detalhe: 'inteira' | 'assunto', limite: number): number {
  let usado = 0;
  for (const conhecida of conhecidas) {
    if (conhecida.detalhe !== 'busca') continue;
    const tamanho = emLinha({ ...conhecida, detalhe }).length + 1; // e a quebra de linha
    if (usado + tamanho > limite) continue;
    conhecida.detalhe = detalhe;
    usado += tamanho;
  }
  return usado;
}
