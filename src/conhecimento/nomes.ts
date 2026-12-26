import type { Projeto } from '../projetos/projetos.js';

// De tão comuns, não dizem de que projeto se trata: um repositório chamado `api` não pode impedir toda anotação sobre API.
const GENERICAS = new Set([
  'admin', 'api', 'app', 'aplicacao', 'aplicativo', 'back', 'backend', 'cliente', 'client', 'core', 'crud', 'dashboard', 'demo', 'dev', 'docs', 'front',
  'frontend', 'gateway', 'infra', 'main', 'mobile', 'monorepo', 'nova', 'novo', 'plataforma', 'portal', 'projeto', 'project', 'server', 'service', 'servico',
  'servidor', 'sistema', 'site', 'system', 'test', 'teste', 'ui', 'web', 'worker',
]);
// O nome de uma tecnologia também não: um repositório `vue-app` não pode impedir toda anotação sobre Vue. Sem acentos nem pontuação.
const TECNOLOGIAS = new Set([
  // linguagens
  'clojure', 'cpp', 'csharp', 'css', 'dart', 'elixir', 'erlang', 'fsharp', 'go', 'golang', 'groovy', 'haskell', 'html', 'java', 'javascript', 'js', 'kotlin',
  'lua', 'perl', 'php', 'python', 'ruby', 'rust', 'sass', 'scala', 'sql', 'swift', 'ts', 'typescript',
  // plataformas e frameworks
  'angular', 'angularjs', 'aspnet', 'aspnetcore', 'astro', 'blazor', 'bootstrap', 'bun', 'deno', 'django', 'dotnet', 'drupal', 'efcore', 'electron', 'ember',
  'entityframework', 'expo', 'express', 'expressjs', 'fastapi', 'fastify', 'flask', 'flutter', 'gatsby', 'graphql', 'grpc', 'hibernate', 'ionic', 'jquery',
  'koa', 'laravel', 'magento', 'maui', 'micronaut', 'mvc', 'nest', 'nestjs', 'net', 'next', 'nextjs', 'node', 'nodejs', 'nuxt', 'nuxtjs', 'phoenix', 'prisma',
  'quarkus', 'rails', 'razor', 'react', 'reactjs', 'reactnative', 'remix', 'rest', 'signalr', 'solid', 'spring', 'springboot', 'strapi', 'svelte', 'sveltekit',
  'symfony', 'tailwind', 'vue', 'vuejs', 'winforms', 'wordpress', 'wpf',
  // bancos e filas
  'cassandra', 'dynamodb', 'elasticsearch', 'firebase', 'kafka', 'mariadb', 'mongo', 'mongodb', 'mssql', 'mysql', 'oracle', 'postgres', 'postgresql',
  'rabbitmq', 'redis', 'sqlite', 'sqlserver', 'supabase',
  // pacotes e ferramentas
  'alpine', 'ansible', 'apache', 'aws', 'azure', 'bundler', 'caddy', 'cargo', 'compose', 'composer', 'debian', 'docker', 'dockercompose', 'gcp', 'git',
  'github', 'gitlab', 'gradle', 'helm', 'jenkins', 'kubernetes', 'linux', 'maven', 'nginx', 'npm', 'nuget', 'pip', 'pnpm', 'podman', 'poetry', 'terraform',
  'tomcat', 'traefik', 'ubuntu', 'vercel', 'vite', 'webpack', 'yarn',
]);
const COMUNS = new Set([...GENERICAS, ...TECNOLOGIAS, ...'0123456789']); // a versão também não distingue
const LIGACOES = /^(?:a|as|da|das|de|do|dos|e|o|os|para)$/; // sobram ao tirar a genérica: "Sistema de Pomar"
const MINIMO_PARA_PROCURAR = 3;

