import { request } from 'node:http';
import type { TrocaDeTexto } from '../../agente/src/prova.ts';
import { ateDesistir } from '../com-limite.js';
import { eObjeto } from '../json.js';

export interface Pagina { status?: number; texto: string; vazia: boolean; telaDeErro?: string; carregando?: boolean }
export interface Desfecho { situacao: string; detalhe?: string }

/** O que a prova pede à VM. As falhas lançam, com o motivo que o serviço deu. */
export interface ServicoDaProva {
  comDesistencia(desistir: AbortSignal): ServicoDaProva;
  responde(): Promise<boolean>;
  ler(caminho: string, semEntrar?: boolean): Promise<Pagina>;
  entrar(usuario: number): Promise<Pagina>; // a posição dele na demonstração
  publicar(mudanca: TrocaDeTexto): Promise<Desfecho>;
  desfazer(): Promise<Desfecho>;
}

const PRAZOS = {
  saudeMs: 3000,
  leituraMs: 150_000,                 // o navegador da VM tem 60 s, e pode estar terminando a leitura anterior
  publicacaoMs: 60 * 60_000,          // compila, mexe no banco e espera a aplicação até duas vezes, com o maior prazo que a receita aceita
};
const LIMITE_DA_RESPOSTA = 3 * 1024 * 1024;
const LIMITE_DO_MOTIVO = 8000;

/** O que vem da VM não é confiável: o tamanho e o formato são conferidos, e só o motivo de uma falha é repetido. */
export class ClienteDaProva implements ServicoDaProva {
  constructor(
    private readonly endereco: { host: string; porta: number },
    private readonly token: string,
    private readonly prazos: Partial<typeof PRAZOS> = {},
    private readonly desistir?: AbortSignal,
  ) {}

  comDesistencia(desistir: AbortSignal): ClienteDaProva {
    return new ClienteDaProva(this.endereco, this.token, this.prazos, desistir);
  }

  responde(): Promise<boolean> {
    return this.chamar('GET', '/saude', undefined, this.prazo('saudeMs')).then(({ status }) => status === 200, () => false);
  }

  async ler(caminho: string, semEntrar = false): Promise<Pagina> {
    return lerPagina(await this.pedir('ler', { caminho, semEntrar }, 'leituraMs'));
  }

  async entrar(usuario: number): Promise<Pagina> {
    return lerPagina(await this.pedir('entrar', { usuario }, 'leituraMs'));
  }

  async publicar({ arquivo, de, para }: TrocaDeTexto): Promise<Desfecho> {
    return lerDesfecho(await this.pedir('publicar', { arquivo, de, para }, 'publicacaoMs'));
  }

  async desfazer(): Promise<Desfecho> {
    return lerDesfecho(await this.pedir('desfazer', {}, 'publicacaoMs'));
  }

  private prazo(qual: keyof typeof PRAZOS): number {
    return this.prazos[qual] ?? PRAZOS[qual];
  }

  private async pedir(rota: string, corpo: object, prazo: keyof typeof PRAZOS): Promise<Record<string, unknown>> {
    const { status, texto } = await this.chamar('POST', `/prova/${rota}`, JSON.stringify(corpo), this.prazo(prazo));
    let dados: unknown;
    try {
      dados = JSON.parse(texto);
    } catch {
      // Fica sem valor: a mensagem original mostraria um pedaço do que veio.
    }
    if (status === 422 && eObjeto(dados) && typeof dados.erro === 'string') throw new Error(dados.erro.slice(0, LIMITE_DO_MOTIVO));
    if (status !== 200) throw new Error(`O serviço da VM de prova respondeu ${status} ao pedido "${rota}".`);
    if (!eObjeto(dados)) throw formatoInvalido();
    return dados;
  }

  private async chamar(metodo: string, caminho: string, corpo: string | undefined, prazoMs: number): Promise<{ status?: number; texto: string }> {
    this.desistir?.throwIfAborted();
    const parada = new AbortController();
    const prazo = setTimeout(() => parada.abort(new Error('O serviço da VM de prova não respondeu a tempo.')), prazoMs);
    const resposta = () => this.receber(metodo, caminho, corpo, parada.signal).catch((erro: unknown) => {
      throw parada.signal.aborted ? parada.signal.reason : erro;
    });
    try {
      return await (this.desistir ? ateDesistir(this.desistir, resposta) : resposta());
    } finally {
      clearTimeout(prazo);
      parada.abort(); // quem desistiu não deixa a conexão aberta
    }
  }

  private receber(metodo: string, caminho: string, corpo: string | undefined, parada: AbortSignal): Promise<{ status?: number; texto: string }> {
    return new Promise((resolver, rejeitar) => {
      const { host, porta } = this.endereco;
      const pedido = request({
        host, port: porta, method: metodo, path: caminho, agent: false, signal: parada,
        headers: { authorization: `Bearer ${this.token}`, ...(corpo !== undefined && { 'content-type': 'application/json', 'content-length': Buffer.byteLength(corpo) }) },
      });
      pedido.on('error', rejeitar);
      pedido.on('response', async (resposta) => {
        try {
          const partes: Buffer[] = [];
          let tamanho = 0;
          for await (const parte of resposta as AsyncIterable<Buffer>) {
            tamanho += parte.length;
            if (tamanho > LIMITE_DA_RESPOSTA) throw new Error('A resposta do serviço da VM de prova é grande demais.');
            partes.push(parte);
          }
          resolver({ status: resposta.statusCode, texto: Buffer.concat(partes).toString() });
        } catch (erro) {
          rejeitar(erro);
        }
      });
      pedido.end(corpo);
    });
  }
}

const formatoInvalido = () => new Error('O serviço da VM de prova mandou uma resposta num formato inválido.');

function lerPagina({ status, texto, vazia, telaDeErro, carregando }: Record<string, unknown>): Pagina {
  if (status !== undefined && !Number.isInteger(status)) throw formatoInvalido();
  if (typeof texto !== 'string' || typeof vazia !== 'boolean' || (telaDeErro !== undefined && typeof telaDeErro !== 'string')) throw formatoInvalido();
  return { ...(status !== undefined && { status: status as number }), texto, vazia, ...(telaDeErro !== undefined && { telaDeErro }), ...(carregando === true && { carregando }) };
}

function lerDesfecho({ situacao, registro, erros }: Record<string, unknown>): Desfecho {
  if (typeof situacao !== 'string') throw formatoInvalido();
  const detalhe = registro ?? erros;
  return { situacao, ...(typeof detalhe === 'string' && { detalhe: detalhe.slice(0, LIMITE_DO_MOTIVO) }) };
}
