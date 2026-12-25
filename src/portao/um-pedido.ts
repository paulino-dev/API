import type { Socket } from 'node:net';
import { Duplex } from 'node:stream';

const LIMITE_DOS_CABECALHOS = 16 * 1024; // o do próprio Node
const FIM_DOS_CABECALHOS = '\r\n\r\n';
const PRAZO_DA_DESPEDIDA_MS = 1000;
const PEDACO_PEQUENO = 4096;
const DESCANSO_MS = 5;

/**
 * Uma conexão da sala, da qual o servidor HTTP só vê um pedido: os cabeçalhos e o corpo do tamanho que eles anunciam.
 * O que vier além não é lido. Pedidos em sequência e corpos em milhões de pedaços travariam a plataforma só para serem
 * interpretados.
 */
export class UmPedido extends Duplex {
  private cabecalhos = Buffer.alloc(0);
  private faltam?: number; // bytes do corpo; indefinido enquanto os cabeçalhos não acabam
  private sobrou = false; // há bytes que não serão lidos

  private cheio = false; // quem lê ainda não deu conta do que já chegou
  private descanso?: NodeJS.Timeout;

  constructor(private readonly socket: Socket) {
    super();
    socket.on('data', (dados: Buffer) => {
      this.receber(dados);
      // De byte em byte, cada leitura custaria muito mais do que traz: depois de uma pausa curta, vem tudo junto.
      if (dados.length < PEDACO_PEQUENO) {
        this.descanso ??= setTimeout(() => {
          this.descanso = undefined;
          if (!this.sobrou && !this.cheio) socket.read(); // parado, entrega a fila inteira num pedaço só
          this.regular();
        }, DESCANSO_MS);
      }
      this.regular();
    });
    socket.on('end', () => this.destroyed || this.push(null));
    socket.on('error', () => this.destroy());
    socket.on('close', () => this.destroy());
  }

  private receber(dados: Buffer): void {
    if (this.destroyed) return;
    if (this.faltam !== undefined) return this.entregar(dados);
    this.cabecalhos = Buffer.concat([this.cabecalhos, dados]);
    const fim = this.cabecalhos.indexOf(FIM_DOS_CABECALHOS);
    if (fim > LIMITE_DOS_CABECALHOS || (fim < 0 && this.cabecalhos.length > LIMITE_DOS_CABECALHOS)) return void this.destroy();
    if (fim < 0) return;
    const [cabecalhos, resto] = [this.cabecalhos.subarray(0, fim + 4), this.cabecalhos.subarray(fim + 4)];
    const texto = cabecalhos.toString('latin1');
    this.faltam = Number(/^content-length:[ \t]*(\d+)[ \t]*\r$/im.exec(texto)?.[1] ?? 0);
    this.sobrou = /^transfer-encoding:/im.test(texto); // vem um corpo que não será lido: o portão recusa
    this.cabecalhos = Buffer.alloc(0);
    this.push(cabecalhos);
    this.entregar(resto);
  }

  private entregar(dados: Buffer): void {
    const doPedido = dados.subarray(0, this.faltam);
    this.faltam! -= doPedido.length;
    this.sobrou ||= dados.length > doPedido.length;
    if (doPedido.length > 0) this.cheio = !this.push(doPedido);
  }

  override _read(): void {
    this.cheio = false;
    this.regular();
  }

  private regular(): void {
    if (this.destroyed || this.sobrou || this.cheio || this.descanso) this.socket.pause();
    else this.socket.resume();
  }

  /** É como o servidor HTTP fecha a conexão depois da resposta; sem ele, só avisaria o fim e esperaria o outro lado. */
  destroySoon(): void {
    this.end(() => this.destroy());
  }

  override _write(dados: Buffer, _codificacao: BufferEncoding, pronto: (erro?: Error | null) => void): void {
    this.socket.write(dados, pronto);
  }

  override _final(pronto: () => void): void {
    this.socket.end(() => pronto());
  }

  override _destroy(erro: Error | null, pronto: (erro: Error | null) => void): void {
    const { socket } = this;
    clearTimeout(this.descanso);
    // Fechar com bytes por ler apaga, do outro lado, a resposta que ainda não foi lida: antes, um tempo para ela chegar.
    if (this.writableFinished && (this.sobrou || this.faltam !== 0)) {
      socket.pause();
      const prazo = setTimeout(() => socket.destroy(), PRAZO_DA_DESPEDIDA_MS);
      socket.once('close', () => clearTimeout(prazo));
    } else socket.destroy();
    pronto(erro);
  }
}
