import type { ConteudoDoPonto } from '../../agente/src/protocolo.ts';
import { emLinhas, emUmaLinha } from '../conhecimento/filtro.js';
import { enderecoDoRepositorio, type NomeDaImagem } from '../github/issues.js';
import { eIdDeSala } from '../salas/configuracao-da-sala.js';

export interface PontoParaIssue extends Pick<ConteudoDoPonto, 'titulo' | 'descricao' | 'frase' | 'fraseDe' | 'tela' | 'simulado'> {
  id: string; // o uuid do ponto, que vai na marca
  salaId: string;
  numero: number;
  repositorio: string; // onde a issue é criada
  quemAbriu: string; // o nome de quem abriu a sala; nunca o e-mail
  data: Date;
  imagens: NomeDaImagem[]; // as que o ponto tem, mesmo que não possam ser anexadas
  /** `commits`: só os que já estão na branch. `branch`: só se ela existe no GitHub. */
  codigo: { commits: string[]; branch?: string } | 'so-le' | 'desfeito' | 'sem-mudanca';
  reveIssue?: number;
}

const INVISIVEL = '\u200b'; // desfaz menções e links, e não aparece
const MAXIMO_DE_COMMITS = 20; // o corpo de uma issue tem limite de tamanho
const SEM_CODIGO = {
  'so-le': 'o código do protótipo não está no GitHub, porque a chave do projeto só permite ler.',
  desfeito: 'as mudanças desta solicitação foram desfeitas na sala.',
  'sem-mudanca': 'nada foi alterado na sala para esta solicitação.',
};
const ENTIDADES: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;' };
const DIA = new Intl.DateTimeFormat('pt-BR', { day: '2-digit', month: '2-digit', year: 'numeric', timeZone: 'America/Sao_Paulo' });
const LISTA = new Intl.ListFormat('pt-BR');

/** Invisível na página: diz de que ponto é a issue, para não criar outra. */
export const marcaDoPonto = (id: string) => `<!-- api-ponto:${id} -->`;

/** Só a plataforma escreve Markdown: todo texto que vem de fora passa por `neutralizar`. */
export function montarIssue(ponto: PontoParaIssue): { titulo: string; corpo: string } {
  const { id, salaId, numero, titulo, descricao, frase, fraseDe, tela, simulado, quemAbriu, data, imagens, codigo, reveIssue } = ponto;
  const temBranch = typeof codigo === 'object' && branchDe(codigo) !== undefined;
  const partes = [
    frase && neutralizar(frase).split('\n').map((linha) => `> ${linha}`.trimEnd()).join('\n'),
    frase && fraseDe && `Frase de ${nome(fraseDe)}, da equipe.`,
    tela && `**Tela:** ${neutralizar(tela)}`,
    `**Conclusão:** ${neutralizar(descricao)}`,
    simulado && `**Simulado na sala, sem efeito real:** ${neutralizar(simulado)}`,
    reveIssue && `Revê a solicitação #${reveIssue}.`,
    imagens.length > 0 && linhaDasImagens(imagens, `sala ${salaId}, ponto ${numero}`),
    `**No código:** ${typeof codigo === 'object' ? linhaDoCodigo(codigo, ponto.repositorio) : SEM_CODIGO[codigo]}`,
    `Solicitação de ${nome(quemAbriu)}, combinada num protótipo em ${DIA.format(data)}.\n`
      + `${temBranch ? 'O código da branch é um protótipo, para referência. ' : ''}A solicitação ainda não foi analisada.`,
    marcaDoPonto(id),
  ];
  // O título não é Markdown: uma barra ou uma entidade apareceriam nele.
  return { titulo: semLinks(emUmaLinha(titulo)), corpo: partes.filter(Boolean).join('\n\n') };
}

/** O texto como foi escrito, sem que o GitHub faça dele menção, referência, link, HTML ou Markdown. */
export function neutralizar(texto: string): string {
  // Sem o recuo, que faria de uma linha um bloco de código.
  return emLinhas(texto).split('\n').map((linha) => semMarkdown(semLinks(linha.trim()))).join('\n');
}

/** Um endereço do GitHub vira referência a partir de qualquer pedaço: por isso, um invisível depois de cada sinal. */
const semLinks = (texto: string) => texto.replace(/(?<=\S)[/.](?=\S)|[:@#](?=\S)|GH-(?=\d)/gi, `$&${INVISIVEL}`);

const semMarkdown = (linha: string) => linha
  .replace(/[\\`*_[\]~|]|^[-+=#]|(?<=^\d{1,9})[.)](?=\s|$)/g, '\\$&')
  .replace(/[&<>]/g, (sinal) => ENTIDADES[sinal]!)
  .replaceAll('$', () => `${INVISIVEL}$`); // aqui, uma barra não impede a fórmula

const nome = (texto: string) => neutralizar(emUmaLinha(texto));

function linhaDasImagens(imagens: NomeDaImagem[], onde: string): string {
  const [ficam, as] = imagens.length > 1 ? ['as imagens ficam', 'as'] : ['a imagem fica', 'a'];
  return `${imagens.map((imagem) => `**${imagem}**`).join(' / ')}: ${ficam} na administração da plataforma (${onde}) `
    + `e, quando o GitHub ${as} aceita, também no fim desta issue.`;
}

type Codigo = Exclude<PontoParaIssue['codigo'], string>;

const branchDe = ({ branch }: Codigo) => (branch?.startsWith('sala/') && eIdDeSala(branch.slice('sala/'.length)) ? branch : undefined);

function linhaDoCodigo(codigo: Codigo, repositorio: string): string {
  const endereco = enderecoDoRepositorio(repositorio);
  const branch = branchDe(codigo);
  const commits = codigo.commits.filter((commit) => /^[0-9a-f]{40}$/.test(commit));
  const links = commits.slice(0, MAXIMO_DE_COMMITS).map((commit) => `[${commit.slice(0, 7)}](${endereco}/commit/${commit})`);
  if (commits.length > links.length) links.push(`outros ${commits.length - links.length}`);
  const partes = [
    links.length > 0 && `${links.length > 1 ? 'commits' : 'commit'} ${LISTA.format(links)}`,
    branch && `na branch [${branch}](${endereco}/tree/${branch})`,
  ].filter(Boolean);
  return partes.length ? `${partes.join(', ')}.` : 'a branch da sala ainda não estava no GitHub quando esta issue foi criada.';
}
