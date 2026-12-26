import { rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as esperar } from 'node:timers/promises';
import type { EntregaDeConhecimento } from '../../agente/src/protocolo.ts';
import { protegidos } from '../../agente/src/segredos.ts';
import { comLimite } from '../com-limite.js';
import { senhasDaDemonstracao, type Demonstracao } from '../demonstracao.js';
import { comPastaTemporaria } from '../pasta-temporaria.js';
import type { Projeto } from '../projetos/projetos.js';
import type { Receita } from '../receita.js';
import {
  ENVIOS, INICIO_DO_AGENTE, INSTALACAO_DO_AGENTE, montarAmbienteDoPreparo, PREPARO_DO_ENVIO, UNIDADE_DO_AGENTE,
} from '../salas/agente.js';
import { enviarAmbienteDaAplicacao } from '../salas/ambiente-da-aplicacao.js';
import type { CodigoObtido } from '../salas/codigo.js';
import {
  DESLIGADA, eIdDeSala, lerNomeDoPreparo, MARCA_DO_PREPARO, nomeDoPreparo, resumirFalha,
} from '../salas/configuracao-da-sala.js';
import { enviarDadosFicticios, exigirDadosFicticios } from '../salas/dados-ficticios.js';
import {
  atualizarCodigo, criarRascunho, nomeDaImagem, obterCodigoOuDesistir, PACOTE_NA_VM, PASTA_DO_PROJETO, prepararAgente, PREPARO_COMUM, receberCodigo,
  SNAPSHOT_PRONTO,
} from '../salas/imagem-base.js';
import { USUARIO_DA_SALA, type ClienteIncus, type InstanciaIncus } from '../salas/incus.js';
import { ocultarSegredos } from '../seguranca/ocultar.js';
import { conferirEspaco } from './prova.js';
import { removerInsistindo } from './remocao.js';

export interface DependenciasDaVm {
  incus: ClienteIncus;
  obterCodigo: (projeto: Projeto) => Promise<CodigoObtido>;
  empacotarAgente: (destino: string) => Promise<void>;
  segredosDeTeste: (projetoId: string) => Promise<Record<string, string>>;
  token: (id: string) => string;
  responde: (host: string, id: string) => Promise<boolean>;
  /** Com a imagem do projeto parada no lugar, e a receita com que ela foi construída. */
  usarImagem: <T>(projetoId: string, usar: () => Promise<T>) => Promise<T>;
  lerReceita: (projetoId: string) => Promise<Receita>;
  conhecimento?: (projeto: Projeto, commit: string) => Promise<EntregaDeConhecimento>; // o que o agente já começa sabendo
  prazos?: { intervaloMs?: number; servicoMs?: number; vmMs?: number; paradaMs?: number; remocaoMs?: number };
}

/** `emTransicao`: o Incus ainda a cria ou remove, e não há como saber se é da plataforma. */
export interface PreparoListado { projetoId: string; id: string; ligada: boolean; emTransicao?: true }

export interface OpcoesDaCriacao { desistir?: AbortSignal; aoAvancar?: (mensagem: string) => void }

interface Montagem {
  incus: ClienteIncus; // desiste junto
  nome: string;
  desistir: AbortSignal;
  aoAvancar: (mensagem: string) => void;
  segredos: Record<string, string>;
  senhas: string[]; // as que não podem aparecer numa mensagem; quem monta acrescenta as que descobrir
}

const IMAGEM = 'images:ubuntu/24.04';
const LIMITE_DA_VM_MS = 180_000;
const PRAZO_DO_SERVICO_MS = 60_000;
const INTERVALO_MS = 500;
const PRAZO_PARA_DESLIGAR_MS = 60_000;
const PRAZO_PARA_FORCAR_MS = 60_000;
const PRAZO_DA_PARADA_MS = 30_000; // o Incus já disse que parou, e o estado ainda não
const PRAZO_PARA_GRAVAR_MS = 15_000;
const PRAZO_DO_CONHECIMENTO_MS = 10_000;

