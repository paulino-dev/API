import { randomBytes } from 'node:crypto';
import { chmod, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { Projeto } from '../projetos/projetos.js';
import { comPastaTemporaria } from '../pasta-temporaria.js';
import type { Receita } from '../receita.js';
import {
  DEPENDENCIAS_DIFERENTES,
  ENVIOS,
  INICIO_DO_AGENTE,
  INSTALACAO_DO_AGENTE,
  PREPARO_DO_ENVIO,
  UNIDADE_DO_AGENTE,
} from './agente.js';
import type { CodigoObtido } from './codigo.js';
import { eIdDeSala, lerSala, nomeDaInstancia, paraConfiguracao, resumirFalha } from './configuracao-da-sala.js';
import {
  ErroDeSalaExistente,
  type Endereco,
  type EstadoDaSala,
  type EtapaDaCriacao,
  type GerenteDeSalas,
  type Sala,
  type SalaComEndereco,
} from './gerente.js';
import {
  COMANDO_DE_ATUALIZACAO,
  comandoDeExtracao,
  nomeDaImagemBase,
  PACOTE_NA_VM,
  PASTA_DA_CHEGADA,
  PASTA_DO_PROJETO,
  SNAPSHOT_PRONTO,
} from './imagem-base.js';
import { USUARIO_DA_SALA, type ClienteIncus } from './incus.js';

const LIMITE_DO_AGENTE_MS = 180_000;
const PRAZO_DO_SERVICO_MS = 300_000;
const INTERVALO_DA_PRONTIDAO_MS = 2000;
const LINHAS_DO_REGISTRO = 40;
const PRAZO_DO_AGENTE_MS = 20_000;
const INTERVALO_DO_AGENTE_MS = 500;

const ROTEIRO_NA_VM = '/srv/iniciar-aplicacao.sh';
const UNIDADE_DA_APLICACAO = 'api-app';

const SCRIPT_NA_VM = '/srv/dados-ficticios.sql';
// Só o root entra: o arquivo chega com outro dono, e passa a `sala` já com o modo certo.
const ENVIO_DOS_DADOS = '/srv/envio-de-dados';
const PRAZO_DOS_DADOS_MS = 120_000;

export interface ServicoDoAgente {
  empacotar: (destino: string) => Promise<void>;
  montarAmbiente: (salaId: string) => string; // conteúdo do EnvironmentFile, com a chave e o token
  responde: (host: string, salaId: string) => Promise<boolean>;
}

export interface DependenciasDoGerente {
  incus: ClienteIncus;
  projeto: Projeto;
  receita: Receita;
  obterCodigo: () => Promise<CodigoObtido>;
  verificarProntidao: (endereco: Endereco, caminho: string) => Promise<number | undefined>; // status HTTP
  agente: ServicoDoAgente;
  aoFicarPronta?: (sala: Sala, endereco: Endereco) => void;
  agora?: () => number;
  prazoDoServicoMs?: number; // de cada comando de `servicos`
}

// Uma sala que este processo está montando, ou cuja falha não pôde ser gravada na instância.
interface Montagem {
  sala: Sala;
  cancelada: boolean;
  instanciaCriada: boolean;
  copia: Promise<void>;
}

class MontagemCancelada extends Error {}

export class GerenteIncus implements GerenteDeSalas {
  private readonly incus: ClienteIncus;
  private readonly agora: () => number;
  // Enquanto existir, vale mais que a configuração da instância.
  private montagem: Montagem | undefined;
  private criacaoReservada = false;
  private filaDoCodigo: Promise<unknown> = Promise.resolve();

  constructor(private readonly d: DependenciasDoGerente) {
    this.incus = d.incus;
    this.agora = d.agora ?? Date.now;
  }

  async criar(): Promise<Sala> {
    // A reserva é feita antes de qualquer espera, para duas chamadas simultâneas não passarem.
    if (this.criacaoReservada) throw new ErroDeSalaExistente();
    this.criacaoReservada = true;
    try {
      const salas = await this.listar();
      if (salas.some((sala) => sala.estado !== 'falhou')) throw new ErroDeSalaExistente();
      for (const { id } of salas) await this.destruir(id);

      const montagem: Montagem = {
        sala: {
          id: randomBytes(4).toString('hex'),
          projetoId: this.d.projeto.id,
          branch: this.d.projeto.branch,
          commit: '',
          estado: 'criando',
          etapa: 'vm',
          criadaEm: new Date(this.agora()).toISOString(),
          temposMs: {},
        },
        cancelada: false,
        instanciaCriada: false,
        copia: Promise.resolve(),
      };
      this.montagem = montagem;
      const sala = structuredClone(montagem.sala);
      void this.montar(montagem);
      return sala;
    } finally {
      this.criacaoReservada = false;
    }
  }

  async obter(id: string): Promise<Sala | undefined> {
    if (this.montagem?.sala.id === id) return structuredClone(this.montagem.sala);
    return (await this.listar()).find((sala) => sala.id === id);
  }

  async listar(): Promise<Sala[]> {
    return (await this.listarComEndereco()).map(({ sala }) => sala);
  }

  async listarComEndereco(): Promise<SalaComEndereco[]> {
    const instancias = await this.incus.listar();
    const itens = instancias.flatMap((instancia): SalaComEndereco[] => {
      const sala = lerSala(instancia, this.d.projeto.id);
      if (!sala) return [];
      return [{ sala, endereco: sala.estado === 'pronta' ? this.paraEndereco(instancia.ipv4) : undefined }];
    });
    // A sala em montagem ainda não está pronta; por isso, não tem endereço.
    const emMemoria = this.montagem?.sala;
    if (!emMemoria) return itens;
    return [...itens.filter(({ sala }) => sala.id !== emMemoria.id), { sala: structuredClone(emMemoria) }];
  }

  async pausar(id: string): Promise<void> {
    await this.exigirEstado(id, 'pronta');
    const nome = this.nome(id);
    // O estado muda antes, para ninguém mais ser levado a uma VM congelada.
    await this.gravarNaInstancia(nome, { estado: 'pausada' });
    try {
      await this.incus.pausar(nome);
    } catch (erro) {
      await this.gravarNaInstancia(nome, { estado: 'pronta' }).catch(() => {});
      throw erro;
    }
  }

  async retomar(id: string): Promise<void> {
    await this.exigirEstado(id, 'pausada');
    await this.incus.retomar(this.nome(id));
    await this.gravarNaInstancia(this.nome(id), { estado: 'pronta' });
  }

  async destruir(id: string): Promise<void> {
    if (!eIdDeSala(id)) return;
    const montagem = this.montagem?.sala.id === id ? this.montagem : undefined;
    if (montagem) {
      montagem.cancelada = true;
      // Uma cópia em andamento criaria a instância depois da remoção.
      await Promise.allSettled([montagem.copia]);
    }
    try {
      await this.removerInstancia(this.nome(id));
    } catch (erro) {
      // A montagem já parou: sem isto, a sala ficaria em 'criando' para sempre.
      if (montagem) this.marcarFalha(montagem, erro);
      throw erro;
    }
    if (montagem && this.montagem === montagem) this.montagem = undefined;
  }

  async endereco(id: string): Promise<Endereco | undefined> {
    return (await this.listarComEndereco()).find(({ sala }) => sala.id === id)?.endereco;
  }

  async recuperar(): Promise<void> {
    for (const { id, estado } of await this.listar()) {
      if (estado !== 'criando' || this.montagem?.sala.id === id) continue;
      await this.gravarNaInstancia(this.nome(id), {
        estado: 'falhou',
        motivoDaFalha: 'A plataforma reiniciou durante a criação.',
      });
    }
  }

  // Nunca rejeita: toda falha termina em 'falhou', e a montagem cancelada só para.
  private async montar(montagem: Montagem): Promise<void> {
    try {
      await this.montarVm(montagem);
      await this.montarCodigo(montagem);
      await this.montarServicos(montagem);
      const endereco = await this.montarAplicacao(montagem);
      await this.montarDados(montagem);
      await this.montarAgente(montagem, endereco);
      await this.gravar(montagem, { estado: 'pronta' });
      this.entregarAInstancia(montagem);
      this.avisarQueFicouPronta(montagem, endereco);
    } catch (erro) {
      await this.registrarFalha(montagem, erro);
    }
  }

  private async montarVm(montagem: Montagem): Promise<void> {
    const nome = this.nome(montagem.sala.id);
    const inicio = this.agora();
    const origem = `${nomeDaImagemBase(this.d.projeto.id)}/${SNAPSHOT_PRONTO}`;
    montagem.copia = this.passo(montagem, () => this.incus.copiar(origem, nome));
    await montagem.copia;
    montagem.instanciaCriada = true;
    await this.gravar(montagem, montagem.sala);
    await this.passo(montagem, () => this.incus.iniciar(nome));
    await this.passo(montagem, () => this.incus.aguardarAgente(nome, LIMITE_DO_AGENTE_MS));
    await this.gravarTempo(montagem, 'vm', inicio);
  }

  private async montarCodigo(montagem: Montagem): Promise<void> {
    const nome = this.nome(montagem.sala.id);
    await this.gravar(montagem, { etapa: 'codigo' });
    const inicio = await this.naFilaDoCodigo(async () => {
      const inicio = this.agora();
      const { arquivoTar, commit } = await this.passo(montagem, this.d.obterCodigo);
      try {
        await this.gravar(montagem, { commit });
        await this.passo(montagem, () => this.incus.enviarArquivo(nome, arquivoTar, PACOTE_NA_VM));
      } finally {
        await rm(arquivoTar, { force: true });
      }
      return inicio;
    });
    await this.atualizarCodigo(montagem, nome);
    await this.gravarTempo(montagem, 'codigo', inicio);
  }

  // A imagem base já traz o código compilado: o pacote vai à parte, e só o que mudou é reescrito.
  private async atualizarCodigo(montagem: Montagem, nome: string): Promise<void> {
    const { nome: usuario } = USUARIO_DA_SALA;
    await this.passo(montagem, () =>
      this.incus.executarComSucesso(
        nome,
        `rm -rf ${PASTA_DA_CHEGADA} && install -d -o ${usuario} -g ${usuario} ${PASTA_DA_CHEGADA} && ` +
          comandoDeExtracao(PASTA_DA_CHEGADA, PASTA_DA_CHEGADA),
      ),
    );
    await this.passo(montagem, () =>
      this.incus.executarComSucesso(nome, COMANDO_DE_ATUALIZACAO, { comoSala: true, pasta: PASTA_DO_PROJETO }),
    );
    await this.passo(montagem, () => this.incus.executarComSucesso(nome, `rm -rf ${PASTA_DA_CHEGADA}`));
  }

  private async montarServicos(montagem: Montagem): Promise<void> {
    const nome = this.nome(montagem.sala.id);
    await this.gravar(montagem, { etapa: 'servicos' });
    const inicio = this.agora();
    const limiteMs = this.d.prazoDoServicoMs ?? PRAZO_DO_SERVICO_MS;
    for (const comando of this.d.receita.servicos) {
      await this.passo(montagem, () =>
        this.incus.executarComSucesso(nome, comando, { comoSala: true, pasta: PASTA_DO_PROJETO, limiteMs }),
      );
    }
    await this.gravarTempo(montagem, 'servicos', inicio);
  }

  private async montarAplicacao(montagem: Montagem): Promise<Endereco> {
    const nome = this.nome(montagem.sala.id);
    await this.gravar(montagem, { etapa: 'aplicacao' });
    await this.passo(montagem, () => this.enviarRoteiro(nome));
    const inicio = this.agora();
    const variaveis = Object.entries({ HOME: `/home/${USUARIO_DA_SALA.nome}`, ...this.d.receita.variaveis })
      .map(([variavel, valor]) => `--setenv ${escaparParaShell(`${variavel}=${valor}`)}`)
      .join(' ');
    // O `dotnet watch` ignora o SIGTERM e o SIGINT: cada reinício espera este prazo inteiro, até o SIGKILL.
    await this.passo(montagem, () =>
      this.incus.executarComSucesso(
        nome,
        `systemd-run --unit ${UNIDADE_DA_APLICACAO} --uid ${USUARIO_DA_SALA.nome} ` +
          `--property TimeoutStopSec=3 ${variaveis} ` +
          `/bin/bash -l ${ROTEIRO_NA_VM}`,
      ),
    );
    const endereco = await this.aguardarProntidao(montagem, nome);
    await this.gravarTempo(montagem, 'aplicacao', inicio);
    return endereco;
  }

  // Depois da aplicação, que é quem cria as tabelas ao subir.
  private async montarDados(montagem: Montagem): Promise<void> {
    const script = this.d.projeto.dadosFicticios;
    const comando = this.d.receita.aplicarDados;
    if (!script || !comando) return;
    const { id } = montagem.sala;
    const nome = this.nome(id);
    await this.gravar(montagem, { etapa: 'dados' });
    const inicio = this.agora();
    const enviado = `${ENVIO_DOS_DADOS}/dados-ficticios.sql`;
    const { nome: usuario } = USUARIO_DA_SALA;
    try {
      await this.passo(montagem, () =>
        this.incus.executarComSucesso(
          nome,
          `rm -rf ${ENVIO_DOS_DADOS} && install -d -m 700 -o root -g root ${ENVIO_DOS_DADOS}`,
        ),
      );
      await this.passo(montagem, () => this.incus.enviarArquivo(nome, script, enviado));
      await this.passo(montagem, () =>
        this.incus.executarComSucesso(
          nome,
          `install -m 600 -o ${usuario} -g ${usuario} ${enviado} ${SCRIPT_NA_VM} && rm -rf ${ENVIO_DOS_DADOS}`,
        ),
      );
      await this.passo(montagem, () =>
        this.incus.executarComSucesso(nome, comando, { comoSala: true, pasta: PASTA_DO_PROJETO, limiteMs: PRAZO_DOS_DADOS_MS }),
      );
      await this.passo(montagem, () => this.incus.executarComSucesso(nome, `rm ${SCRIPT_NA_VM}`));
    } catch (erro) {
      if (montagem.cancelada) throw erro;
      // A saída do psql pode citar linhas de dados: fica no log, e a tela recebe só a frase.
      console.error('Falha ao aplicar os dados fictícios na sala %s: %s', id, resumirFalha(erro));
      throw new Error('Não foi possível aplicar os dados fictícios.');
    }
    await this.gravarTempo(montagem, 'dados', inicio);
  }

  // Uma falha aqui não derruba a sala: a aplicação funciona, e o chat mostra que o agente está indisponível.
  private async montarAgente(montagem: Montagem, { host }: Endereco): Promise<void> {
    const { id } = montagem.sala;
    try {
      await this.gravar(montagem, { etapa: 'agente' });
      const inicio = this.agora();
      await this.instalarAgente(montagem);
      await this.passo(montagem, () => this.incus.executarComSucesso(this.nome(id), INICIO_DO_AGENTE));
      const prazo = this.agora() + PRAZO_DO_AGENTE_MS;
      while (!(await this.passo(montagem, () => this.d.agente.responde(host, id)))) {
        if (this.agora() >= prazo) {
          throw new Error(`não respondeu em ${PRAZO_DO_AGENTE_MS / 1000} s. Veja journalctl -u ${UNIDADE_DO_AGENTE} na VM`);
        }
        await new Promise((resolver) => setTimeout(resolver, INTERVALO_DO_AGENTE_MS));
      }
      await this.gravarTempo(montagem, 'agente', inicio);
    } catch (erro) {
      if (montagem.cancelada) throw erro;
      console.error('O agente da sala %s não iniciou: %s', id, resumirFalha(erro));
    }
  }

  // A chave e o token só existem em arquivos: os argumentos ficam visíveis no `ps` e nas mensagens de erro.
  private async instalarAgente(montagem: Montagem): Promise<void> {
    const { id } = montagem.sala;
    const nome = this.nome(id);
    await this.passo(montagem, () => this.incus.executarComSucesso(nome, PREPARO_DO_ENVIO));
    await comPastaTemporaria('api-agente-', async (pasta) => {
      const pacote = join(pasta, 'agente.tar.gz');
      const ambiente = join(pasta, 'api-agente.env');
      await this.d.agente.empacotar(pacote);
      await writeFile(ambiente, this.d.agente.montarAmbiente(id), { mode: 0o600 });
      await this.passo(montagem, () => this.incus.enviarArquivo(nome, pacote, ENVIOS.pacote));
      await this.passo(montagem, () => this.incus.enviarArquivo(nome, ambiente, ENVIOS.ambiente));
      const { demonstracao } = this.d.projeto;
      if (demonstracao) {
        await this.passo(montagem, () => this.incus.enviarArquivo(nome, demonstracao, ENVIOS.demonstracao));
      }
    });
    const saida = await this.passo(montagem, () => this.incus.executarComSucesso(nome, INSTALACAO_DO_AGENTE));
    if (saida.includes(DEPENDENCIAS_DIFERENTES)) {
      console.error(
        'Sala %s: as dependências do agente mudaram desde a imagem base. Refaça-a com `npm run imagem-base -- %s`.',
        id, this.d.projeto.id,
      );
    }
  }

  private avisarQueFicouPronta({ sala, cancelada }: Montagem, endereco: Endereco): void {
    if (cancelada) return;
    try {
      this.d.aoFicarPronta?.(structuredClone(sala), endereco);
    } catch (erro) {
      console.error('Falha ao começar a acompanhar a sala %s:', sala.id, erro);
    }
  }

  // O comando da receita vai num arquivo para não depender de aspas aninhadas.
  private async enviarRoteiro(nome: string): Promise<void> {
    await comPastaTemporaria('api-roteiro-', async (pasta) => {
      const roteiro = join(pasta, 'iniciar-aplicacao.sh');
      await writeFile(roteiro, `#!/bin/bash\ncd ${PASTA_DO_PROJETO}\nexec ${this.d.receita.comando}\n`);
      // O envio mantém as permissões, e quem lê o arquivo na VM é outro usuário.
      await chmod(roteiro, 0o644);
      await this.incus.enviarArquivo(nome, roteiro, ROTEIRO_NA_VM);
    });
  }

  private async aguardarProntidao(montagem: Montagem, nome: string): Promise<Endereco> {
    const { caminho, status, limiteSegundos } = this.d.receita.prontidao;
    const prazo = this.agora() + limiteSegundos * 1000;
    for (;;) {
      const resposta = await this.passo(montagem, () => this.consultarProntidao(nome));
      if (resposta?.status === status) return resposta.endereco;
      if (this.agora() >= prazo) {
        const comando = `journalctl -u ${UNIDADE_DA_APLICACAO} -n ${LINHAS_DO_REGISTRO} --no-pager`;
        const { saida, erro } = await this.passo(montagem, () => this.incus.executar(nome, comando));
        const registro = (saida.trim() || erro.trim()).split('\n').slice(-LINHAS_DO_REGISTRO).join('\n');
        throw new Error(
          `A aplicação não respondeu ${status} em ${caminho} dentro de ${limiteSegundos} s. ` +
            `Fim do registro (${comando}):\n${registro}`,
        );
      }
      await new Promise((resolver) => setTimeout(resolver, INTERVALO_DA_PRONTIDAO_MS));
    }
  }

  // Qualquer falha na consulta quer dizer "ainda não".
  private async consultarProntidao(nome: string): Promise<{ endereco: Endereco; status?: number } | undefined> {
    try {
      const endereco = this.paraEndereco(await this.incus.ipv4(nome));
      return endereco && { endereco, status: await this.d.verificarProntidao(endereco, this.d.receita.prontidao.caminho) };
    } catch {
      return undefined;
    }
  }

  private async registrarFalha(montagem: Montagem, erro: unknown): Promise<void> {
    if (montagem.cancelada) return;
    const falha = { estado: 'falhou', motivoDaFalha: resumirFalha(erro) } as const;
    if (montagem.instanciaCriada) {
      try {
        await this.gravar(montagem, falha);
        this.entregarAInstancia(montagem);
        return;
      } catch {
        // Sem poder gravar na instância, a falha fica só em memória.
      }
    }
    if (!montagem.cancelada) this.marcarFalha(montagem, erro);
  }

  private marcarFalha(montagem: Montagem, erro: unknown): void {
    montagem.sala = { ...montagem.sala, estado: 'falhou', motivoDaFalha: resumirFalha(erro) };
  }

  // A partir daqui, a fonte é a configuração da instância. Se cancelada, quem limpa é `destruir`.
  private entregarAInstancia(montagem: Montagem): void {
    if (this.montagem === montagem && !montagem.cancelada) this.montagem = undefined;
  }

  private async passo<T>(montagem: Montagem, acao: () => Promise<T>): Promise<T> {
    if (montagem.cancelada) throw new MontagemCancelada();
    return acao();
  }

  private async gravar(montagem: Montagem, campos: Partial<Sala>): Promise<void> {
    for (const [chave, valor] of paraConfiguracao(campos)) {
      await this.passo(montagem, () => this.incus.definirConfig(this.nome(montagem.sala.id), chave, valor));
    }
    // `destruir` pode ter chegado durante a última gravação, e o estado que ele deixou é o que vale.
    if (!montagem.cancelada) montagem.sala = { ...montagem.sala, ...campos };
  }

  private async gravarTempo(montagem: Montagem, etapa: EtapaDaCriacao, inicio: number): Promise<void> {
    await this.gravar(montagem, { temposMs: { ...montagem.sala.temposMs, [etapa]: this.agora() - inicio } });
  }

  // Uma montagem cancelada ainda pode estar obtendo o código, e as duas usariam o mesmo cache e o mesmo pacote.
  private naFilaDoCodigo<T>(tarefa: () => Promise<T>): Promise<T> {
    const vez = this.filaDoCodigo.then(tarefa);
    this.filaDoCodigo = vez.catch(() => {});
    return vez;
  }

  private async gravarNaInstancia(nome: string, campos: Partial<Sala>): Promise<void> {
    for (const [chave, valor] of paraConfiguracao(campos)) await this.incus.definirConfig(nome, chave, valor);
  }

  private async removerInstancia(nome: string): Promise<void> {
    if (!(await this.instanciaExiste(nome))) return;
    try {
      await this.incus.remover(nome);
    } catch (erro) {
      // Outra chamada pode ter removido antes.
      if (await this.instanciaExiste(nome)) throw erro;
    }
  }

  private async instanciaExiste(nome: string): Promise<boolean> {
    return (await this.incus.listar()).some((instancia) => instancia.nome === nome);
  }

  private async exigirEstado(id: string, esperado: EstadoDaSala): Promise<void> {
    const sala = await this.obter(id);
    if (!sala) throw new Error(`A sala ${id} não existe.`);
    if (sala.estado !== esperado) {
      throw new Error(`A sala ${id} está no estado "${sala.estado}"; a operação exige "${esperado}".`);
    }
  }

  private paraEndereco(host: string | undefined): Endereco | undefined {
    return host ? { host, porta: this.d.receita.porta } : undefined;
  }

  private nome(id: string): string {
    return nomeDaInstancia(this.d.projeto.id, id);
  }
}

function escaparParaShell(texto: string): string {
  if (/^[\w@%+=:,./-]+$/.test(texto)) return texto;
  return `'${texto.replaceAll("'", "'\\''")}'`;
}
