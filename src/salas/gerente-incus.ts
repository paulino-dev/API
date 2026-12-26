import { access, chmod, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { comandoDoRegistro } from '../../agente/src/aplicacao.ts';
import type { EntregaDeConhecimento } from '../../agente/src/protocolo.ts';
import { protegidos } from '../../agente/src/segredos.ts';
import { conferirDadosFicticios, type Projeto } from '../projetos/projetos.js';
import { comLimite } from '../com-limite.js';
import { senhasDaDemonstracao } from '../demonstracao.js';
import { comPastaTemporaria } from '../pasta-temporaria.js';
import type { ApoioDaReceita, Receita } from '../receita.js';
import { ocultarSegredos } from '../seguranca/ocultar.js';
import { gravarAlteracoes, gravarCommits } from './alteracoes.js';
import {
  DEPENDENCIAS_DIFERENTES,
  ENVIOS,
  INICIO_DO_AGENTE,
  INSTALACAO_DO_AGENTE,
  PREPARO_DO_ENVIO,
  UNIDADE_DO_AGENTE,
} from './agente.js';
import { AMBIENTE_DA_APLICACAO, ambienteDaMontagem, enviarAmbienteDaAplicacao, REMOCAO_DO_AMBIENTE_DA_MONTAGEM } from './ambiente-da-aplicacao.js';
import type { CodigoObtido } from './codigo.js';
import {
  configuracaoDaAplicacao,
  CONGELADA,
  DESLIGADA,
  lerInstancia,
  lerNomeDaProva,
  LIGADA,
  MARCA_DA_PROVA,
  marcaDaPartida,
  MARCA_DO_PORTAO,
  nomeDaInstancia,
  nomeDaProva,
  paraConfiguracao,
  portasDaReceita,
  resumirFalha,
  temAlteracoes,
  type InstanciaDeSala,
} from './configuracao-da-sala.js';
import type {
  Endereco,
  EstadoDaSala,
  EtapaDaCriacao,
  GerenteDeSalas,
  Panorama,
  Sala,
  SalaComEndereco,
  SalaPronta,
} from './gerente.js';
import {
  CHAVE_DA_IMAGEM,
  COMANDO_DE_ATUALIZACAO,
  comandoDeExtracao,
  enviarAjuste,
  explicarAjuste,
  lerNomeDaImagem,
  nomeDaImagem,
  PACOTE_NA_VM,
  PASTA_DA_CHEGADA,
  PASTA_DO_PROJETO,
  projetoDaImagemPronta,
  REMOCAO_COM_O_AJUSTE,
  REMOCAO_DA_CHEGADA,
  SNAPSHOT_PRONTO,
} from './imagem-base.js';
import { USUARIO_DA_SALA, type ClienteIncus, type InstanciaIncus } from './incus.js';

const LIMITE_DO_AGENTE_MS = 180_000;
const PRAZO_DO_SERVICO_MS = 300_000;
const INTERVALO_DA_PRONTIDAO_MS = 2000;
const LINHAS_DO_REGISTRO = 40;
const PRAZO_DO_AGENTE_MS = 20_000;
const INTERVALO_DO_AGENTE_MS = 500;
const PRAZO_DO_CONHECIMENTO_MS = 10_000;

const PRAZO_DA_RETOMADA_MS = 60_000; // depois de descongelada, até a aplicação responder
const INTERVALO_DA_RETOMADA_MS = 500;
const PRAZO_DO_RELOGIO_MS = 15_000;
const PRAZO_PARA_DESLIGAR_MS = 60_000;
// De quem não diz quanto pode esperar, como o encerramento por prazo.
const LIMITE_DA_REMOCAO_MS = 600_000;
const PRAZO_DAS_RECUSAS_MS = 15_000; // com a VM ligando, o Incus pode recusar a remoção
const INTERVALO_DA_REMOCAO_MS = 1000;

const UNIDADE_DA_APLICACAO = 'api-app';
const comOAmbiente = ({ senhas }: Montagem) => ({ comoSala: true, pasta: PASTA_DO_PROJETO, arquivoDeAmbiente: ambienteDaMontagem(senhas) });

const RENOVAR_ENDERECO = 'for placa in /sys/class/net/en*; do networkctl renew "${placa##*/}"; done';

const SCRIPT_NA_VM = '/srv/dados-ficticios.sql';
// Só o root entra: o arquivo chega com outro dono, e passa a `sala` já com o modo certo.
const ENVIO_DOS_DADOS = '/srv/envio-de-dados';
const PRAZO_DOS_DADOS_MS = 120_000;

export interface ServicoDoAgente {
  empacotar: (destino: string) => Promise<void>;
  /** O conteúdo do EnvironmentFile, com o token e os segredos de teste. */
  montarAmbiente: (salaId: string, projeto: Projeto, receita: Receita, segredos: Record<string, string>) => Promise<string>;
  responde: (host: string, salaId: string) => Promise<boolean>;
  conhecimento?: (projeto: Projeto, receita: Receita, commit: string) => Promise<EntregaDeConhecimento>; // o que o agente já começa sabendo
}

export interface DependenciasDoGerente {
  incus: ClienteIncus;
  lerReceita: (projeto: Projeto) => Receita | Promise<Receita>;
  obterCodigo: (projeto: Projeto) => Promise<CodigoObtido>;
  segredosDeTeste: (projetoId: string) => Promise<Record<string, string>>; // por nome
  verificarProntidao: (endereco: Endereco, caminho: string) => Promise<number | undefined>; // status HTTP
  agente: ServicoDoAgente;
  aoObterCodigo?: (salaId: string, commit: string) => Promise<void>;
  aoConhecerEndereco: (salaId: string, endereco: Endereco) => void; // o endereço passou a ser desta sala
  aoFicarPronta?: (sala: Sala, endereco: Endereco) => void;
  partida?: string; // identifica a partida atual da workstation
  agora?: () => number;
  prazoDoServicoMs?: number; // de cada comando de `servicos`
  /** Segura a imagem do projeto enquanto a receita é lida e a imagem é copiada, para as duas serem da mesma versão. */
  usarImagem?: <T>(projetoId: string, usar: () => Promise<T>) => Promise<T>;
  prova?: boolean; // cuida das VMs de prova, e não das salas: partem da candidata, e o serviço que não inicia é uma falha
}

// Uma sala que este processo está montando, ou cuja falha não pôde ser gravada na instância.
interface Montagem {
  projeto: Projeto;
  nome: string; // da instância
  sala: Sala;
  cancelada: boolean;
  instanciaCriada: boolean;
  copia: Promise<void>;
  segredos: Record<string, string>; // os de teste do projeto, por nome
  senhas: string[]; // as de demonstração, na ordem dos usuários
}

class MontagemCancelada extends Error {}

export class GerenteIncus implements GerenteDeSalas {
  private readonly incus: ClienteIncus;
  private readonly agora: () => number;
  // Por id. Enquanto existir, vale mais que a configuração da instância.
  private readonly montagens = new Map<string, Montagem>();
  private faltaRecuperar = false; // o Incus não respondeu na subida
  private readonly emUso = new Map<string, number>(); // as salas cuja VM alguma operação está mudando, e quantas são
  private mudancasDeUso = 0; // quantas vezes uma operação dessas começou ou terminou
  private readonly paradas = new Map<string, Promise<void>>(); // as VMs que `arrumar` está parando
  private readonly inicios = new Map<string, Promise<void>>(); // as VMs que estão sendo ligadas para guardar as alterações
  private readonly filasDoCodigo = new Map<string, Promise<unknown>>(); // por projeto

  constructor(private readonly d: DependenciasDoGerente) {
    this.incus = d.incus;
    this.agora = d.agora ?? Date.now;
  }

  async criar(projeto: Projeto, id: string): Promise<Sala> {
    const montagem: Montagem = {
      projeto,
      nome: (this.d.prova ? nomeDaProva : nomeDaInstancia)(projeto.id, id),
      sala: {
        id,
        projetoId: projeto.id,
        branch: projeto.branch,
        commit: '',
        estado: 'criando',
        etapa: 'vm',
        criadaEm: new Date(this.agora()).toISOString(),
        temposMs: {},
      },
      cancelada: false,
      instanciaCriada: false,
      copia: Promise.resolve(),
      segredos: {},
      senhas: [],
    };
    // Sem nenhuma espera antes: quem chamou conta com a sala já estar em `consultar`.
    this.montagens.set(id, montagem);
    const sala = structuredClone(montagem.sala);
    void this.montar(montagem);
    return sala;
  }

  async obter(id: string): Promise<Sala | undefined> {
    const montagem = this.montagens.get(id);
    if (montagem) return structuredClone(montagem.sala);
    return (await this.listar()).find((sala) => sala.id === id);
  }

  async listar(): Promise<Sala[]> {
    return (await this.consultar()).salas.map(({ sala }) => sala);
  }

  async consultar(): Promise<Panorama> {
    const antes = [...this.montagens.values()];
    let instancias = await this.incus.listar();
    if (this.faltaRecuperar) {
      await this.recuperar();
      instancias = await this.incus.listar();
    }
    // A listagem pode ser de antes de a instância existir, ou de ela ser removida: para as que estavam em montagem
    // quando ela começou, vale o que se sabe agora.
    const emMemoria = new Map([...antes, ...this.montagens.values()].map((montagem) => [montagem.sala.id, montagem]));
    const salas: SalaComEndereco[] = [];
    const ocupantes: string[] = [];
    for (const instancia of this.asDaqui(instancias)) {
      const { id, sala } = instancia;
      const montagem = emMemoria.get(id);
      const terminou = montagem && !this.montagens.has(id);
      if (terminou && montagem.cancelada) {
        emMemoria.delete(id);
        continue;
      }
      ocupantes.push(id);
      if (!sala || (montagem && !(terminou && sala.estado === montagem.sala.estado))) continue;
      emMemoria.delete(id);
      salas.push(comEndereco(instancia, sala));
    }
    for (const [id, { sala, cancelada, instanciaCriada }] of emMemoria) {
      if (cancelada && !this.montagens.has(id)) continue;
      // Sem endereço: ou ela ainda não está pronta, ou a próxima consulta o traz.
      salas.push({ sala: structuredClone(sala) });
      if (!ocupantes.includes(id) && (sala.estado !== 'falhou' || instanciaCriada)) ocupantes.push(id);
    }
    if (!this.d.prova) ocupantes.push(...instancias.flatMap((item) => ocupanteDoPreparo(item) ?? []));
    return { salas, ocupantes, imagens: [...new Set(instancias.flatMap((item) => projetoDaImagemPronta(item) ?? []))] };
  }

  pausar(id: string): Promise<void> {
    return this.usandoVm(id, async () => {
      const { nome } = await this.exigirEstado(id, 'pronta');
      // O estado muda antes, para ninguém mais ser levado a uma VM congelada.
      try {
        await this.gravarNaInstancia(nome, { estado: 'pausada' });
        await this.incus.pausar(nome);
      } catch (erro) {
        // O comando que passa do prazo pode ter congelado a VM, ou ainda congelá-la: dada como pronta, ela ficaria presa.
        const status = await this.lerStatus(nome).catch(() => undefined);
        if (status === CONGELADA) return;
        const voltou = status === LIGADA && (await this.gravarNaInstancia(nome, { estado: 'pronta' }).then(() => true, () => false));
        if (voltou) throw erro;
        console.error('Não se sabe se a VM da sala %s foi congelada, e a sala fica pausada: %s', id, resumirFalha(erro));
      }
    });
  }

  retomar(id: string, desistir?: AbortSignal): Promise<SalaPronta> {
    return this.usandoVm(id, async () => {
      const instancia = await this.exigirEstado(id, 'pausada');
      const { nome } = instancia;
      if (!instancia.comPortao) throw new Error('A sala é de uma versão anterior da plataforma, e não é mais usada.');
      try {
        await this.descongelar(instancia);
        desistir?.throwIfAborted();
        await this.acertarRelogio(nome);
        const pronta = await this.aguardarRetomada(id, desistir);
        await this.gravarNaInstancia(nome, { estado: 'pronta' });
        return { ...pronta, sala: { ...pronta.sala, estado: 'pronta' as const } };
      } catch (erro) {
        await this.congelarDeNovo(id, nome);
        throw erro;
      }
    });
  }

  guardarAlteracoes(id: string, destino: string, desistir?: AbortSignal): Promise<boolean | undefined> {
    return this.lerDaVm(id, (nome) => gravarAlteracoes(this.incus, nome, destino), desistir);
  }

  guardarCommits(id: string, destino: string, desistir?: AbortSignal): Promise<'commits' | 'nada' | undefined> {
    return this.lerDaVm(id, (nome) => gravarCommits(this.incus, nome, destino, desistir), desistir);
  }

  /** Liga a VM, se for preciso, e depois a deixa como estava. `undefined` se a sala nunca ficou pronta, ou acabou. */
  private lerDaVm<T>(id: string, ler: (nome: string) => Promise<T>, desistir?: AbortSignal): Promise<T | undefined> {
    return this.usandoVm(id, async () => {
      const instancia = await this.localizar(id);
      if (!instancia?.sala || this.montagens.has(id) || !temAlteracoes(instancia.sala)) return undefined;
      const { nome, status } = instancia;
      desistir?.throwIfAborted();
      try {
        await this.descongelar(instancia);
        if (status === DESLIGADA) await this.ligarSemAplicacao(instancia, desistir);
        // Ligada pelo Incus, ou por quem desistiu de guardar, ela pode ainda estar subindo.
        if (instancia.sala.estado === 'desligada') await this.incus.aguardarAgente(nome, LIMITE_DO_AGENTE_MS, desistir);
        return await ler(nome);
      } finally {
        if (!desistir?.aborted) {
          if (status === CONGELADA) await this.congelarDeNovo(id, nome);
          if (status === DESLIGADA) await this.incus.parar(nome, PRAZO_PARA_DESLIGAR_MS).catch((erro: unknown) => avisarQueNaoVoltou(id, erro));
        }
      }
    });
  }

  async destruir(id: string, limiteMs = LIMITE_DA_REMOCAO_MS): Promise<void> {
    const prazo = this.agora() + limiteMs;
    const montagem = this.montagens.get(id);
    if (montagem) montagem.cancelada = true;
    try {
      // Uma cópia em andamento criaria a instância depois da remoção.
      if (montagem) await this.ate(prazo, () => Promise.allSettled([montagem.copia]));
      await this.removerInstancia(id, prazo);
    } catch (erro) {
      // A montagem já parou: sem isto, a sala ficaria em 'criando' para sempre.
      if (montagem) this.marcarFalha(montagem, erro);
      throw erro;
    }
    if (montagem) this.montagens.delete(id);
  }

  async endereco(id: string): Promise<Endereco | undefined> {
    return (await this.consultar()).salas.find(({ sala }) => sala.id === id)?.endereco;
  }

  async recuperar(): Promise<void> {
    const antes = [...this.montagens.keys()];
    this.faltaRecuperar = true;
    const instancias = await this.lerInstancias();
    this.faltaRecuperar = false;
    const emMontagem = new Set([...antes, ...this.montagens.keys()]); // também a que começou durante a listagem
    for (const { id, nome, sala, comPortao } of instancias) {
      if (!comPortao && (sala?.estado === 'pronta' || sala?.estado === 'pausada')) {
        console.warn(
          'Aviso: a sala %s foi aberta por uma versão anterior da plataforma, com a chave da Anthropic dentro dela, e não ' +
            'será usada. Encerre-a como administrador ou com: incus delete %s --force', id, nome,
        );
      }
      if (sala?.estado !== 'criando' || emMontagem.has(id)) continue;
      try {
        await this.gravarNaInstancia(nome, { estado: 'falhou', motivoDaFalha: 'A plataforma reiniciou durante a criação.' });
      } catch (erro) {
        console.error('A sala %s ficou em criação, e não foi possível marcá-la como falha: %s', id, resumirFalha(erro));
      }
    }
    // Uma plataforma que parou no meio de uma operação pode ter deixado VMs ligadas. Se falhar, os prazos tentam de novo.
    await this.arrumar().catch(() => {});
  }

  async arrumar(): Promise<void> {
    const antes = this.mudancasDeUso;
    for (const { id, nome, status, sala } of await this.lerInstancias()) {
      // Se alguma operação começou ou terminou, a listagem pode estar velha: fica para a próxima vez.
      if (this.mudancasDeUso !== antes) return;
      if (status !== LIGADA || this.emUso.has(id) || this.montagens.has(id)) continue;
      if (sala?.estado !== 'pausada' && sala?.estado !== 'desligada') continue;
      const parar = sala.estado === 'pausada' ? this.incus.pausar(nome) : this.incus.parar(nome, PRAZO_PARA_DESLIGAR_MS);
      const parada = parar.catch((erro: unknown) => avisarQueNaoVoltou(id, erro)).finally(() => this.paradas.delete(id));
      this.paradas.set(id, parada);
      await parada;
    }
  }

  async aguardarParada(id: string): Promise<void> {
    while (this.paradas.has(id)) await this.paradas.get(id);
  }

  /** Enquanto `acao` mexe na VM da sala, `arrumar` não a toca. */
  private async usandoVm<T>(id: string, acao: () => Promise<T>): Promise<T> {
    await this.aguardarParada(id);
    this.emUso.set(id, (this.emUso.get(id) ?? 0) + 1);
    this.mudancasDeUso++;
    try {
      return await acao();
    } finally {
      const restam = this.emUso.get(id)! - 1;
      if (restam > 0) this.emUso.set(id, restam);
      else this.emUso.delete(id);
      this.mudancasDeUso++;
    }
  }

  private async descongelar({ id, nome, status, estadoGravado }: InstanciaDeSala): Promise<void> {
    if (status !== CONGELADA) return;
    // Antes: a que foi congelada sem que isso fosse gravado pareceria pronta ao voltar, com o relógio atrasado.
    if (estadoGravado !== 'pausada') {
      try {
        await this.gravarNaInstancia(nome, { estado: 'pausada' });
      } catch (erro) {
        if ((await this.localizar(id))?.estadoGravado !== 'pausada') throw erro; // o Incus pode dar erro depois de gravar
      }
    }
    await this.incus.retomar(nome);
  }

  /** O estado é gravado antes: se a plataforma parar no meio, a VM ligada não será tomada por uma sala que funciona. */
  private async ligarSemAplicacao({ id, nome, estadoGravado }: InstanciaDeSala, desistir?: AbortSignal): Promise<void> {
    if (estadoGravado !== 'desligada') await this.gravarNaInstancia(nome, { estado: 'desligada' });
    desistir?.throwIfAborted();
    // O início continua mesmo que se desista dele, e o Incus recusaria outro.
    if (!this.inicios.has(id)) this.inicios.set(id, this.incus.iniciar(nome).finally(() => this.inicios.delete(id)));
    await this.inicios.get(id);
  }

  /** A VM congelada volta com a hora em que parou, e pode ter perdido o endereço, que é dela por prazo. */
  private async acertarRelogio(nome: string): Promise<void> {
    const segundos = (this.agora() / 1000).toFixed(3);
    await this.incus.executarComSucesso(nome, `date -u -s @${segundos} >/dev/null && { ${RENOVAR_ENDERECO}; true; }`, {
      limiteMs: PRAZO_DO_RELOGIO_MS,
    });
  }

  private async aguardarRetomada(id: string, desistir?: AbortSignal): Promise<SalaPronta> {
    const prazo = this.agora() + PRAZO_DA_RETOMADA_MS;
    for (;;) {
      desistir?.throwIfAborted();
      const { ipv4, aplicacao, sala } = (await this.localizar(id)) ?? {};
      if (sala && ipv4 && aplicacao) {
        const { prontidao, ...portas } = aplicacao;
        const endereco = { host: ipv4, ...portas };
        this.d.aoConhecerEndereco(id, endereco);
        const status = await this.d.verificarProntidao(endereco, prontidao.caminho).catch(() => undefined);
        if (status === prontidao.status) return { sala, endereco, prontidao };
      }
      if (this.agora() >= prazo) throw new Error(`A aplicação não voltou a responder em ${PRAZO_DA_RETOMADA_MS / 1000} s.`);
      await new Promise((resolver) => setTimeout(resolver, INTERVALO_DA_RETOMADA_MS));
    }
  }

  private async congelarDeNovo(id: string, nome: string): Promise<void> {
    try {
      const { status, sala } = (await this.localizar(id)) ?? {};
      if (status !== LIGADA || sala?.estado !== 'pausada') return;
      await this.incus.pausar(nome);
    } catch (erro) {
      avisarQueNaoVoltou(id, erro);
    }
  }

  private async lerStatus(nome: string): Promise<string | undefined> {
    return (await this.incus.listar()).find((instancia) => instancia.nome === nome)?.status;
  }

  // Nunca rejeita: toda falha termina em 'falhou', e a montagem cancelada só para.
  private async montar(montagem: Montagem): Promise<void> {
    try {
      const { usarImagem = (_id, usar) => usar() } = this.d;
      const { receita, inicio } = await usarImagem(montagem.projeto.id, () => this.copiarImagem(montagem));
      await this.montarVm(montagem, receita, inicio);
      await this.montarCodigo(montagem, receita);
      await this.montarServicos(montagem, receita);
      const endereco = await this.montarAplicacao(montagem, receita);
      await this.montarDados(montagem, receita);
      if (montagem.senhas.length > 0) await this.passo(montagem, () => this.incus.executarComSucesso(montagem.nome, REMOCAO_DO_AMBIENTE_DA_MONTAGEM));
      await this.montarAgente(montagem, receita, endereco);
      await this.gravar(montagem, { estado: 'pronta' });
      this.entregarAInstancia(montagem);
      this.avisarQueFicouPronta(montagem, endereco);
    } catch (erro) {
      await this.registrarFalha(montagem, erro);
    }
  }

  // O que impediria a sala de abrir vazia ou pela metade é visto antes de criar a VM, e não minutos depois.
  private async prepararReceita(projeto: Projeto): Promise<Receita> {
    const receita = await this.d.lerReceita(projeto);
    conferirDadosFicticios(projeto, receita);
    const { dadosFicticios } = projeto;
    if (dadosFicticios) {
      await access(dadosFicticios).catch(() => {
        throw new Error(`O arquivo de dados fictícios do projeto não existe ou não pode ser lido: ${dadosFicticios}`);
      });
    }
    return receita;
  }

  private async copiarImagem(montagem: Montagem): Promise<{ receita: Receita; inicio: number }> {
    const { nome, projeto } = montagem;
    const receita = await this.prepararReceita(projeto);
    montagem.segredos = await this.d.segredosDeTeste(projeto.id);
    montagem.senhas = senhasDaDemonstracao(projeto.demonstracao, receita.demonstracao);
    const inicio = this.agora();
    const origem = `${nomeDaImagem(this.d.prova ? 'nova' : 'base', projeto.id)}/${SNAPSHOT_PRONTO}`;
    const marca = this.d.prova ? Object.fromEntries([MARCA_DA_PROVA]) : {};
    montagem.copia = this.passo(montagem, () => this.incus.copiar(origem, nome, marca));
    await montagem.copia;
    montagem.instanciaCriada = true;
    return { receita, inicio };
  }

  private async montarVm(montagem: Montagem, receita: Receita, inicio: number): Promise<void> {
    const { nome } = montagem;
    await this.passo(montagem, () => this.incus.definirConfig(nome, ...configuracaoDaAplicacao(receita)));
    await this.passo(montagem, () => this.incus.definirConfig(nome, ...MARCA_DO_PORTAO));
    const { partida } = this.d;
    if (partida) await this.passo(montagem, () => this.incus.definirConfig(nome, ...marcaDaPartida(partida)));
    await this.gravar(montagem, montagem.sala);
    await this.passo(montagem, () => this.incus.iniciar(nome));
    await this.passo(montagem, () => this.incus.aguardarAgente(nome, LIMITE_DO_AGENTE_MS));
    await this.gravarTempo(montagem, 'vm', inicio);
  }

  private async montarCodigo(montagem: Montagem, { ajuste }: Receita): Promise<void> {
    const { nome } = montagem;
    await this.gravar(montagem, { etapa: 'codigo' });
    const inicio = await this.naFilaDoCodigo(montagem.projeto.id, async () => {
      const inicio = this.agora();
      const { arquivoTar, commit } = await this.passo(montagem, () => this.d.obterCodigo(montagem.projeto));
      try {
        await this.gravar(montagem, { commit });
        await this.avisarDoCodigo(montagem.sala.id, commit);
        await this.passo(montagem, () => this.incus.enviarArquivo(nome, arquivoTar, PACOTE_NA_VM));
      } finally {
        await rm(arquivoTar, { force: true });
      }
      return inicio;
    });
    await this.atualizarCodigo(montagem, nome, ajuste);
    await this.gravarTempo(montagem, 'codigo', inicio);
  }

  // A imagem base já traz o código compilado: o pacote vai à parte, e só o que mudou é reescrito.
  private async atualizarCodigo(montagem: Montagem, nome: string, ajuste?: string): Promise<void> {
    const { nome: usuario } = USUARIO_DA_SALA;
    await this.passo(montagem, () =>
      this.incus.executarComSucesso(
        nome,
        `rm -rf ${PASTA_DA_CHEGADA} && install -d -o ${usuario} -g ${usuario} ${PASTA_DA_CHEGADA} && ` +
          comandoDeExtracao(PASTA_DA_CHEGADA, PASTA_DA_CHEGADA),
      ),
    );
    if (ajuste) await enviarAjuste(this.incus, nome, ajuste, (acao) => this.passo(montagem, acao));
    await this.passo(montagem, () =>
      this.incus.executarComSucesso(nome, COMANDO_DE_ATUALIZACAO, { comoSala: true, pasta: PASTA_DO_PROJETO }),
    ).catch((erro: unknown) => { throw explicarAjuste(erro); });
    await this.passo(montagem, () => this.incus.executarComSucesso(nome, ajuste ? REMOCAO_COM_O_AJUSTE : REMOCAO_DA_CHEGADA));
  }

  private async montarServicos(montagem: Montagem, receita: Receita): Promise<void> {
    const { nome } = montagem;
    await this.gravar(montagem, { etapa: 'servicos' });
    const inicio = this.agora();
    const limiteMs = this.d.prazoDoServicoMs ?? PRAZO_DO_SERVICO_MS;
    await enviarAmbienteDaAplicacao(this.incus, nome, receita, montagem.segredos, montagem.senhas, (acao) => this.passo(montagem, acao));
    for (const comando of receita.servicos) {
      await this.passo(montagem, () =>
        this.incus.executarComSucesso(nome, comando, { ...comOAmbiente(montagem), limiteMs }),
      );
    }
    await this.gravarTempo(montagem, 'servicos', inicio);
  }

  private async montarAplicacao(montagem: Montagem, receita: Receita): Promise<Endereco> {
    const { nome } = montagem;
    await this.gravar(montagem, { etapa: 'aplicacao' });
    const { apoio = [] } = receita;
    for (const processo of apoio) await this.passo(montagem, () => this.enviarRoteiro(nome, processo.comando, processo.nome));
    await this.passo(montagem, () => this.enviarRoteiro(nome, receita.comando));
    const inicio = this.agora();
    for (const processo of apoio) await this.passo(montagem, () => this.incus.executarComSucesso(nome, comandoDeInicio(processo.nome)));
    await this.passo(montagem, () => this.incus.executarComSucesso(nome, comandoDeInicio()));
    const endereco = await this.aguardarProntidao(montagem, receita);
    await this.gravarTempo(montagem, 'aplicacao', inicio);
    return endereco;
  }

  // Depois da aplicação, que é quem cria as tabelas ao subir.
  private async montarDados(montagem: Montagem, receita: Receita): Promise<void> {
    const { nome, projeto: { dadosFicticios: script }, sala: { id } } = montagem;
    const comando = receita.aplicarDados;
    if (!script || !comando) return;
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
        this.incus.executarComSucesso(nome, comando, { ...comOAmbiente(montagem), limiteMs: PRAZO_DOS_DADOS_MS }),
      );
      await this.passo(montagem, () => this.incus.executarComSucesso(nome, `rm ${SCRIPT_NA_VM}`));
    } catch (erro) {
      // Na prova os dados são inventados, e quem escreve a receita precisa saber o que corrigir.
      if (montagem.cancelada || this.d.prova) throw erro;
      // A saída do psql pode citar linhas de dados: fica no log, e a tela recebe só a frase.
      console.error('Falha ao aplicar os dados fictícios na sala %s: %s', id, resumirSemSegredos(montagem, erro));
      throw new Error('Não foi possível aplicar os dados fictícios.');
    }
    await this.gravarTempo(montagem, 'dados', inicio);
  }

  // Uma falha aqui não derruba a sala: a aplicação funciona, e o chat mostra que o agente está indisponível. Na prova, é o
  // serviço que publica e lê a tela, e sem ele não há o que provar.
  private async montarAgente(montagem: Montagem, receita: Receita, { host }: Endereco): Promise<void> {
    const { id } = montagem.sala;
    try {
      await this.gravar(montagem, { etapa: 'agente' });
      const inicio = this.agora();
      await this.instalarAgente(montagem, receita);
      await this.passo(montagem, () => this.incus.executarComSucesso(montagem.nome, INICIO_DO_AGENTE));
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
      if (this.d.prova) throw await this.explicarServico(montagem, erro);
      console.error('O agente da sala %s não iniciou: %s', id, resumirSemSegredos(montagem, erro));
    }
  }

  /** A VM de prova é apagada: o que o serviço escreveu precisa ir junto. */
  private async explicarServico(montagem: Montagem, erro: unknown): Promise<Error> {
    const comando = `journalctl -u ${UNIDADE_DO_AGENTE} -n ${LINHAS_DO_REGISTRO} --no-pager`;
    const registro = await this.passo(montagem, () => this.incus.executar(montagem.nome, comando)).then(({ saida }) => saida.trim(), () => '');
    const motivo = `O serviço da VM de prova não iniciou: ${erro instanceof Error ? erro.message : String(erro)}`;
    return new Error(registro ? `${motivo}\nFim do registro (${comando}):\n${registro}` : motivo);
  }

  // O token só existe em arquivos: os argumentos ficam visíveis no `ps` e nas mensagens de erro.
  private async instalarAgente(montagem: Montagem, receita: Receita): Promise<void> {
    const { nome, projeto, sala: { id } } = montagem;
    await this.passo(montagem, () => this.incus.executarComSucesso(nome, PREPARO_DO_ENVIO));
    await comPastaTemporaria('api-agente-', async (pasta) => {
      const pacote = join(pasta, 'agente.tar.gz');
      const ambiente = join(pasta, 'api-agente.env');
      await this.d.agente.empacotar(pacote);
      await writeFile(ambiente, await this.d.agente.montarAmbiente(id, projeto, receita, montagem.segredos), { mode: 0o600 });
      await this.passo(montagem, () => this.incus.enviarArquivo(nome, pacote, ENVIOS.pacote));
      await this.passo(montagem, () => this.incus.enviarArquivo(nome, ambiente, ENVIOS.ambiente));
      let { demonstracao } = projeto;
      if (!demonstracao && receita.demonstracao) {
        demonstracao = join(pasta, 'demonstracao.json');
        await writeFile(demonstracao, JSON.stringify(receita.demonstracao), { mode: 0o600 });
      }
      if (demonstracao) {
        const arquivo = demonstracao;
        await this.passo(montagem, () => this.incus.enviarArquivo(nome, arquivo, ENVIOS.demonstracao));
      }
      await this.enviarConhecimento(montagem, receita, pasta);
    });
    const saida = await this.passo(montagem, () => this.incus.executarComSucesso(nome, INSTALACAO_DO_AGENTE));
    if (saida.includes(DEPENDENCIAS_DIFERENTES)) {
      console.error(
        'Sala %s: as dependências do agente mudaram desde a imagem base. Refaça-a com `npm run imagem-base -- %s`.',
        id, projeto.id,
      );
    }
  }

  /** Sem ele, o agente trabalha do mesmo jeito. */
  private async enviarConhecimento(montagem: Montagem, receita: Receita, pasta: string): Promise<void> {
    const { nome, projeto, sala: { id, commit } } = montagem;
    const { conhecimento } = this.d.agente;
    if (!conhecimento) return;
    const prazo = this.agora() + PRAZO_DO_CONHECIMENTO_MS;
    const noPrazo = <T>(tarefa: (restaMs: number) => Promise<T>) => {
      const restaMs = Math.max(1, prazo - this.agora());
      return comLimite(restaMs, () => tarefa(restaMs), () => { throw new Error(`não terminou em ${PRAZO_DO_CONHECIMENTO_MS / 1000} s`); });
    };
    try {
      const entrega = await noPrazo(() => conhecimento(projeto, receita, commit));
      if (entrega.anotacoes.length === 0) return;
      const arquivo = join(pasta, 'conhecimento.json');
      await writeFile(arquivo, JSON.stringify(entrega), { mode: 0o600 });
      await noPrazo((restaMs) => this.incus.enviarArquivo(nome, arquivo, ENVIOS.conhecimento, restaMs));
    } catch (erro) {
      console.error('Sala %s: o conhecimento do projeto não foi enviado ao agente: %s', id, resumirSemSegredos(montagem, erro));
    }
  }

  // A sala não depende disto: o commit também fica na configuração da instância.
  private async avisarDoCodigo(id: string, commit: string): Promise<void> {
    try {
      await this.d.aoObterCodigo?.(id, commit);
    } catch (erro) {
      console.error('Falha ao guardar o commit da sala %s: %s', id, resumirFalha(erro));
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

  // O comando da receita vai num arquivo para não depender de aspas aninhadas, nem chegar ao arquivo da unidade.
  private async enviarRoteiro(nome: string, comando: string, apoio?: string): Promise<void> {
    await comPastaTemporaria('api-roteiro-', async (pasta) => {
      const roteiro = join(pasta, 'iniciar-aplicacao.sh');
      await writeFile(roteiro, `#!/bin/bash\ncd ${PASTA_DO_PROJETO} || exit 1\n${comando}\n`);
      // O envio mantém as permissões, e quem lê o arquivo na VM é outro usuário.
      await chmod(roteiro, 0o644);
      await this.incus.enviarArquivo(nome, roteiro, roteiroNaVm(apoio));
    });
  }

  private async aguardarProntidao(montagem: Montagem, receita: Receita): Promise<Endereco> {
    const { nome } = montagem;
    const { caminho, status, limiteSegundos } = receita.prontidao;
    const { apoio = [] } = receita;
    const prazo = this.agora() + limiteSegundos * 1000;
    for (;;) {
      const resposta = await this.passo(montagem, () => this.consultarProntidao(montagem, receita));
      const respondeu = resposta?.status === status;
      const fechado = respondeu ? await this.passo(montagem, () => this.apoioFechado(nome, apoio, resposta.endereco.host)) : undefined;
      if (respondeu && !fechado) return resposta.endereco;
      if (this.agora() >= prazo) {
        const comando = `${comandoDoRegistro(apoio)} -n ${LINHAS_DO_REGISTRO} --no-pager`;
        const { saida, erro } = await this.passo(montagem, () => this.incus.executar(nome, comando));
        const registro = (saida.trim() || erro.trim()).split('\n').slice(-LINHAS_DO_REGISTRO).join('\n');
        const motivo = fechado
          ? `O processo de apoio "${fechado.nome}" não aceitou conexão na porta ${fechado.porta}` +
            `${fechado.caminhos?.length ? ', que precisa ouvir em 0.0.0.0,' : ''} dentro de ${limiteSegundos} s. `
          : `A aplicação não respondeu ${status} em ${caminho} dentro de ${limiteSegundos} s. `;
        throw new Error(
          motivo +
            `Fim do registro (${comando}):\n${registro}`,
        );
      }
      await new Promise((resolver) => setTimeout(resolver, INTERVALO_DA_PRONTIDAO_MS));
    }
  }

  /** O primeiro que ainda não aceita conexão. O que atende caminhos é procurado como o proxy fará, pelo endereço da VM. */
  private async apoioFechado(nome: string, apoio: ApoioDaReceita[], host: string): Promise<ApoioDaReceita | undefined> {
    if (apoio.length === 0) return undefined;
    const alvos = apoio.map(({ porta, caminhos }) => ({ host: caminhos?.length ? host : 'localhost', porta }));
    const { codigo, saida } = await this.incus.executar(nome, comandoDasPortas(alvos)).catch(() => ({ codigo: 1, saida: '' }));
    if (codigo === 0) return undefined;
    return apoio.find(({ porta }) => porta === Number(saida)) ?? apoio[0];
  }

  // Qualquer falha na consulta quer dizer "ainda não".
  private async consultarProntidao(
    { nome, sala }: Montagem, receita: Receita,
  ): Promise<{ endereco: Endereco; status?: number } | undefined> {
    try {
      const host = await this.incus.ipv4(nome);
      if (!host) return undefined;
      const endereco = { host, ...portasDaReceita(receita) };
      this.d.aoConhecerEndereco(sala.id, endereco);
      return { endereco, status: await this.d.verificarProntidao(endereco, receita.prontidao.caminho) };
    } catch {
      return undefined;
    }
  }

  private async registrarFalha(montagem: Montagem, erro: unknown): Promise<void> {
    if (montagem.cancelada) return;
    const falha = { estado: 'falhou', motivoDaFalha: resumirSemSegredos(montagem, erro) } as const;
    // Quem abriu a sala não vê o motivo, e ao tentar de novo a apaga.
    console.error('A sala %s não pôde ser aberta: %s', montagem.sala.id, falha.motivoDaFalha);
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
    montagem.sala = { ...montagem.sala, estado: 'falhou', motivoDaFalha: resumirSemSegredos(montagem, erro) };
  }

  // A partir daqui, a fonte é a configuração da instância. Se cancelada, quem limpa é `destruir`.
  private entregarAInstancia(montagem: Montagem): void {
    if (!montagem.cancelada) this.montagens.delete(montagem.sala.id);
  }

  private async passo<T>(montagem: Montagem, acao: () => Promise<T>): Promise<T> {
    if (montagem.cancelada) throw new MontagemCancelada();
    return acao();
  }

  private async gravar(montagem: Montagem, campos: Partial<Sala>): Promise<void> {
    for (const [chave, valor] of paraConfiguracao(campos)) {
      await this.passo(montagem, () => this.incus.definirConfig(montagem.nome, chave, valor));
    }
    // `destruir` pode ter chegado durante a última gravação, e o estado que ele deixou é o que vale.
    if (!montagem.cancelada) montagem.sala = { ...montagem.sala, ...campos };
  }

  private async gravarTempo(montagem: Montagem, etapa: EtapaDaCriacao, inicio: number): Promise<void> {
    await this.gravar(montagem, { temposMs: { ...montagem.sala.temposMs, [etapa]: this.agora() - inicio } });
  }

  // As salas de um projeto, até a cancelada que ainda está obtendo o código, usariam o mesmo cache e o mesmo pacote.
  private naFilaDoCodigo<T>(projetoId: string, tarefa: () => Promise<T>): Promise<T> {
    const vez = (this.filasDoCodigo.get(projetoId) ?? Promise.resolve()).then(tarefa);
    this.filasDoCodigo.set(projetoId, vez.catch(() => {}));
    return vez;
  }

  private async gravarNaInstancia(nome: string, campos: Partial<Sala>): Promise<void> {
    for (const [chave, valor] of paraConfiguracao(campos)) await this.incus.definirConfig(nome, chave, valor);
  }

  /** `prazo`: a hora em que se desiste. O comando do Incus é encerrado nela. */
  private async removerInstancia(id: string, prazo: number): Promise<void> {
    const fimDasRecusas = Math.min(this.agora() + PRAZO_DAS_RECUSAS_MS, prazo);
    const inicio = this.inicios.get(id);
    if (inicio) await comLimite(fimDasRecusas - this.agora(), () => inicio.catch(() => {}), () => {});
    for (;;) {
      const instancia = await this.ate(prazo, () => this.localizar(id));
      if (!instancia) return;
      try {
        return await this.ate(prazo, () => this.incus.remover(instancia.nome, Math.max(1, prazo - this.agora())));
      } catch (erro) {
        // Outra chamada pode ter removido antes. Sem tempo de conferir, vale o erro.
        if (!(await this.ate(prazo, () => this.localizar(id)).catch(() => instancia))) return;
        if (!inicio || this.agora() >= fimDasRecusas) throw erro;
      }
      await new Promise((resolver) => setTimeout(resolver, INTERVALO_DA_REMOCAO_MS));
    }
  }

  private ate<T>(prazo: number, tarefa: () => Promise<T>): Promise<T> {
    return comLimite(Math.max(0, prazo - this.agora()), tarefa, () => {
      throw new Error('A remoção da sala não terminou a tempo.');
    });
  }

  private async localizar(id: string): Promise<InstanciaDeSala | undefined> {
    return (await this.lerInstancias()).find((instancia) => instancia.id === id);
  }

  private async lerInstancias(): Promise<InstanciaDeSala[]> {
    return this.asDaqui(await this.incus.listar());
  }

  private asDaqui(instancias: InstanciaIncus[]): InstanciaDeSala[] {
    return instancias.flatMap((item) => lerInstancia(item, this.d.partida, this.d.prova) ?? []);
  }

  private async exigirEstado(id: string, esperado: EstadoDaSala): Promise<InstanciaDeSala> {
    const instancia = await this.localizar(id);
    const sala = this.montagens.get(id)?.sala ?? instancia?.sala;
    if (!instancia || !sala) throw new Error(`A sala ${id} não existe.`);
    if (sala.estado !== esperado) {
      throw new Error(`A sala ${id} está no estado "${sala.estado}"; a operação exige "${esperado}".`);
    }
    return instancia;
  }
}

const roteiroNaVm = (apoio?: string) => `/srv/iniciar-aplicacao${apoio ? `-${apoio}` : ''}.sh`;

/**
 * Do processo de entrada ou, com `apoio`, de um dos outros. Estes param e sobem com o de entrada (`PartOf`), e o que cai volta
 * sozinho, porque só o de entrada é acompanhado. O de entrada que termina continua sendo uma unidade que se pode reiniciar.
 */
function comandoDeInicio(apoio?: string): string {
  const unidade = apoio ? `${UNIDADE_DA_APLICACAO}-${apoio}` : UNIDADE_DA_APLICACAO;
  const entrada = `${UNIDADE_DA_APLICACAO}.service`;
  const propriedades = [
    ...(apoio
      ? [`PartOf=${entrada}`, `Before=${entrada}`, 'Restart=always', 'RestartSec=1', 'StartLimitIntervalSec=0']
      : ['RemainAfterExit=yes']),
    // O `dotnet watch` ignora o SIGTERM e o SIGINT: cada reinício espera este prazo inteiro, até o SIGKILL.
    'TimeoutStopSec=3',
    `EnvironmentFile=${AMBIENTE_DA_APLICACAO}`,
  ].map((propriedade) => `--property ${propriedade}`);
  return `systemd-run --unit ${unidade} --uid ${USUARIO_DA_SALA.nome} ${propriedades.join(' ')} /bin/bash -l ${roteiroNaVm(apoio)}`;
}

/** Escreve a primeira porta que não aceita conexão. */
export function comandoDasPortas(alvos: { host: string; porta: number }[]): string {
  return (
    `for alvo in ${alvos.map(({ host, porta }) => `${host}/${porta}`).join(' ')}; do ` +
    `timeout 3 bash -c ": </dev/tcp/$alvo" 2>/dev/null || { echo "\${alvo##*/}"; exit 1; }; done`
  );
}

/** O que uma construção ou uma prova ocupa da máquina. As duas nunca estão ligadas ao mesmo tempo. */
function ocupanteDoPreparo({ nome, status, config }: InstanciaIncus): string | undefined {
  const prova = lerNomeDaProva(nome);
  if (prova) return !config || config[MARCA_DA_PROVA[0]] ? prova.id : undefined;
  const candidata = lerNomeDaImagem(nome)?.papel === 'nova' && (!config || config[CHAVE_DA_IMAGEM]) && status !== DESLIGADA;
  return candidata ? nome : undefined;
}

function comEndereco({ ipv4, aplicacao, comPortao }: InstanciaDeSala, sala: Sala): SalaComEndereco {
  if (sala.estado !== 'pronta' || !comPortao || !ipv4 || !aplicacao) return { sala };
  const { prontidao, ...portas } = aplicacao;
  return { sala, endereco: { host: ipv4, ...portas }, prontidao };
}

/** Antes do resumo, que poderia deixar só um pedaço de um segredo, irreconhecível. */
function resumirSemSegredos({ segredos, senhas }: Montagem, erro: unknown): string {
  return resumirFalha(ocultarSegredos(erro instanceof Error ? erro.message : String(erro), protegidos(segredos), senhas));
}

function avisarQueNaoVoltou(id: string, erro: unknown): void {
  console.error('A VM da sala %s deveria estar parada, e não pôde ser parada de novo: %s', id, resumirFalha(erro));
}