export type Identidade = Pick<Projeto, 'id' | 'nome' | 'repositorio'>;
/**
 * Onde as partes dele podem estar no texto. `palavra`: numa só, porque juntar as vizinhas o acharia por acaso. `frase`: também
 * em seguidas, separadas por espaço, hífen, ponto ou sublinhado. `solto`: em seguidas, com qualquer coisa no meio.
 */
interface Procurado { junto: string; onde: 'palavra' | 'frase' | 'solto' }

/**
 * Se um texto diz de que projeto veio: pelo nome, pelo repositório ou pelo id, como palavras inteiras, juntas ou separadas,
 * também dentro de um identificador, como `MinhaLojaContext`, sem diferenciar maiúsculas nem acentos. Conta também o que
 * sobra deles sem as palavras genéricas e as tecnologias das pontas. O que for só de genéricas, uma tecnologia só, ou muito
 * curto, conta apenas nas formas que o identificam; o que junta as duas, como `vue-app`, também quando aparece inteiro.
 */
export function criarCitador({ id, nome, repositorio }: Identidade): (texto: string) => boolean {
  const [dono = '', repo = ''] = repositorio.replace(/\/$/, '').replace(/\.git$/i, '').split('/').slice(-2);
  const procurados = [nome, repo, id].flatMap(procuradosDe);
  const identificam = formasQueIdentificam(id, dono, repo);
  const cita = (texto: string) => {
    const normal = normalizar(texto);
    if (identificam.test(normal)) return true;
    // Separar as palavras custa mais: só quando o nome aparece, inteiro ou não.
    const tudoJunto = normal.replace(/[^\p{L}\p{N}]+/gu, '');
    const presentes = procurados.filter(({ junto }) => tudoJunto.includes(junto));
    if (presentes.length === 0) return false;
    let separadas: string[][] | undefined;
    const palavras = () => (separadas ??= palavrasDe(texto));
    return presentes.some(({ junto, onde }) => {
      if (onde === 'solto') return temInteiro(palavras().flat(), junto);
      const trechos = onde === 'palavra' ? palavras() : frasesDe(texto).map((frase) => palavrasDe(frase).flat());
      return trechos.some((partes) => temInteiro(partes, junto));
    });
  };
  return (texto) => {
    const semEscapes = tirarEscapes(texto);
    return cita(texto) || (semEscapes !== texto && cita(semEscapes));
  };
}

/** O nome inteiro e, se for outro, o que ele tem de próprio. */
function procuradosDe(nome: string): Procurado[] {
  const partes = palavrasDe(nome).flat();
  const inteiro = partes.join('');
  const proprias = semComuns(partes);
  const proprio = proprias.join('');
  const ondeCom = (quantas: number, varias: Procurado['onde']) => (quantas === 1 ? 'palavra' : varias);
  const umaTecnologia = TECNOLOGIAS.has(inteiro) || TECNOLOGIAS.has(inteiro.replace(/\d+$/, ''));
  return [
    ...(inteiro.length >= MINIMO_PARA_PROCURAR && !umaTecnologia && !feitoSoDe(inteiro, GENERICAS)
      ? [{ junto: inteiro, onde: ondeCom(partes.length, feitoSoDe(inteiro, COMUNS) ? 'frase' : 'solto') }] : []),
    ...(proprio !== inteiro && proprio.replace(/\P{L}/gu, '').length >= MINIMO_PARA_PROCURAR
      ? [{ junto: proprio, onde: ondeCom(proprias.length, 'solto') }] : []),
  ];
}

/** Tira as comuns do começo e do fim, também a que foi escrita em partes, como "front-end". */
function semComuns(partes: string[]): string[] {
  const saoComuns = (quais: string[]) => feitoSoDe(quais.join(''), COMUNS);
  let inicio = 0;
  let fim = partes.length;
  for (let i = partes.length; i > 0 && inicio === 0; i--) if (saoComuns(partes.slice(0, i))) inicio = i;
  while (inicio > 0 && inicio < fim && LIGACOES.test(partes[inicio]!)) inicio++;
  for (let i = inicio; i < partes.length && fim === partes.length; i++) if (saoComuns(partes.slice(i))) fim = i;
  while (fim < partes.length && fim > inicio && LIGACOES.test(partes[fim - 1]!)) fim--;
  return partes.slice(inicio, fim);
}

