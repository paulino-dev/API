import { ateDesistir } from '../com-limite.js';
import { gravarSaida, type Executor, type Gravador, type Resultado } from '../comando.js';

export const USUARIO_DA_SALA = { nome: 'sala', uid: 1500 } as const;
export const REDE_DAS_SALAS = { nome: 'apibr0', prefixo: '10.77.0.' } as const;
export const PERFIL_DA_SALA = 'api-sala';

// Quem é root na VM poderia assumir o endereço de outra e receber o que é dela. Com os filtros, o Incus reserva um endereço para
// a VM antes de ela ligar e derruba o que sair dela com outro. As demais chaves são as do perfil, repetidas porque a cópia de um
// snapshot não as junta (infra/preparar-host.sh).
const PLACA = 'eth0';
const PLACA_PROTEGIDA = {
  type: 'nic', network: REDE_DAS_SALAS.nome, name: PLACA, 'security.port_isolation': 'true',
  'security.mac_filtering': 'true', 'security.ipv4_filtering': 'true',
};
export interface OpcoesDaVm { semSePassarPorOutra?: boolean } // para a VM em que roda, como root, o que um agente escreveu

const INTERVALO_DO_AGENTE_MS = 1000;
const LINHAS_DA_SAIDA_NO_ERRO = 20;
// Folgado, porque com o disco saturado uma listagem normal já passou de 10 s.
const LIMITE_DA_LEITURA_MS = 60_000;
const LIMITE_DA_PAUSA_MS = 60_000; // congelar e descongelar levam menos de um segundo
const LIMITE_DA_CONFIGURACAO_MS = 30_000; // com a VM congelada, leva uns 4 s
const LIMITE_DO_NOME_MS = 60_000; // trocar o nome não copia nada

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
  arquivoDeAmbiente?: string; // na VM, lido antes do comando; o que ele define não aparece em nenhum argumento
  limiteMs?: number; // ao vencer, o comando é encerrado na VM
}

export class ErroDoIncus extends Error {
  constructor(mensagem: string, readonly resultado: Resultado) {
    super(mensagem);
    this.name = 'ErroDoIncus';
  }
}

// Só os campos usados do que o `incus query` devolve.
interface InstanciaDaCli {
  name: string;
  status: string;
  config: Record<string, string> | null;
}
interface PerfilDaCli {
  devices?: Record<string, { type?: string; path?: string; pool?: string }>;
}
type EstadoDaCli = {
  network: Record<string, { addresses: { family: string; address: string }[] }> | null;
} | null;

export class ClienteIncus {
  private listagem: Promise<InstanciaIncus[]> | undefined;

  constructor(private readonly executor: Executor, private readonly gravador: Gravador = gravarSaida) {}

  /**
   * Um cliente que, ao desistir, não começa mais nada nem espera os comandos em andamento numa VM. O que cria ou muda uma
   * instância ele espera: até terminar, o Incus recusaria removê-la.
   */
  ateDesistir(desistir: AbortSignal): ClienteIncus {
    return new ClienteIncus(async (...chamada) => {
      desistir.throwIfAborted();
      const [, [operacao]] = chamada;
      if (operacao === 'exec' || operacao === 'file') return ateDesistir(desistir, () => this.executor(...chamada));
      const resultado = await this.executor(...chamada);
      desistir.throwIfAborted();
      return resultado;
    }, this.gravador);
  }

  /** `config` já nasce com a instância: se quem a criou parar no meio, ainda se sabe de quem ela é. */
  async lancarVm(imagem: string, nome: string, config: Record<string, string> = {}, opcoes: OpcoesDaVm = {}): Promise<void> {
    await this.exigir(['launch', imagem, nome, '--vm', '--profile', PERFIL_DA_SALA, ...argumentosDaConfig(config), ...argumentosDaPlaca(opcoes)]);
  }

  async copiar(origem: string, destino: string, config: Record<string, string> = {}, opcoes: OpcoesDaVm = {}): Promise<void> {
    await this.exigir(['copy', origem, destino, ...argumentosDaConfig(config), ...argumentosDaPlaca(opcoes)]);
  }

  /** Desfaz `semSePassarPorOutra`. Só a instância parada. */
  async voltarAPlacaDoPerfil(nome: string): Promise<void> {
    await this.exigir(['config', 'device', 'remove', nome, PLACA], LIMITE_DA_CONFIGURACAO_MS);
  }

  /** Só a instância parada. */
  async renomear(nome: string, novo: string): Promise<void> {
    await this.exigir(['rename', nome, novo], LIMITE_DO_NOME_MS);
  }

