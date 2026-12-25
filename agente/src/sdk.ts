import type { Options, SDKAPIRetryMessage, SDKResultMessage } from '@anthropic-ai/claude-agent-sdk';
import type { OpcoesDaConversa } from './conversa.ts';
import type { Atividade, Situacao } from './protocolo.ts';

export interface Desfecho {
  situacao: Situacao;
  aviso?: string;
  resposta?: string;
}

const AVISO_DO_TETO = 'Esta sala chegou ao limite de gasto. Fale com a equipe para continuar.';
const AVISO_DE_CONFIGURACAO = 'O agente está indisponível. A equipe precisa conferir a configuração.';
export const AVISO_DE_FALHA = 'Não consegui terminar este pedido. Tente de novo.';

const FERRAMENTAS_DE_LEITURA = ['Read', 'Glob', 'Grep'];
const FERRAMENTAS_DE_MUDANCA = ['Edit', 'Write', 'Bash'];

// Falhas que só a equipe resolve.
const ERROS_DE_CONFIGURACAO = new Set([
  'authentication_failed', 'billing_error', 'oauth_org_not_allowed', 'account_on_hold', 'verification_required',
  'cloud_credential_error', 'model_not_found',
]);
const TENTATIVAS_COM_ERRO_DE_CONFIGURACAO = 3;

/** O que vale para todas as consultas. */
export function montarOpcoesDoSdk({ modelo, instrucoes, ferramentas, ambiente }: OpcoesDaConversa): Options {
  return {
    model: modelo,
    cwd: '/srv/rascunho',
    env: ambiente,
    systemPrompt: { type: 'preset', preset: 'claude_code', append: instrucoes },
    tools: [...FERRAMENTAS_DE_LEITURA, ...FERRAMENTAS_DE_MUDANCA],
    mcpServers: { [ferramentas.name]: ferramentas },
    strictMcpConfig: true,
    settingSources: [],
    permissionMode: 'bypassPermissions',
    allowDangerouslySkipPermissions: true,
    includePartialMessages: true,
    verbatimPrompts: true, // "/clientes está feio" é um pedido, não um comando
  };
}

/** As ferramentas da sala não entram: elas avisam por conta própria, ao começar. */
export function atividadeDaFerramenta(nome: string): Atividade | undefined {
  if (FERRAMENTAS_DE_LEITURA.includes(nome)) return 'pensando';
  if (FERRAMENTAS_DE_MUDANCA.includes(nome)) return 'alterando';
  return undefined;
}

export function perdeuASessao(resultado: SDKResultMessage | undefined): boolean {
  return (
    resultado !== undefined &&
    resultado.subtype !== 'success' &&
    resultado.startup_failure_reason === 'resume_target_not_found'
  );
}

export function classificarFalha(resultado: SDKResultMessage | undefined, erroDaApi: string | undefined, tetoAtingido: boolean): Desfecho {
  const recusada = erroDaApi !== undefined && tetoAtingido; // pela plataforma, no meio do pedido
  if (recusada || resultado?.subtype === 'error_max_budget_usd') return { situacao: 'teto', aviso: AVISO_DO_TETO };
  const deConfiguracao = erroDaApi !== undefined && ERROS_DE_CONFIGURACAO.has(erroDaApi);
  return { situacao: 'falhou', aviso: deConfiguracao ? AVISO_DE_CONFIGURACAO : AVISO_DE_FALHA };
}

/** Com a chave recusada, as dez tentativas do SDK levam minutos e não mudam nada. */
export function naoAdiantaInsistir({ error, attempt }: SDKAPIRetryMessage): boolean {
  return attempt >= TENTATIVAS_COM_ERRO_DE_CONFIGURACAO && ERROS_DE_CONFIGURACAO.has(error);
}