/** Se o texto é uma emenda de palavras do conjunto, em tempo que não explode com as repetidas. */
function feitoSoDe(junto: string, palavras: Set<string>): boolean {
  const alcancaveis = new Set([0]); // cada posição a que uma emenda chega
  for (const inicio of alcancaveis) {
    for (const palavra of palavras) if (junto.startsWith(palavra, inicio)) alcancaveis.add(inicio + palavra.length);
  }
  return junto !== '' && alcancaveis.has(junto.length);
}

/** Os nomes de instância e de imagem, `dono/repositório` e os endereços do dono. */
function formasQueIdentificam(...partes: [id: string, dono: string, repo: string]): RegExp {
  const [id, dono, repo] = partes.map((parte) => escapar(normalizar(parte)));
  return new RegExp([
    `(?<![\\p{L}\\p{N}])(?:(?:api(?:-(?:base|nova|velha))?|sala|preparo|prova)-${id}|${dono}\\s*/\\s*${repo})(?![\\p{L}\\p{N}])`,
    `(?:github\\.com(?::\\d+)?[/:]+(?:(?:orgs|users|repos)/+)?|(?:ghcr\\.io|raw\\.githubusercontent\\.com)/+)${dono}(?![\\p{L}\\p{N}-])`,
    `(?<![\\p{L}\\p{N}-])${dono}\\.github\\.io`,
  ].join('|'), 'u');
}

/** Se partes seguidas, juntas, dão exatamente a procurada. */
function temInteiro(partes: string[], procurada: string): boolean {
  return partes.some((_, inicio) => {
    let junto = '';
    for (let i = inicio; i < partes.length && junto.length < procurada.length; i++) {
      junto += partes[i];
      if (!procurada.startsWith(junto)) return false;
    }
    return junto === procurada;
  });
}

const semAcentos = (texto: string) => texto.normalize('NFKD').replace(/\p{M}/gu, '');
const normalizar = (texto: string) => semAcentos(texto).toLowerCase().replace(/\p{M}/gu, '').replace(/\p{Pd}/gu, '-');
const escapar = (texto: string) => texto.replace(/[\\^$.*+?()[\]{}|]/g, '\\$&');

/** De endereços (`%2F`) e de textos de programa (`\n`). */
function tirarEscapes(texto: string): string {
  return texto.replace(/%([2-7][0-9a-f])/gi, (_, codigo: string) => String.fromCharCode(parseInt(codigo, 16))).replace(/\\[nrt]/g, ' ');
}

// Onde um identificador se divide. Depois de uma sigla, a última maiúscula fica sozinha: ela pode ser o fim da sigla ou o
// começo da palavra seguinte, e quem procura junta as partes.
const LIMITES = new RegExp([
  '(?<=[\\p{Ll}\\p{N}])(?=\\p{Lu})', '(?<=\\p{Lu})(?=\\p{Lu}\\p{Ll})', '(?<=\\p{Lu}\\p{Lu})(?=\\p{Ll})', '(?<=\\p{L})(?=\\p{N})',
].join('|'), 'u');

/** Cada palavra do texto, dividida nas partes dela. */
function palavrasDe(texto: string): string[][] {
  return (semAcentos(texto).match(/[\p{L}\p{N}]+/gu) ?? []).map((palavra) => palavra.split(LIMITES).map(normalizar));
}

/** Onde o texto muda de assunto: em outra linha, ou num sinal que não seja o de emendar palavras. */
function frasesDe(texto: string): string[] {
  return texto.split(/[^\p{L}\p{N}\p{M}\s_.\p{Pd}]|\n|[_.\p{Pd}]\s|\s[_.\p{Pd}]/u);
}
