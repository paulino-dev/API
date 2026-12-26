import { comLimite } from '../com-limite.js';
import { conferirAcesso, conferirBranch, type AcessoConferido, type SituacaoDaBranch } from '../github/acesso.js';

export interface ChavesInformadas { github?: string; anthropic?: string }

/** O que vai ser salvo e, disso, o que é diferente do que já estava. */
export interface ACadastrar {
  repositorio: string;
  branch: string;
  mudou: ('repositorio' | 'branch' | 'github' | 'anthropic')[];
}

/** `impede`: precisa ser corrigido antes de salvar. Os outros são só para avisar quem salvou. */
export interface Problema { campo: 'github' | 'anthropic' | 'branch'; erro: string; impede: boolean }

const LIMITE_MS = 5000; // quem salva está esperando
const MODELOS_DA_ANTHROPIC = 'https://api.anthropic.com/v1/models?limit=1'; // aceita a chave sem gastar nada
const FORMATOS = { github: /^(?:gh[a-z]_|github_pat_)/, anthropic: /^sk-ant-/ };

const recusa = (campo: Problema['campo'], erro: string): Problema => ({ campo, erro, impede: true });
const naoConferida = (campo: Problema['campo'], qual: string): Problema => (
  { campo, erro: `Não foi possível conferir ${qual} agora.`, impede: false }
);

/** As coladas no campo da outra, pelo formato. */
export function chavesTrocadas({ github = '', anthropic = '' }: ChavesInformadas): Problema[] {
  return [
    ...(FORMATOS.anthropic.test(github) ? [recusa('github', 'Esta é uma chave da Anthropic. Cole aqui a do GitHub.')] : []),
    ...(FORMATOS.github.test(anthropic) ? [recusa('anthropic', 'Esta é uma chave do GitHub. Cole aqui a da Anthropic.')] : []),
  ];
}

/**
 * Pergunta ao GitHub e à Anthropic se o que mudou serve. Nunca lança, e o serviço que não responde não impede salvar. O
 * endereço do repositório precisa já ter sido conferido: a chave é enviada a ele. `acesso`: o que o GitHub disse da chave,
 * se disse, para não perguntar de novo depois de salvar.
 */
export async function conferirCadastro(
  { repositorio, branch, mudou }: ACadastrar, chaves: ChavesInformadas,
): Promise<{ problemas: Problema[]; acesso?: AcessoConferido }> {
  const trocadas = chavesTrocadas(chaves);
  if (trocadas.length > 0) return { problemas: trocadas };

  const { github, anthropic } = chaves;
  const outroAcesso = mudou.includes('github') || mudou.includes('repositorio');
  const outraBranch = mudou.includes('branch') || mudou.includes('repositorio');
  const [doGithub, daAnthropic] = await Promise.all([
    github !== undefined && (outroAcesso || outraBranch) ? conferirGithub(repositorio, branch, github, outroAcesso, outraBranch) : { problemas: [], acesso: undefined },
    anthropic !== undefined && mudou.includes('anthropic') ? conferirAnthropic(anthropic) : [],
  ]);
  const semChave = github === undefined && outraBranch
    ? [{ campo: 'branch' as const, erro: 'A branch não foi conferida, porque falta a chave do GitHub.', impede: false }] : [];
  return { problemas: [...doGithub.problemas, ...semChave, ...daAnthropic], ...(doGithub.acesso && { acesso: doGithub.acesso }) };
}

async function conferirGithub(
  repositorio: string, branch: string, chave: string, outroAcesso: boolean, outraBranch: boolean,
): Promise<{ problemas: Problema[]; acesso?: AcessoConferido }> {
  const [acesso, situacao] = await Promise.all([
    outroAcesso ? comLimite(LIMITE_MS, () => conferirAcesso(repositorio, chave), () => 'desconhecida' as const) : undefined,
    comLimite<SituacaoDaBranch>(LIMITE_MS, () => conferirBranch(repositorio, branch, chave), () => 'desconhecida'),
  ]);
  if (acesso === 'recusada') {
    const erro = situacao === 'sem-acesso' ? 'Esta chave não tem acesso ao repositório, ou ele não existe.' : 'O GitHub não aceitou esta chave.';
    return { problemas: [recusa('github', erro)] };
  }
  const problemas: Problema[] = [
    ...(acesso === 'desconhecida' ? [naoConferida('github', 'a chave do GitHub')] : []),
    ...(situacao === 'nao-existe' ? [{ campo: 'branch' as const, erro: 'Esta branch não existe no repositório.', impede: outraBranch }] : []),
    ...(situacao !== 'existe' && situacao !== 'nao-existe' && outraBranch ? [naoConferida('branch', 'a branch')] : []),
  ];
  return { problemas, ...(acesso && acesso !== 'desconhecida' && { acesso: { repositorio, chave, permissao: acesso } }) };
}

async function conferirAnthropic(chave: string): Promise<Problema[]> {
  let status: number | undefined;
  try {
    const resposta = await fetch(MODELOS_DA_ANTHROPIC, {
      headers: { 'x-api-key': chave, 'anthropic-version': '2023-06-01' },
      redirect: 'manual', // a chave não pode ir a outro endereço
      signal: AbortSignal.timeout(LIMITE_MS),
    });
    status = resposta.status;
    await resposta.body?.cancel();
  } catch {
    // Sem resposta, não se sabe.
  }
  if (status === 401) return [recusa('anthropic', 'A Anthropic não aceitou esta chave.')];
  return status === 200 ? [] : [naoConferida('anthropic', 'a chave da Anthropic')];
}
