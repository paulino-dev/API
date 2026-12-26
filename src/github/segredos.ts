import { open, readFile } from 'node:fs/promises';
import { ErroDeEnvio } from './erro-de-envio.js';
import type { Quarentena } from './quarentena.js';

// Os bytes viram texto em latin1, que não perde nenhum: o conteúdo pode ser binário ou ter qualquer codificação.

const NENHUM = /^0+$/;
const PASTA = '040000';
const SUBMODULO = '160000';
const MODOS_SEM_CONTEUDO = [PASTA, SUBMODULO];
const MAXIMO_PARA_PARECIDOS = 100; // acima disso, o git só reconhece como movido ou copiado o arquivo idêntico
const LIMITE_DA_CAUSA = 4000;
export const PEDACO_EM_BYTES = 1024 * 1024; // do que se lê de cada vez: procurar num arquivo inteiro pararia a plataforma

type Achados = Set<number>; // posições na lista de segredos
interface Mudanca { commit: string; modo: string; antes: string; depois: string; situacao: string; caminho: string }

/**
 * Lança se um dos commits, dados do último ao primeiro, traz um segredo que o repositório não tinha naquele arquivo.
 * Olha commit a commit: o que um tirou continua no histórico do outro.
 */
export async function recusarSegredos(
  repositorio: Quarentena, origem: string, commits: string[], segredos: string[],
): Promise<void> {
  const formas = segredos.map(formasDe).filter((lista) => lista.length > 0);
  if (formas.length === 0 || commits.length === 0) return;
  const procurarNo = (limpo: string): number[] => formas.flatMap((lista, i) => (lista.some((forma) => limpo.includes(forma)) ? [i] : []));
  const procurar = (texto: string): Achados => new Set(procurarNo(semQuebras(texto)));
  const maior = Math.max(...formas.flat().map(({ length }) => length));
  const porPedacos = async (pedacos: AsyncIterable<string>): Promise<Achados> => {
    const achados: Achados = new Set();
    let limpo = '';
    for await (const pedaco of pedacos) {
      // Com o fim do anterior, em que um segredo pode ter começado.
      limpo = (maior > 1 ? limpo.slice(1 - maior) : '') + semQuebras(pedaco);
      for (const achado of procurarNo(limpo)) achados.add(achado);
    }
    return achados;
  };

  const daOrigem = await lerArvore(repositorio, origem);
  const mudancas = await lerMudancas(repositorio, commits, '--no-renames');

  const conhecidos = procurar(daOrigem.caminhos.join('\n'));
  const nomesNovos = mudancas.filter(({ situacao }) => situacao === 'A').map(({ caminho }) => caminho);
  if (temNovo(procurar(nomesNovos.join('\n')), conhecidos)) throw comSegredo();

  // O que já estava na origem, como um arquivo movido ou de volta ao que era, não é novidade.
  const novos = mudancas.filter(({ modo, depois }) =>
    !NENHUM.test(depois) && !MODOS_SEM_CONTEUDO.includes(modo) && !daOrigem.objetos.has(depois));
  const achados = await procurarNosObjetos(repositorio, [...commits, ...novos.map(({ depois }) => depois)], porPedacos);
  if (commits.some((commit) => achados.has(commit))) throw comSegredo();

  const suspeitas = novos.filter(({ depois }) => achados.has(depois));
  if (suspeitas.length === 0) return;
  const comSuspeita = [...new Set(suspeitas.map(({ commit }) => commit))];
  const chaveDe = ({ commit, caminho }: Mudanca) => `${commit} ${caminho}`;
  // De onde veio cada arquivo: dele mesmo ou daquele de que foi movido ou copiado.
  const fontes = new Map((await lerMudancas(
    repositorio, comSuspeita, '--find-renames', '--find-copies-harder', `-l${MAXIMO_PARA_PARECIDOS}`,
  )).map((mudanca) => [chaveDe(mudanca), mudanca.antes]));
  const fonteDe = (mudanca: Mudanca) => fontes.get(chaveDe(mudanca)) ?? mudanca.antes;
  const nasFontes = await procurarNosObjetos(
    repositorio, suspeitas.map(fonteDe).filter((fonte) => !NENHUM.test(fonte)), porPedacos,
  );
  for (const suspeita of suspeitas) {
    if (temNovo(achados.get(suspeita.depois)!, nasFontes.get(fonteDe(suspeita)))) throw comSegredo();
  }
}

/** Tira de um texto a chave e os segredos, e o encurta. O git pode quebrar um segredo de várias linhas ao escrevê-lo. */
export function limparCausa(causa: string, chave: string, segredos: string[]): string {
  const escapar = (texto: string) => texto.replace(/[\\^$.*+?()[\]{}|]/g, '\\$&');
  const partes = [chave, encodeURIComponent(chave), ...segredos.flatMap((segredo) => [segredo, ...segredo.split('\n')])]
    .map((parte) => parte.trim()).filter(Boolean).sort((a, b) => b.length - a.length);
  const limpa = partes.length > 0 ? causa.replace(new RegExp(partes.map(escapar).join('|'), 'g'), '***') : causa;
  return limpa.slice(-LIMITE_DA_CAUSA);
}

