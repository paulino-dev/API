import { randomBytes } from 'node:crypto';
import { linkSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const NOME = 'segredo-do-agente';
const FORMATO = /^[0-9a-f]{64}\n?$/; // 32 bytes

/**
 * O segredo de onde saem os tokens das salas, criado na primeira subida. Não pode ser a senha de login: quem lê o
 * token dentro da VM testaria senhas contra ele, sem limite de tentativas.
 */
export function obterSegredo(pastaDeDados: string): Buffer {
  const arquivo = join(pastaDeDados, NOME);
  const conteudo = ler(arquivo) ?? criar(pastaDeDados, arquivo);
  if (!FORMATO.test(conteudo)) {
    throw new Error(
      `O arquivo do segredo do agente está vazio ou inválido: ${arquivo}. Apague-o para a plataforma criar outro. ` +
        'As salas abertas precisarão ser encerradas e abertas de novo.',
    );
  }
  return Buffer.from(conteudo.trim(), 'hex');
}

function ler(arquivo: string): string | undefined {
  try {
    return readFileSync(arquivo, 'utf8');
  } catch (erro) {
    if ((erro as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw erro;
  }
}

/** Escreve à parte e só então dá o nome: ninguém lê pela metade, e o que já existe não é substituído. */
function criar(pasta: string, arquivo: string): string {
  mkdirSync(pasta, { recursive: true, mode: 0o700 });
  const temporario = `${arquivo}.${randomBytes(6).toString('hex')}.tmp`;
  try {
    writeFileSync(temporario, `${randomBytes(32).toString('hex')}\n`, { mode: 0o600, flag: 'wx', flush: true });
    linkSync(temporario, arquivo);
  } catch (erro) {
    if ((erro as NodeJS.ErrnoException).code !== 'EEXIST') throw erro; // outra subida criou antes: vale o dela
  } finally {
    rmSync(temporario, { force: true });
  }
  return readFileSync(arquivo, 'utf8');
}
