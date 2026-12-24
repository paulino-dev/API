import { lerObjetoJson } from './json.js';

export interface Projeto {
  id: string;
  nome: string;
  repositorio: string;
  branch: string;
  receita: string;
  modelo: string;
  tetoPorSalaUsd: number;
}

export interface Configuracao {
  porta: number;
  usuario: string;
  senha: string;
  tokenDoGitHub: string;
  chaveDaAnthropic: string;
  pastaDeDados: string;
  projeto: Projeto;
}

const PORTA_PADRAO = 8080;
const PASTA_DE_DADOS_PADRAO = './dados';
const MODELO_PADRAO = 'claude-opus-5-6';
const TETO_PADRAO_USD = 10;
// O id entra no nome da instância Incus.
const FORMATO_DO_ID = /^[a-z0-9-]{1,20}$/;

export function carregarConfiguracao(ambiente: NodeJS.ProcessEnv, caminhoDoProjeto: string): Configuracao {
  return {
    porta: lerPorta(ambiente.API_PORTA),
    usuario: exigirVariavel(ambiente, 'API_USUARIO'),
    senha: exigirVariavel(ambiente, 'API_SENHA'),
    tokenDoGitHub: exigirVariavel(ambiente, 'GITHUB_TOKEN'),
    chaveDaAnthropic: exigirVariavel(ambiente, 'ANTHROPIC_API_KEY'),
    pastaDeDados: ambiente.API_DADOS || PASTA_DE_DADOS_PADRAO,
    projeto: lerProjeto(caminhoDoProjeto),
  };
}

function exigirVariavel(ambiente: NodeJS.ProcessEnv, nome: string): string {
  const valor = ambiente[nome];
  if (!valor) throw new Error(`Variável de ambiente obrigatória não informada: ${nome}`);
  return valor;
}

function lerPorta(valor: string | undefined): number {
  if (!valor) return PORTA_PADRAO;
  const porta = Number(valor);
  if (!/^\d+$/.test(valor) || porta < 1 || porta > 65535) {
    throw new Error(`API_PORTA inválida: "${valor}". Informe um número inteiro de 1 a 65535.`);
  }
  return porta;
}

function lerProjeto(caminho: string): Projeto {
  const campos = lerObjetoJson(caminho, 'do projeto');

  function invalido(nome: keyof Projeto): Error {
    return new Error(`Campo obrigatório "${nome}" ausente ou inválido no arquivo do projeto: ${caminho}`);
  }

  function exigirCampo(nome: keyof Projeto): string {
    const valor = campos[nome];
    if (typeof valor !== 'string' || !valor) throw invalido(nome);
    return valor;
  }

  function lerTeto(): number {
    const valor = campos.tetoPorSalaUsd ?? TETO_PADRAO_USD;
    if (typeof valor !== 'number' || !Number.isFinite(valor) || valor <= 0) throw invalido('tetoPorSalaUsd');
    return valor;
  }

  const projeto: Projeto = {
    id: exigirCampo('id'),
    nome: exigirCampo('nome'),
    repositorio: exigirCampo('repositorio'),
    branch: exigirCampo('branch'),
    receita: exigirCampo('receita'),
    modelo: campos.modelo === undefined ? MODELO_PADRAO : exigirCampo('modelo'),
    tetoPorSalaUsd: lerTeto(),
  };
  if (!FORMATO_DO_ID.test(projeto.id)) {
    throw new Error(
      `Campo "id" inválido no arquivo do projeto: "${projeto.id}". ` +
        'Use de 1 a 20 caracteres entre letras minúsculas, números e hífen.',
    );
  }
  return projeto;
}