  async criarSnapshot(nome: string, snapshot: string): Promise<void> {
    await this.exigir(['snapshot', 'create', nome, snapshot]);
  }

  async iniciar(nome: string): Promise<void> {
    await this.exigir(['start', nome]);
  }

  async parar(nome: string, limiteMs?: number): Promise<void> {
    await this.exigir(['stop', nome], limiteMs);
  }

  /** Ao contrário de `parar`, quem desiste no prazo é o Incus: ele não segue esperando a VM depois de o comando sair. */
  async desligarNoPrazo(nome: string, prazoMs: number): Promise<void> {
    await this.exigir(['stop', nome, '--timeout', String(Math.ceil(prazoMs / 1000))], prazoMs + TOLERANCIA_DO_EXEC_MS);
  }

  /** Como tirar da tomada. */
  async desligarAForca(nome: string, limiteMs: number): Promise<void> {
    await this.exigir(['stop', nome, '--force'], limiteMs);
  }

  async pausar(nome: string): Promise<void> {
    await this.exigir(['pause', nome], LIMITE_DA_PAUSA_MS);
  }

  async retomar(nome: string): Promise<void> {
    await this.exigir(['resume', nome], LIMITE_DA_PAUSA_MS);
  }

  async remover(nome: string, limiteMs?: number): Promise<void> {
    await this.exigir(['delete', nome, '--force'], limiteMs);
  }

