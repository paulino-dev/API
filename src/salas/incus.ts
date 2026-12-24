import type { Executor, Resultado } from '../comando.js';

export const USUARIO_DA_SALA = { nome: 'sala', uid: 1500 } as const;
export const REDE_DAS_SALAS = { nome: 'apibr0', prefixo: '10.77.0.' } as const;
export const PERFIL_DA_SALA = 'api-sala';

const INTERVALO_DO_AGENTE_MS = 1000;
const LINHAS_DA_SAIDA_NO_ERRO = 20;
// Folgado, porque com o disco saturado uma listagem normal já passou de 10 s.
const LIMITE_DA_LEITURA_MS = 60_000;

// Depois do limite de um comando: o que ele tem para terminar sozinho antes do SIGKILL e, por
// fim, o que se espera do `incus exec` antes de encerrá-lo também.
const TOLERANCIA_NA_VM_S = 10;
const TOLERANCIA_DO_EXEC_MS = 30_000;

// `config` é nulo enquanto o Incus cria ou remove a instância.
export interface InstanciaIncus {
  nome: string;
  status: string;
  config: Record<string, string> | null;
  ipv4?: string; // na rede das salas
}
export interface OpcoesDeExecucao {
  comoSala?: boolean;
  pasta?: string;
  ambiente?: Record<string, string>;
  limiteMs?: number; // ao vencer, o comando é encerrado na VM
}

export class ErroDoIncus extends Error {
  constructor(mensagem: string, readonly resultado: Resultado) {
    super(mensagem);
    this.name = 'ErroDoIncus';
  }
}

// Só os campos usados de `incus list --format json`.
interface InstanciaDaCli {
  name: string;
  status: string;
  config: Record<string, string> | null;
  state: {
    network: Record<string, { addresses: { family: string; address: string }[] }> | null;
  } | null;
}

export class ClienteIncus {
  private listagem: Promise<InstanciaIncus[]> | undefined;

  constructor(private readonly executor: Executor) {}

  async lancarVm(imagem: string, nome: string): Promise<void> {
    await this.exigir(['launch', imagem, nome, '--vm', '--profile', PERFIL_DA_SALA]);
  }

  async copiar(origem: string, destino: string): Promise<void> {
    await this.exigir(['copy', origem, destino]);
  }

  async criarSnapshot(nome: string, snapshot: string): Promise<void> {
    await this.exigir(['snapshot', 'create', nome, snapshot]);
  }

  async iniciar(nome: string): Promise<void> {
    await this.exigir(['start', nome]);
  }

  async parar(nome: string): Promise<void> {
    await this.exigir(['stop', nome]);
  }

  async pausar(nome: string): Promise<void> {
    await this.exigir(['pause', nome]);
  }

  async retomar(nome: string): Promise<void> {
    await this.exigir(['resume', nome]);
  }

  async remover(nome: string): Promise<void> {
    await this.exigir(['delete', nome, '--force']);
  }

  async definirConfig(nome: string, chave: string, valor: string): Promise<void> {
    await this.exigir(['config', 'set', nome, `${chave}=${valor}`]);
  }

  // Quem chega durante uma listagem a compartilha: com o Incus travado, os processos se acumulariam.
  listar(): Promise<InstanciaIncus[]> {
    if (this.listagem) return this.listagem;
    const nova = this.consultarInstancias().finally(() => {
      if (this.listagem === nova) this.listagem = undefined;
    });
    this.listagem = nova;
    return nova;
  }

  async ipv4(nome: string): Promise<string | undefined> {
    return (await this.listar()).find((instancia) => instancia.nome === nome)?.ipv4;
  }

  async aguardarAgente(nome: string, limiteMs: number): Promise<void> {
    const argumentos = ['exec', nome, '--', 'true'];
    const prazo = Date.now() + limiteMs;
    for (;;) {
      const resultado = await this.incus(argumentos);
      if (resultado.codigo === 0) return;
      if (Date.now() >= prazo) {
        throw this.falha(`O agente da VM não respondeu em ${limiteMs} ms`, argumentos, resultado);
      }
      await new Promise((resolver) => setTimeout(resolver, INTERVALO_DO_AGENTE_MS));
    }
  }