// Só esta VM, descartável, tem esta regra: aqui se instala o que o projeto precisar. Não pode ir para `PREPARO_COMUM`, que
// também é o da imagem.
const SUDO_COMPLETO =
  `regra=$(mktemp) && echo '${USUARIO_DA_SALA.nome} ALL=(ALL) NOPASSWD: ALL' > "$regra" && visudo -cf "$regra" && ` +
  'install -m 440 "$regra" /etc/sudoers.d/api-preparo && rm "$regra"';

// A unidade é transitória: some quando a VM desliga.
const GARANTIR_O_AGENTE =
  `systemctl is-active --quiet ${UNIDADE_DO_AGENTE} || { systemctl reset-failed ${UNIDADE_DO_AGENTE} 2>/dev/null; ${INICIO_DO_AGENTE}; }`;

/**
 * A VM em que o agente descobre como rodar um projeto. Parte de um Ubuntu limpo, na rede e no perfil das salas, e nunca vira
 * imagem: a receita é provada em outra. Só mexe em instâncias com a marca dela.
 */
export class VmDoPreparo {
  private readonly emUso = new Map<string, Promise<unknown>>(); // por nome: ligar e desligar são um de cada vez

  constructor(private readonly d: DependenciasDaVm) {}

  /** Leva minutos. Se falhar, ou se quem pediu desistir, a VM é apagada. */
  criar(projeto: Projeto, id: string, opcoes: OpcoesDaCriacao = {}): Promise<{ host: string; commit: string }> {
    return this.montar(projeto, id, opcoes, senhasDaDemonstracao(projeto.demonstracao), async ({ incus, nome, desistir, aoAvancar, segredos, senhas }) => {
      aoAvancar('criando a máquina de teste');
      await incus.lancarVm(IMAGEM, nome, Object.fromEntries([MARCA_DO_PREPARO]), { semSePassarPorOutra: true });
      await incus.aguardarAgente(nome, LIMITE_DA_VM_MS, desistir);
      for (const [indice, comando] of PREPARO_COMUM.entries()) {
        aoAvancar(`preparando a máquina de teste, ${indice + 1} de ${PREPARO_COMUM.length}`);
        await incus.executarComSucesso(nome, comando);
      }
      await incus.executarComSucesso(nome, SUDO_COMPLETO);

      const commit = await receberCodigo(incus, nome, () => obterCodigoOuDesistir(() => this.d.obterCodigo(projeto), desistir), aoAvancar);
      await criarRascunho(incus, nome);
      // É com este commit que a entrega é conferida, seja o que for que o agente faça na pasta.
      await incus.executarComSucesso(nome, 'git update-ref refs/sala/origem HEAD', { comoSala: true, pasta: PASTA_DO_PROJETO });
      await enviarAmbienteDaAplicacao(incus, nome, { variaveis: {} }, segredos, senhas);
      if (projeto.dadosFicticios) await enviarDadosFicticios(incus, nome, projeto.dadosFicticios);

      await prepararAgente(incus, nome, this.d.empacotarAgente, aoAvancar);
      return { commit };
    });
  }

  /** Uma cópia da imagem que as salas usam, com o código mais novo, para estudar o projeto sem prepará-lo de novo. */
  async criarDaImagem(projeto: Projeto, id: string, opcoes: OpcoesDaCriacao = {}): Promise<{ host: string; commit: string; receita: Receita }> {
    return this.montar(projeto, id, opcoes, [], async ({ incus, nome, desistir, aoAvancar, segredos, senhas }) => {
      aoAvancar('copiando a versão em uso do projeto');
      const receita = await this.d.usarImagem(projeto.id, async () => {
        const lida = await this.d.lerReceita(projeto.id);
        const origem = `${nomeDaImagem('base', projeto.id)}/${SNAPSHOT_PRONTO}`;
        await incus.copiar(origem, nome, Object.fromEntries([MARCA_DO_PREPARO]), { semSePassarPorOutra: true });
        return lida;
      });
      senhas.push(...senhasDaDemonstracao(projeto.demonstracao, receita.demonstracao));
      aoAvancar('ligando a máquina de teste');
      await incus.iniciar(nome);
      await incus.aguardarAgente(nome, LIMITE_DA_VM_MS, desistir);
      await incus.executarComSucesso(nome, SUDO_COMPLETO);

      aoAvancar('obtendo o código');
      const { arquivoTar, commit } = await obterCodigoOuDesistir(() => this.d.obterCodigo(projeto), desistir);
      try {
        await incus.enviarArquivo(nome, arquivoTar, PACOTE_NA_VM);
      } finally {
        await rm(arquivoTar, { force: true });
      }
      await atualizarCodigo(incus, nome, receita.ajuste);
      await enviarAmbienteDaAplicacao(incus, nome, receita, segredos, senhas);
      if (projeto.dadosFicticios) await enviarDadosFicticios(incus, nome, projeto.dadosFicticios);
      return { commit, receita };
    });
  }

