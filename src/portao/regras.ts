import type { IncomingHttpHeaders } from 'node:http';
import { eObjeto } from '../json.ts';
import { semData } from './uso.ts';

// O que muda o preço, chama outro modelo ou cobra de outro sem que a conta da sala veja.
// https://platform.claude.com/docs/en/api/beta/messages/create
// `thread` continua uma conversa guardada na Anthropic: o corpo não mostraria o tamanho da entrada.
// O resumo feito lá é cobrado à parte, e uma resposta interrompida não diria quanto. O SDK resume por conta própria.
const CAMPOS_RECUSADOS = [
  'speed', 'inference_geo', 'fallbacks', 'fallback_credit_token', 'mcp_servers', 'container', 'billing_policy', 'thread', 'compaction',
];
const CABECALHOS_RECUSADOS = ['anthropic-workspace-id', 'anthropic-user-profile-id'];

const MODELO_AUXILIAR = 'claude-haiku-5-5'; // o SDK o usa em tarefas pequenas

// As que quem chama executa. As outras a Anthropic executa, e várias são cobradas à parte:
// https://platform.claude.com/docs/en/agents-and-tools/tool-use/tool-reference
const FERRAMENTAS_DO_CLIENTE = /^(custom|(bash|text_editor|memory|computer|computer_toolset|browser_toolset|wait)_\d{8})$/;

export function motivoNosCabecalhos(cabecalhos: IncomingHttpHeaders): string | undefined {
  const cabecalho = CABECALHOS_RECUSADOS.find((nome) => cabecalhos[nome] !== undefined);
  return cabecalho && `O cabeçalho "${cabecalho}" não pode ser usado nesta sala.`;
}

/** Devolve o motivo da recusa, ou `undefined` se o pedido pode seguir. */
export function motivoNoCorpo(corpo: Record<string, unknown>, modeloDaSala: string): string | undefined {
  const { model, tools, messages } = corpo;
  if (typeof model !== 'string' || ![semData(modeloDaSala), MODELO_AUXILIAR].includes(semData(model))) {
    return 'Este modelo não pode ser usado nesta sala.';
  }
  const campo = CAMPOS_RECUSADOS.find((nome) => (corpo[nome] ?? null) !== null) ?? (resumeNoServidor(corpo) ? 'compact' : undefined);
  if (campo) return `O campo "${campo}" não pode ser usado nesta sala.`;
  const declaradas = (tools ?? null) === null ? [] : Array.isArray(tools) ? tools : [undefined];
  if (![...declaradas, ...definidasNasMensagens(messages)].every(eDoCliente)) {
    return 'Só podem ser usadas nesta sala as ferramentas que o próprio agente executa.';
  }
  return undefined;
}

function resumeNoServidor({ context_management: gestao }: Record<string, unknown>): boolean {
  const edicoes = eObjeto(gestao) ? gestao.edits : undefined;
  return Array.isArray(edicoes) && edicoes.some((edicao) => eObjeto(edicao) && String(edicao.type).startsWith('compact'));
}

function eDoCliente(ferramenta: unknown): boolean {
  if (!eObjeto(ferramenta)) return false;
  const tipo = ferramenta.type ?? null;
  return tipo === null || (typeof tipo === 'string' && FERRAMENTAS_DO_CLIENTE.test(tipo));
}

/** Uma ferramenta também pode ser definida no meio da conversa, até dentro do resumo dela. */
function definidasNasMensagens(messages: unknown): unknown[] {
  if (!Array.isArray(messages)) return [];
  const blocos = messages.flatMap((mensagem) => (eObjeto(mensagem) && Array.isArray(mensagem.content) ? mensagem.content : []));
  const mudancas = blocos.flatMap((bloco) => (eObjeto(bloco) && Array.isArray(bloco.tool_changes) ? bloco.tool_changes : [bloco]));
  return mudancas.flatMap((bloco) =>
    eObjeto(bloco) && bloco.type === 'tool_addition' && eObjeto(bloco.tool) && bloco.tool.type === 'tool_definition'
      ? [bloco.tool.definition] : []);
}
