import { readFileSync } from 'node:fs';
import { conferirDemonstracao, type Demonstracao } from '../agente/src/receita.ts';

export type { Demonstracao } from '../agente/src/receita.ts';

// O arquivo tem senhas: as mensagens citam o campo, nunca o conteúdo.
export function lerDemonstracao(caminho: string): Demonstracao {
  let dados: unknown;
  try {
    dados = JSON.parse(readFileSync(caminho, 'utf8'));
  } catch (erro) {
    // Sem `cause`: o erro do JSON.parse traz um trecho do texto.
    const motivo = erro instanceof SyntaxError ? 'O arquivo de demonstração não é um JSON válido'
      : 'Não foi possível ler o arquivo de demonstração';
    throw new Error(`${motivo}: ${caminho}`);
  }

  return conferirDemonstracao(dados, (campo) => new Error(`Campo "${campo}" ausente ou inválido no arquivo de demonstração: ${caminho}`));
}

/** As senhas dos usuários que valem para as salas: os do arquivo do projeto ou, sem ele, os da receita. */
export function senhasDaDemonstracao(arquivo: string | undefined, daReceita?: Demonstracao): string[] {
  try {
    return (arquivo ? lerDemonstracao(arquivo) : daReceita)?.usuarios.map(({ senha }) => senha) ?? [];
  } catch (erro) {
    console.warn('Aviso: os comandos da receita ficam sem as senhas de demonstração. %s', (erro as Error).message);
    return [];
  }
}