  executar(nome: string, comando: string, opcoes: OpcoesDeExecucao = {}): Promise<Resultado> {
    const argumentos = ['exec', nome];
    const ambiente: [string, string][] = [];
    const comandoNaVm = ['bash', '-lc', comando];
    if (opcoes.comoSala) {
      const uid = String(USUARIO_DA_SALA.uid);
      // O `--user` do `incus exec` não carrega os grupos suplementares (como o `docker`); o `setpriv` carrega.
      comandoNaVm.unshift('setpriv', '--reuid', uid, '--regid', uid, '--init-groups');
      // O `incus exec` não define o HOME do usuário escolhido.
      ambiente.push(['HOME', `/home/${USUARIO_DA_SALA.nome}`]);
    }
    // Encerrar só o `incus exec` deixaria o comando rodando na VM; o `timeout` alcança também os filhos dele.
    if (opcoes.limiteMs !== undefined) {
      comandoNaVm.unshift('timeout', `--kill-after=${TOLERANCIA_NA_VM_S}`, String(opcoes.limiteMs / 1000));
    }
    if (opcoes.pasta) argumentos.push('--cwd', opcoes.pasta);
    ambiente.push(...Object.entries(opcoes.ambiente ?? {}));
    for (const [variavel, valor] of ambiente) argumentos.push('--env', `${variavel}=${valor}`);
    const limiteLocalMs = opcoes.limiteMs && opcoes.limiteMs + TOLERANCIA_DO_EXEC_MS;
    return this.incus([...argumentos, '--', ...comandoNaVm], limiteLocalMs);
  }

  // Como `executar`, mas lança quando o comando termina com código diferente de 0. Devolve a saída padrão.
  async executarComSucesso(nome: string, comando: string, opcoes: OpcoesDeExecucao = {}): Promise<string> {
    const { limiteMs = Infinity } = opcoes;
    const inicio = Date.now();
    const resultado = await this.executar(nome, comando, opcoes);
    if (resultado.codigo === 0) return resultado.saida;
    // O código do `timeout` (124 ou 137) não serve para distinguir: o próprio comando pode devolvê-lo.
    if (Date.now() - inicio >= limiteMs) {
      const saida = [resultado.saida, resultado.erro]
        .map((texto) => texto.trim().split('\n').slice(-LINHAS_DA_SAIDA_NO_ERRO).join('\n'))
        .filter(Boolean)
        .join('\n');
      const fim = saida ? `. Fim da saída:\n${saida}` : '';
      throw new ErroDoIncus(`O comando "${comando}" não terminou em ${limiteMs / 1000} s na VM ${nome}${fim}`, resultado);
    }
    const detalhe =
      resultado.erro.trim() ||
      resultado.saida.trim().split('\n').slice(-LINHAS_DA_SAIDA_NO_ERRO).join('\n') ||
      `código ${resultado.codigo}`;
    throw new ErroDoIncus(`Falha no comando "${comando}" na VM ${nome}: ${detalhe}`, resultado);
  }

  async enviarArquivo(nome: string, origem: string, destinoNaVm: string): Promise<void> {
    // `destinoNaVm` é absoluto, então a barra já separa o nome da instância.
    await this.exigir(['file', 'push', origem, `${nome}${destinoNaVm}`]);
  }

  private async consultarInstancias(): Promise<InstanciaIncus[]> {
    const argumentos = ['list', '--format', 'json'];
    const resultado = await this.incus(argumentos, LIMITE_DA_LEITURA_MS);
    if (resultado.codigo !== 0) throw this.falha('Falha no Incus', argumentos, resultado);
    const instancias = JSON.parse(resultado.saida) as InstanciaDaCli[];
    return instancias.map(({ name, status, config, state }) => ({ nome: name, status, config, ipv4: lerIpv4(state) }));
  }

  private incus(argumentos: string[], limiteMs?: number): Promise<Resultado> {
    return this.executor('incus', argumentos, undefined, limiteMs);
  }

  // Para o que muda o Incus.
  private async exigir(argumentos: string[]): Promise<void> {
    const resultado = await this.incus(argumentos);
    // Uma listagem iniciada antes da mudança pode não trazê-la; quem listar agora precisa de outra.
    this.listagem = undefined;
    if (resultado.codigo !== 0) throw this.falha('Falha no Incus', argumentos, resultado);
  }

  private falha(motivo: string, argumentos: string[], resultado: Resultado): ErroDoIncus {
    const detalhe = resultado.erro.trim() || resultado.saida.trim() || `código ${resultado.codigo}`;
    return new ErroDoIncus(`${motivo} (incus ${argumentos.join(' ')}): ${detalhe}`, resultado);
  }
}

function lerIpv4(estado: InstanciaDaCli['state']): string | undefined {
  // A VM também tem loopback e as redes do Docker de dentro dela.
  return Object.values(estado?.network ?? {})
    .flatMap((rede) => rede.addresses)
    .find((e) => e.family === 'inet' && e.address.startsWith(REDE_DAS_SALAS.prefixo))?.address;
}