const comSegredo = () =>
  new ErroDeEnvio('Uma alteração da sala traz o valor de um segredo de teste do projeto, por isso não foi enviada.', true);

const temNovo = (achados: Achados, conhecidos: Achados = new Set()) => [...achados].some((achado) => !conhecidos.has(achado));

/** Sem o que muda com o fim de linha, e sem os zeros entre as letras de um arquivo UTF-16. */
const semQuebras = (texto: string) => texto.replace(/[\r\0]/g, '');

/** O segredo como aparece em UTF-8 e, se couber, em latin1 ou UTF-16. */
function formasDe(segredo: string): string[] {
  const limpo = semQuebras(segredo).trim();
  if (!limpo) return [];
  const emUtf8 = Buffer.from(limpo).toString('latin1');
  return /^[\0-\xff]*$/.test(limpo) && emUtf8 !== limpo ? [emUtf8, limpo] : [emUtf8];
}

async function lerArvore(repositorio: Quarentena, commit: string): Promise<{ objetos: Set<string>; caminhos: string[] }> {
  const saida = await readFile(await repositorio.gravar([], 'ls-tree', '-r', '-t', '-z', commit), 'latin1');
  const objetos = new Set<string>();
  const caminhos: string[] = [];
  for (const item of saida.split('\0').filter(Boolean)) {
    const separador = item.indexOf('\t');
    objetos.add(item.slice(0, separador).split(' ')[2]!);
    caminhos.push(item.slice(separador + 1));
  }
  return { objetos, caminhos };
}

async function lerMudancas(repositorio: Quarentena, commits: string[], ...opcoes: string[]): Promise<Mudanca[]> {
  const saida = await readFile(
    await repositorio.gravar(commits, 'diff-tree', '--stdin', '-r', '-t', '-z', ...opcoes), 'latin1',
  );
  const campos = saida.split('\0');
  const mudancas: Mudanca[] = [];
  let commit = '';
  for (let i = 0; i < campos.length - 1; i++) {
    const campo = campos[i]!;
    if (!campo.startsWith(':')) {
      commit = campo;
      continue;
    }
    const [, modo, antes, depois, situacao] = campo.slice(1).split(' ') as [string, string, string, string, string];
    if (/^[RC]/.test(situacao)) i++; // antes do caminho vem o de origem
    mudancas.push({ commit, modo, antes, depois, situacao, caminho: campos[++i]! });
  }
  return mudancas;
}

/** Só os objetos em que algo foi achado. */
async function procurarNosObjetos(
  repositorio: Quarentena, ids: string[], procurar: (pedacos: AsyncIterable<string>) => Promise<Achados>,
): Promise<Map<string, Achados>> {
  const achados = new Map<string, Achados>();
  if (ids.length === 0) return achados;
  const arquivo = await open(await repositorio.gravar([...new Set(ids)], 'cat-file', '--batch'));
  try {
    const { size } = await arquivo.stat();
    const ler = async (posicao: number, tamanho: number) => {
      const { buffer, bytesRead } = await arquivo.read(Buffer.alloc(tamanho), 0, tamanho, posicao);
      return buffer.toString('latin1', 0, bytesRead);
    };
    for (let posicao = 0; posicao < size;) {
      // "<id> <tipo> <tamanho>", o conteúdo e uma quebra de linha.
      const [cabecalho] = (await ler(posicao, 100)).split('\n') as [string];
      const [id, tipo, tamanho] = cabecalho.split(' ') as [string, string, string];
      if (!/^\d+$/.test(tamanho ?? '')) throw new Error(`Objeto que não pôde ser lido: ${cabecalho}`);
      const inicio = posicao + cabecalho.length + 1;
      const fim = inicio + Number(tamanho);
      // Entre uma leitura e outra, a plataforma atende o resto.
      const pedacos = async function* () {
        for (let onde = inicio; onde < fim; onde += PEDACO_EM_BYTES) {
          const pedaco = await ler(onde, Math.min(PEDACO_EM_BYTES, fim - onde));
          yield tipo === 'commit' && onde === inicio ? textoDoCommit(pedaco) : pedaco;
        }
      };
      const resultado = await procurar(pedacos());
      if (resultado.size > 0) achados.set(id, resultado);
      posicao = fim + 1;
    }
  } finally {
    await arquivo.close();
  }
  return achados;
}

const CAMPO_DE_HASH = /^(tree|parent) ([0-9a-f]{40}|[0-9a-f]{64})$/;

/** Do começo dele, tudo o que alguém escreveu: sem os hashes e as datas, em que um segredo curto apareceria. */
function textoDoCommit(conteudo: string): string {
  const fim = conteudo.indexOf('\n\n');
  if (fim < 0) return conteudo;
  const campos = conteudo.slice(0, fim).split('\n').filter((linha) => !CAMPO_DE_HASH.test(linha));
  return [...campos.map((linha) => linha.replace(/^(author|committer) (.*) \d+ [+-]\d+$/, '$2')), conteudo.slice(fim + 2)].join('\n');
}
