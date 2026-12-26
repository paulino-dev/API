import type { Executor, Resultado } from '../comando.js';

type Configuracao = [chave: string, valor: string][];

// Sem isto, uma chave recusada faria o git usar as credenciais pessoais de quem roda a plataforma
// ou esperar por uma senha.
const SEM_CREDENCIAIS: Configuracao = [['credential.helper', '']];

const codificar = (chave: string) => Buffer.from(`x-access-token:${chave}`).toString('base64');

/** O valor do cabeçalho `Authorization` com que o GitHub aceita a chave no protocolo do git. */
export function autorizacao(chave: string): string {
  return `Basic ${codificar(chave)}`;
}

/** O git da workstation. A chave só vai nas chamadas de rede. `configuracao` vale para todas. */
export function criarGit(executor: Executor, chave: string, configuracao: Configuracao = []) {
  const local: Configuracao = [...SEM_CREDENCIAIS, ...configuracao];
  const deRede: Configuracao = [
    ...local,
    // Desiste de uma transferência parada: menos de 1000 bytes/s durante 60 s.
    ['http.lowSpeedLimit', '1000'],
    ['http.lowSpeedTime', '60'],
  ];
  if (chave) deRede.push(['http.extraHeader', `Authorization: ${autorizacao(chave)}`]);

  // A configuração vai pelo ambiente porque os argumentos do git ficam visíveis no `ps`.
  function executar(configuracoes: Configuracao, argumentos: string[]): Promise<Resultado> {
    const ambiente: Record<string, string> = {
      GIT_TERMINAL_PROMPT: '0',
      GIT_ASKPASS: '',
      GIT_CONFIG_GLOBAL: '/dev/null', // a configuração pessoal poderia trazer ganchos, filtros ou outro destino
      GIT_CONFIG_NOSYSTEM: '1',
      GIT_CONFIG_COUNT: String(configuracoes.length),
    };
    for (const [i, [nome, valor]] of configuracoes.entries()) {
      ambiente[`GIT_CONFIG_KEY_${i}`] = nome;
      ambiente[`GIT_CONFIG_VALUE_${i}`] = valor;
    }
    return executor('git', argumentos, ambiente);
  }

  return {
    git: (...argumentos: string[]) => executar(local, argumentos),
    gitNaRede: (...argumentos: string[]) => executar(deRede, argumentos),
    ocultarChave: (texto: string) =>
      chave ? texto.replaceAll(codificar(chave), '***').replaceAll(chave, '***') : texto,
  };
}
