import { readFileSync, realpathSync, statSync, writeFileSync } from 'node:fs';
import type { IncomingMessage, Server, ServerResponse } from 'node:http';
import { join, sep } from 'node:path';
import type { CapturaDoNavegador, PaginaLida } from './captura.ts';
import type { Publicador, ResultadoDaPublicacao, ResultadoDeDesfazer } from './publicacao.ts';
import { criarServidorComRotas, lerCampos, lerCorpo, recusar } from './servidor.ts';

// O serviço da VM de prova, em que a plataforma confere uma receita antes de trocar a imagem. Não há conversa nem IA: quem
// publica, desfaz e lê a tela é a plataforma. Numa sala, nada disto é ligado.

/** Troca `de` por `para` em `arquivo`, um caminho dentro do projeto. */
export interface TrocaDeTexto { arquivo: string; de: string; para: string }
export interface PaginaConferida { status?: number; texto: string; vazia: boolean; telaDeErro?: string; carregando?: true }

export interface DependenciasDaProvaNaSala {
  rascunho: string;
  publicador: Pick<Publicador, 'publicar' | 'desfazer'>;
  captura: Pick<CapturaDoNavegador, 'ler' | 'lerComo'>;
  limpar: (texto: string) => string; // esconde os segredos de teste
}

const LIMITE_DO_ARQUIVO = 2_000_000;
const LIMITE_DO_TEXTO = 500; // de `de` e de `para`
const LIMITE_DO_CAMINHO = 2000;
const LIMITE_DO_REGISTRO = 8000;

// O que os servidores de desenvolvimento mostram com status 200.
const TELAS_DE_ERRO = [
  /An unhandled exception occurred/, /Fatal error: Uncaught/, /Parse error: syntax error/, /Traceback \(most recent call last\)/,
  /Cannot GET \/\S*/, /Failed to compile/, /Whitelabel Error Page/,
];

export class Prova {
  private readonly d: DependenciasDaProvaNaSala;

  constructor(dependencias: DependenciasDaProvaNaSala) {
    this.d = dependencias;
  }

  async publicar({ arquivo, de, para }: TrocaDeTexto): Promise<ResultadoDaPublicacao> {
    const caminho = this.dentroDoRascunho(arquivo);
    const conteudo = readFileSync(caminho, 'utf8');
    const partes = conteudo.split(de);
    if (partes.length === 1) throw new Error(`O arquivo ${arquivo} não tem o texto a trocar.`);
    if (conteudo.length + (partes.length - 1) * (para.length - de.length) > LIMITE_DO_ARQUIVO) throw new Error(`O arquivo ${arquivo} ficaria grande demais.`);
    writeFileSync(caminho, partes.join(para));
    const resultado = await this.d.publicador.publicar('Mudança de teste');
    if ('registro' in resultado) return { ...resultado, registro: this.resumir(resultado.registro) };
    return 'erros' in resultado ? { ...resultado, erros: this.resumir(resultado.erros) } : resultado;
  }

  async desfazer(): Promise<ResultadoDeDesfazer['situacao']> {
    return (await this.d.publicador.desfazer()).situacao;
  }

  async entrar(usuario: number): Promise<PaginaConferida> {
    return conferir(await this.d.captura.lerComo(usuario));
  }

  async ler(caminho: string, semEntrar: boolean): Promise<PaginaConferida> {
    return conferir(await this.d.captura.ler(caminho, { semEntrar }));
  }

  /** O fim do texto. Uma senha de demonstração, que só a plataforma esconde, não pode ficar pela metade no corte. */
  resumir(texto: string): string {
    const limpo = this.d.limpar(texto);
    if (limpo.length <= LIMITE_DO_REGISTRO) return limpo;
    const fim = limpo.slice(-LIMITE_DO_REGISTRO);
    const linha = fim.indexOf('\n') + 1; // a cortada sai inteira
    return linha > 0 ? fim.slice(linha) : '(A saída é uma linha só, grande demais para mostrar.)';
  }

  /** O arquivo de verdade, depois de seguir os atalhos, que poderiam levar para fora. */
  private dentroDoRascunho(arquivo: string): string {
    const recusado = new Error('O arquivo da mudança de teste precisa existir e ficar dentro do projeto.');
    const raiz = realpathSync(this.d.rascunho);
    let caminho: string;
    try {
      caminho = realpathSync(join(raiz, arquivo));
    } catch {
      throw recusado;
    }
    const partes = caminho.startsWith(raiz + sep) ? caminho.slice(raiz.length + 1).split(sep) : [];
    if (arquivo.startsWith('/') || partes.length === 0 || partes.includes('.git')) throw recusado;
    const situacao = statSync(caminho);
    if (!situacao.isFile()) throw recusado;
    if (situacao.size > LIMITE_DO_ARQUIVO) throw new Error(`O arquivo ${arquivo} é grande demais.`);
    return caminho;
  }
}

function conferir({ status, texto, vazia, sobreposicao, carregando }: PaginaLida): PaginaConferida {
  const telaDeErro = sobreposicao ?? TELAS_DE_ERRO.map((tela) => tela.exec(texto)?.[0]).find(Boolean)?.slice(0, 100);
  return { ...(status !== undefined && { status }), texto, vazia, ...(telaDeErro && { telaDeErro }), ...(carregando && { carregando }) };
}

/** Uma falha do que foi pedido responde 422, com o motivo, já sem segredos. */
export function criarServidorDaProva(prova: Prova, token: string): Server {
  const eTexto = (valor: unknown, limite: number): valor is string => typeof valor === 'string' && valor !== '' && valor.length <= limite;

  function rota(fazer: (campos: Record<string, unknown>) => Promise<object> | undefined) {
    return {
      metodo: 'POST',
      async atender(req: IncomingMessage, res: ServerResponse) {
        const corpo = await lerCorpo(req);
        if (corpo === undefined) return recusar(res, 413, 'O pedido é grande demais.');
        let resultado: object;
        try {
          const feito = fazer(lerCampos(corpo));
          if (!feito) return recusar(res, 400, 'O pedido não está no formato esperado.');
          resultado = await feito;
        } catch (erro) {
          return recusar(res, 422, prova.resumir(erro instanceof Error ? erro.message : String(erro)));
        }
        res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
        res.end(JSON.stringify(resultado));
      },
    };
  }

  return criarServidorComRotas(token, {
    '/prova/publicar': rota(({ arquivo, de, para }) =>
      eTexto(arquivo, LIMITE_DO_CAMINHO) && eTexto(de, LIMITE_DO_TEXTO) && eTexto(para, LIMITE_DO_TEXTO)
        ? prova.publicar({ arquivo, de, para }) : undefined),
    '/prova/desfazer': rota(async () => ({ situacao: await prova.desfazer() })),
    '/prova/entrar': rota(({ usuario }) => (Number.isInteger(usuario) && (usuario as number) >= 0 ? prova.entrar(usuario as number) : undefined)),
    '/prova/ler': rota(({ caminho, semEntrar = false }) =>
      eTexto(caminho, LIMITE_DO_CAMINHO) && typeof semEntrar === 'boolean' ? prova.ler(caminho, semEntrar) : undefined),
  });
}