  /** O que é igual nas duas: conferir antes, pôr o agente no ar depois, e não deixar a VM se algo falhar. */
  private async montar<T extends { commit: string; receita?: Receita }>(
    projeto: Projeto, id: string, { desistir = new AbortController().signal, aoAvancar = () => {} }: OpcoesDaCriacao, senhas: string[],
    fazer: (m: Montagem) => Promise<T>,
  ): Promise<T & { host: string }> {
    if (!eIdDeSala(id)) throw new Error('O identificador do preparo é inválido.');
    const nome = nomeDoPreparo(projeto.id, id);
    const incus = this.d.incus.ateDesistir(desistir);
    await exigirDadosFicticios(projeto.dadosFicticios);
    const segredos = await this.d.segredosDeTeste(projeto.id);
    if (await this.achar(nome)) throw new Error(`Já existe uma VM ${nome}.`);
    await conferirEspaco(incus, 1);

    try {
      const feita = await fazer({ incus, nome, desistir, aoAvancar, segredos, senhas });
      await this.instalarAgente(incus, nome, projeto, id, feita.commit, segredos, feita.receita?.demonstracao);
      aoAvancar('iniciando o agente');
      return { ...feita, host: await this.iniciarAgente(incus, nome, id, desistir) };
    } catch (erro) {
      await this.remover(projeto.id, id).catch((falha: unknown) => {
        console.error('A VM %s não pôde ser apagada: %s', nome, resumirFalha(falha));
      });
      desistir.throwIfAborted();
      const mensagem = erro instanceof Error ? erro.message : String(erro);
      throw new Error(resumirFalha(ocultarSegredos(mensagem, protegidos(segredos), senhas)));
    }
  }

  /**
   * Devolve o endereço, que pode ser outro, com o serviço do agente já respondendo. `renovar`: depois de uma espera, o agente
   * recebe o que o projeto tem agora, como um segredo de teste que ele pediu.
   */
  async ligar(
    projetoId: string, id: string, desistir: AbortSignal = new AbortController().signal, renovar?: { projeto: Projeto; commit: string },
  ): Promise<string> {
    return this.naVez(nomeDoPreparo(projetoId, id), async () => {
      const { nome, status } = await this.exigir(projetoId, id);
      const incus = this.d.incus.ateDesistir(desistir);
      const noAr = status !== DESLIGADA && (await this.estaNoAr(incus, nome, desistir));
      if (!noAr) {
        if (status !== DESLIGADA) await this.forcarParada(projetoId, id);
        await incus.iniciar(nome);
        await incus.aguardarAgente(nome, this.d.prazos?.vmMs ?? LIMITE_DA_VM_MS, desistir);
      }
      if (renovar) {
        const { projeto, commit } = renovar;
        const segredos = await this.d.segredosDeTeste(projetoId);
        await incus.executarComSucesso(nome, `systemctl stop ${UNIDADE_DO_AGENTE} 2>/dev/null || true`);
        await enviarAmbienteDaAplicacao(incus, nome, { variaveis: {} }, segredos, senhasDaDemonstracao(projeto.demonstracao));
        await this.instalarAgente(incus, nome, projeto, id, commit, segredos);
      }
      return this.iniciarAgente(incus, nome, id, desistir);
    });
  }

