import { readFileSync } from 'node:fs';

export interface Projeto {
  id: string;
  nome: string;
  repositorio: string;
  branch: string;
  receita: string;
}

export interface Configuracao {
  porta: number;
  usuario: string;
  senha: string;
  tokenDoGitHub: string;
  pastaDeDados: string;
  projeto: Projeto;
}

const PORTA_PADRAO = 8080;
const PASTA_DE_DADOS_PADRAO = './dados';
// O id entra no nome da instância Incus.
const FORMATO_DO_ID = /^[a-z0-9-]{1,20}$/;

export function carregarConfiguracao(ambiente: NodeJS.ProcessEnv, caminhoDoProjeto: string): Configuracao {
  return {
    porta: lerPorta(ambiente.API_PORTA),
    usuario: exigirVariavel(ambiente, 'API_USUARIO'),
    senha: exigirVariavel(ambiente, 'API_SENHA'),
    tokenDoGitHub: exigirVariavel(ambiente, 'GITHUB_TOKEN'),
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
  const dados = lerJson(caminho);
  if (typeof dados !== 'object' || dados === null || Array.isArray(dados)) {
    throw new Error(`O arquivo do projeto deve conter um objeto JSON: ${caminho}`);
  }
  const campos = dados as Record<string, unknown>;

  function exigirCampo(nome: keyof Projeto): string {
    const valor = campos[nome];
    if (typeof valor !== 'string' || !valor) {
      throw new Error(`Campo obrigatório "${nome}" ausente ou inválido no arquivo do projeto: ${caminho}`);
    }
    return valor;
  }

  const projeto: Projeto = {
    id: exigirCampo('id'),
    nome: exigirCampo('nome'),
    repositorio: exigirCampo('repositorio'),
    branch: exigirCampo('branch'),
    receita: exigirCampo('receita'),
  };
  if (!FORMATO_DO_ID.test(projeto.id)) {
    throw new Error(
      `Campo "id" inválido no arquivo do projeto: "${projeto.id}". ` +
        'Use de 1 a 20 caracteres entre letras minúsculas, números e hífen.',
    );
  }
  return projeto;
}

function lerJson(caminho: string): unknown {
  let texto: string;
  try {
    texto = readFileSync(caminho, 'utf8');
  } catch (erro) {
    throw new Error(`Não foi possível ler o arquivo do projeto: ${caminho}`, { cause: erro });
  }
  try {
    return JSON.parse(texto);
  } catch (erro) {
    throw new Error(`O arquivo do projeto não é um JSON válido: ${caminho}`, { cause: erro });
  }
}
