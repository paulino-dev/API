import type { Options, SDKAPIRetryMessage, SDKResultMessage } from '@anthropic-ai/claude-agent-sdk';
import type { OpcoesDaConversa } from './conversa.ts';
import type { Atividade, Situacao } from './protocolo.ts';

export interface Desfecho {
  situacao: Situacao;
  aviso?: string;
  resposta?: string;
  respostaPerdida?: true; // o cliente pode ter ficado sem a completa, escrita antes de anotar ou de mexer nos pontos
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
export function montarOpcoesDoSdk({ modelo, instrucoes, ferramentas, ambiente, pastaDeTrabalho = '/srv/rascunho' }: OpcoesDaConversa): Options {
  return {
    model: modelo,
    cwd: pastaDeTrabalho,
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

const PARTE_QUE_BASTA = 0.8; // escrita de novo, a resposta sai com outras palavras, e um pouco menor

/**
 * O SDK só devolve o último texto. Se o agente responde, anota ou registra um ponto, e termina, a resposta ficou para trás; e não há como saber se o
 * texto de antes era ela ou só um comentário.
 */
export class AcompanhamentoDaResposta {
  private escritos = 0; // caracteres desde a última ferramenta que não é de anotar, de consultar o que se anotou nem dos pontos
  private antesDeAnotar?: number;

  ver(blocos: { type: string; text?: string; name?: string }[]): void {
    for (const { type, text = '', name = '' } of blocos) {
      if (type === 'text') this.escritos += text.trim().length;
      else if (type !== 'tool_use') continue;
      else if (/^mcp__\w+?__(anotar_|(registrar|alterar|remover)_ponto$|ver_pontos$)/.test(name)) this.antesDeAnotar = this.escritos;
      else if (/^mcp__\w+?__consultar_conhecimento$/.test(name)) continue;
      else {
        this.escritos = 0;
        this.antesDeAnotar = undefined;
      }
    }
  }

  perdida(final: string): boolean {
    const { length } = final.trim();
    return this.antesDeAnotar !== undefined && (length === 0 || length < this.antesDeAnotar * PARTE_QUE_BASTA);
  }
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