  /** O disco fica como está; o que roda na VM, não. Só volta com ela parada: é quando a vaga fica livre. */
  async desligar(projetoId: string, id: string): Promise<void> {
    await this.naVez(nomeDoPreparo(projetoId, id), async () => {
      const { nome, status } = await this.exigir(projetoId, id);
      if (status === DESLIGADA) return;
      try {
        await this.d.incus.desligarNoPrazo(nome, PRAZO_PARA_DESLIGAR_MS);
        await this.aguardarParada(projetoId, id);
      } catch {
        // Um serviço que o agente instalou, ou o próprio projeto, pode segurar o desligamento para sempre.
        await this.forcarParada(projetoId, id);
      }
    });
  }

  /** A que não existe conta como removida, e a que não é da plataforma fica. */
  async remover(projetoId: string, id: string): Promise<void> {
    const { remocaoMs: prazoMs, intervaloMs } = this.d.prazos ?? {};
    await removerInsistindo(this.d.incus, nomeDoPreparo(projetoId, id), MARCA_DO_PREPARO[0], { prazoMs, intervaloMs });
  }

  async listar(): Promise<PreparoListado[]> {
    return (await this.d.incus.listar()).flatMap(({ nome, status, config }) => {
      const lido = lerNomeDoPreparo(nome);
      if (!lido || (config && !temAMarca(config))) return [];
      return [{ ...lido, ligada: config !== null && status !== DESLIGADA, ...(!config && { emTransicao: true as const }) }];
    });
  }

  private async naVez<T>(nome: string, fazer: () => Promise<T>): Promise<T> {
    const vez = (this.emUso.get(nome) ?? Promise.resolve()).then(fazer);
    const fim = vez.catch(() => {}).then(() => {
      if (this.emUso.get(nome) === fim) this.emUso.delete(nome);
    });
    this.emUso.set(nome, fim);
    return vez;
  }

  /** A que está desligando ainda consta como ligada, como a de uma plataforma que parou no meio do `desligar`. */
  private async estaNoAr(incus: ClienteIncus, nome: string, desistir: AbortSignal): Promise<boolean> {
    try {
      await incus.aguardarAgente(nome, this.d.prazos?.vmMs ?? LIMITE_DA_VM_MS, desistir);
    } catch {
      desistir.throwIfAborted();
      return false;
    }
    const { saida } = await incus.executar(nome, 'systemctl is-system-running', { limiteMs: PRAZO_PARA_GRAVAR_MS });
    return !/^(stopping|offline|unknown)\b/.test(saida.trim());
  }

  /** Confere a marca de novo: desde a última vez passou tempo, e forçar não tem volta. */
  private async forcarParada(projetoId: string, id: string): Promise<void> {
    const { nome, status } = await this.exigir(projetoId, id);
    if (status === DESLIGADA) return;
    await this.d.incus.executar(nome, 'sync', { limiteMs: PRAZO_PARA_GRAVAR_MS }).catch(() => {}); // se ainda der
    let falha = '';
    await this.d.incus.desligarAForca(nome, PRAZO_PARA_FORCAR_MS).catch((erro: unknown) => (falha = ` ${resumirFalha(erro)}`)); // ela pode ter parado antes
    await this.aguardarParada(projetoId, id).catch((erro: unknown) => { throw new Error(`${(erro as Error).message}${falha}`); });
  }

  private async aguardarParada(projetoId: string, id: string): Promise<void> {
    const { paradaMs = PRAZO_DA_PARADA_MS, intervaloMs = INTERVALO_MS } = this.d.prazos ?? {};
    const prazo = performance.now() + paradaMs;
    for (;;) {
      const { nome, status } = await this.exigir(projetoId, id);
      if (status === DESLIGADA) return;
      if (performance.now() >= prazo) throw new Error(`A VM ${nome} não desligou.`);
      await esperar(intervaloMs);
    }
  }

  private async achar(nome: string): Promise<InstanciaIncus | undefined> {
    return (await this.d.incus.listar()).find((instancia) => instancia.nome === nome);
  }