  async definirConfig(nome: string, chave: string, valor: string): Promise<void> {
    await this.exigir(['config', 'set', nome, `${chave}=${valor}`], LIMITE_DA_CONFIGURACAO_MS);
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

  /** O que as VMs desta plataforma têm, e uma qualquer com o mesmo nome não teria. */
  async tracos(nome: string): Promise<{ daSala: boolean; snapshots: string[] }> {
    const { type, profiles } = await this.consultar<{ type?: string; profiles?: string[] }>(`/1.0/instances/${nome}`);
    const snapshots = await this.consultar<string[]>(`/1.0/instances/${nome}/snapshots`); // o endereço de cada um
    return {
      daSala: type === 'virtual-machine' && Boolean(profiles?.includes(PERFIL_DA_SALA)),
      snapshots: snapshots.map((endereco) => endereco.replace(/\?.*$/, '').split('/').at(-1)!),
    };
  }

  /** Do armazenamento das salas. `copiaInteira`: nele, uma cópia não divide com a original o que têm em comum. */
  async espaco(): Promise<{ livreEmBytes: number; copiaInteira: boolean } | undefined> {
    const { devices = {} } = await this.consultar<PerfilDaCli>(`/1.0/profiles/${PERFIL_DA_SALA}`);
    const pool = Object.values(devices).find(({ type, path }) => type === 'disk' && path === '/')?.pool;
    if (!pool) return undefined;
    const { driver } = await this.consultar<{ driver?: string }>(`/1.0/storage-pools/${pool}`);
    const { space } = await this.consultar<{ space?: { used?: number; total?: number } }>(`/1.0/storage-pools/${pool}/resources`);
    return space?.total ? { livreEmBytes: space.total - (space.used ?? 0), copiaInteira: driver === 'dir' } : undefined;
  }

  async ipv4(nome: string): Promise<string | undefined> {
    return (await this.listar()).find((instancia) => instancia.nome === nome)?.ipv4;
  }

  async aguardarAgente(nome: string, limiteMs: number, desistir?: AbortSignal): Promise<void> {
    const argumentos = ['exec', nome, '--', 'true'];
    const prazo = Date.now() + limiteMs;
    for (;;) {
      const resultado = await this.incus(argumentos);
      desistir?.throwIfAborted();
      if (resultado.codigo === 0) return;
      if (Date.now() >= prazo) {
        throw this.falha(`O agente da VM não respondeu em ${limiteMs} ms`, argumentos, resultado);
      }
      await new Promise((resolver) => setTimeout(resolver, INTERVALO_DO_AGENTE_MS));
    }
  }

  executar(nome: string, comando: string, opcoes: OpcoesDeExecucao = {}): Promise<Resultado> {
    return this.incus(argumentosDoExec(nome, comando, opcoes), limiteLocal(opcoes.limiteMs));
  }

  /** Grava em `destino`, que não pode existir, os bytes que o comando escrever. Lança se ele falhar ou passar do limite. */
  async gravarSaida(
    nome: string, comando: string, destino: string, limiteEmBytes: number, opcoes: OpcoesDeExecucao & { limiteMs: number },
  ): Promise<void> {
    const limites = { bytes: limiteEmBytes, ms: limiteLocal(opcoes.limiteMs)! };
    const resultado = await this.gravador('incus', argumentosDoExec(nome, comando, opcoes), destino, limites);
    if (resultado.codigo === 0) return;
    const detalhe = resultado.erro.trim() || `código ${resultado.codigo}`;
    throw new ErroDoIncus(`Falha no comando "${comando}" na VM ${nome}: ${detalhe}`, resultado);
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

  async enviarArquivo(nome: string, origem: string, destinoNaVm: string, limiteMs?: number): Promise<void> {
    // `destinoNaVm` é absoluto, então a barra já separa o nome da instância.
    await this.exigir(['file', 'push', origem, `${nome}${destinoNaVm}`], limiteMs);
  }

  private async consultarInstancias(): Promise<InstanciaIncus[]> {
    // Sem o estado: `incus list` o traz de todas, e espera mais de 4 s pelo agente de cada VM congelada.
    const instancias = await this.consultar<InstanciaDaCli[]>('/1.0/instances?recursion=1');
    return Promise.all(instancias.map(async ({ name, status, config }) => ({
      nome: name, status, config, ipv4: status === 'Running' ? await this.consultarIpv4(name) : undefined,
    })));
  }

  private async consultarIpv4(nome: string): Promise<string | undefined> {
    try {
      return lerIpv4(await this.consultar<EstadoDaCli>(`/1.0/instances/${nome}/state`));
    } catch (erro) {
      if (/not found/i.test((erro as Error).message)) return undefined; // removida depois da primeira consulta
      throw erro;
    }
  }

  private async consultar<T>(caminho: string): Promise<T> {
    const argumentos = ['query', caminho];
    const resultado = await this.incus(argumentos, LIMITE_DA_LEITURA_MS);
    if (resultado.codigo !== 0) throw this.falha('Falha no Incus', argumentos, resultado);
    return JSON.parse(resultado.saida) as T;
  }

  private incus(argumentos: string[], limiteMs?: number): Promise<Resultado> {
    return this.executor('incus', argumentos, undefined, limiteMs);
  }

  // Para o que muda o Incus.
  private async exigir(argumentos: string[], limiteMs?: number): Promise<void> {
    const resultado = await this.incus(argumentos, limiteMs);
    // Uma listagem iniciada antes da mudança pode não trazê-la; quem listar agora precisa de outra.
    this.listagem = undefined;
    if (resultado.codigo !== 0) throw this.falha('Falha no Incus', argumentos, resultado);
  }

  private falha(motivo: string, argumentos: string[], resultado: Resultado): ErroDoIncus {
    const detalhe = resultado.erro.trim() || resultado.saida.trim() || `código ${resultado.codigo}`;
    return new ErroDoIncus(`${motivo} (incus ${argumentos.join(' ')}): ${detalhe}`, resultado);
  }
}

const argumentosDaConfig = (config: Record<string, string>) =>
  Object.entries(config).flatMap(([chave, valor]) => ['--config', `${chave}=${valor}`]);

const argumentosDaPlaca = ({ semSePassarPorOutra }: OpcoesDaVm) =>
  semSePassarPorOutra ? Object.entries(PLACA_PROTEGIDA).flatMap(([chave, valor]) => ['--device', `${PLACA},${chave}=${valor}`]) : [];

function lerIpv4(estado: EstadoDaCli): string | undefined {
  // A VM também tem loopback e as redes do Docker de dentro dela.
  return Object.values(estado?.network ?? {})
    .flatMap((rede) => rede.addresses)
    .find((e) => e.family === 'inet' && e.address.startsWith(REDE_DAS_SALAS.prefixo))?.address;
}

function argumentosDoExec(nome: string, comando: string, opcoes: OpcoesDeExecucao): string[] {
  const argumentos = ['exec', nome];
  const ambiente: [string, string][] = [];
  const { arquivoDeAmbiente } = opcoes;
  const comandoNaVm = ['bash', '-lc', arquivoDeAmbiente ? `set -a; . ${arquivoDeAmbiente} || exit 1; set +a\n${comando}` : comando];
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
  return [...argumentos, '--', ...comandoNaVm];
}

function limiteLocal(limiteMs: number | undefined): number | undefined {
  return limiteMs && limiteMs + TOLERANCIA_DO_EXEC_MS;
}
