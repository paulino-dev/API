import { exigirVariavel } from '../config.js';
import { lerObjetoJson } from '../json.js';
import { ErroDeProjeto, type DadosDoProjeto, type Projetos } from './projetos.js';

const MODELO_PADRAO = 'claude-opus-5-6';
const TETO_PADRAO_USD = 10;

/** Leva para o banco o projeto que, até a fatia 2, ficava em arquivo e no `.env`. Devolve o que dizer a quem importa. */
export async function importarProjeto(projetos: Projetos, caminho: string, ambiente: NodeJS.ProcessEnv): Promise<string> {
  const { id, nome, repositorio, branch, receita, modelo, tetoPorSalaUsd, dadosFicticios, demonstracao } =
    lerObjetoJson(caminho, 'do projeto') as unknown as DadosDoProjeto; // `criar` confere os tipos
  // Antes das chaves: depois da primeira vez, elas podem já ter saído do `.env`.
  if (await projetos.obter(id)) return `O projeto "${id}" já existe no banco. Nada foi alterado.`;
  const github = exigirVariavel(ambiente, 'GITHUB_TOKEN');
  const anthropic = exigirVariavel(ambiente, 'ANTHROPIC_API_KEY');
  try {
    await projetos.criar({
      id, nome, repositorio, branch, receita, dadosFicticios, demonstracao, github, anthropic,
      modelo: modelo ?? MODELO_PADRAO,
      tetoPorSalaUsd: tetoPorSalaUsd ?? TETO_PADRAO_USD,
    });
  } catch (erro) {
    if (!(erro instanceof ErroDeProjeto) || !erro.campo) throw erro;
    throw new Error(`O projeto não foi importado. Campo "${erro.campo}": ${erro.message}`);
  }
  return `Projeto "${id}" importado, com as chaves cifradas. Confira se a plataforma sobe com ele (npm run iniciar). ` +
    `Depois, as três fontes podem ser apagadas: o arquivo ${caminho}, e GITHUB_TOKEN e ANTHROPIC_API_KEY no .env.`;
}