  private async exigir(projetoId: string, id: string): Promise<InstanciaIncus> {
    const nome = nomeDoPreparo(projetoId, id);
    const instancia = await this.achar(nome);
    if (!instancia) throw new Error(`A VM ${nome} não existe mais.`);
    if (!temAMarca(instancia.config)) throw new Error(`A VM ${nome} não foi criada pela plataforma, ou ainda está sendo criada.`);
    return instancia;
  }

  /**
   * Os segredos só existem em arquivos: os argumentos ficam visíveis no `ps` e nas mensagens de erro. `daReceita`: os usuários da
   * que está em uso, que valem se o projeto não tiver os dele em arquivo.
   */
  private async instalarAgente(
    incus: ClienteIncus, nome: string, projeto: Projeto, id: string, commit: string, segredos: Record<string, string>, daReceita?: Demonstracao,
  ): Promise<void> {
    await incus.executarComSucesso(nome, PREPARO_DO_ENVIO);
    await comPastaTemporaria('api-agente-', async (pasta) => {
      const pacote = join(pasta, 'agente.tar.gz');
      const ambiente = join(pasta, 'api-agente.env');
      await this.d.empacotarAgente(pacote);
      await writeFile(ambiente, montarAmbienteDoPreparo({ token: this.d.token(id), projeto, segredos, demonstracao: Boolean(projeto.demonstracao ?? daReceita) }), { mode: 0o600 });
      await incus.enviarArquivo(nome, pacote, ENVIOS.pacote);
      await incus.enviarArquivo(nome, ambiente, ENVIOS.ambiente);
      let { demonstracao } = projeto;
      if (!demonstracao && daReceita) {
        demonstracao = join(pasta, 'demonstracao.json');
        await writeFile(demonstracao, JSON.stringify(daReceita), { mode: 0o600 });
      }
      if (demonstracao) await incus.enviarArquivo(nome, demonstracao, ENVIOS.demonstracao);
      const conhecimento = await this.obterConhecimento(projeto, commit);
      if (!conhecimento) return;
      const arquivo = join(pasta, 'conhecimento.json');
      await writeFile(arquivo, JSON.stringify(conhecimento), { mode: 0o600 });
      await incus.enviarArquivo(nome, arquivo, ENVIOS.conhecimento);
    });
    await incus.executarComSucesso(nome, INSTALACAO_DO_AGENTE);
  }

  /** Sem ele, o agente só descobre tudo do começo. */
  private async obterConhecimento(projeto: Projeto, commit: string): Promise<EntregaDeConhecimento | undefined> {
    const { conhecimento } = this.d;
    if (!conhecimento) return undefined;
    try {
      const entrega = await comLimite(PRAZO_DO_CONHECIMENTO_MS, () => conhecimento(projeto, commit), () => {
        throw new Error(`não terminou em ${PRAZO_DO_CONHECIMENTO_MS / 1000} s`);
      });
      return entrega.anotacoes.length > 0 ? entrega : undefined;
    } catch (erro) {
      console.error('Projeto %s: o conhecimento não foi enviado ao agente do preparo: %s', projeto.id, resumirFalha(erro));
      return undefined;
    }
  }

  private async iniciarAgente(incus: ClienteIncus, nome: string, id: string, desistir: AbortSignal): Promise<string> {
    const { intervaloMs = INTERVALO_MS, servicoMs = PRAZO_DO_SERVICO_MS } = this.d.prazos ?? {};
    await incus.executarComSucesso(nome, GARANTIR_O_AGENTE);
    const prazo = performance.now() + servicoMs;
    for (;;) {
      const host = await incus.ipv4(nome);
      if (host && (await this.d.responde(host, id))) return host;
      if (performance.now() >= prazo) {
        throw new Error(`O agente do preparo não respondeu em ${servicoMs / 1000} s. Veja journalctl -u ${UNIDADE_DO_AGENTE} na VM ${nome}.`);
      }
      await esperar(intervaloMs, undefined, { signal: desistir });
    }
  }
}

function temAMarca(config: Record<string, string> | null): boolean {
  const [chave, valor] = MARCA_DO_PREPARO;
  return config?.[chave] === valor;
}
