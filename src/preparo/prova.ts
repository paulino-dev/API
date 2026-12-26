import { randomBytes } from 'node:crypto';
import { posix } from 'node:path';
import { setTimeout as esperar } from 'node:timers/promises';
import { protegidos } from '../../agente/src/segredos.ts';
import { senhasDaDemonstracao } from '../demonstracao.js';
import type { Projeto } from '../projetos/projetos.js';
import type { Receita } from '../receita.js';
import { montarAmbienteDoAgente } from '../salas/agente.js';
import type { CodigoObtido } from '../salas/codigo.js';
import { MARCA_DA_PROVA, nomeDaProva, resumirFalha } from '../salas/configuracao-da-sala.js';
import { GerenteIncus, type DependenciasDoGerente } from '../salas/gerente-incus.js';
import { CHAVE_DA_IMAGEM, construirImagemBase, nomeDaImagem, novaVersao } from '../salas/imagem-base.js';
import type { ClienteIncus } from '../salas/incus.js';
import { ocultarSegredos } from '../seguranca/ocultar.js';
import type { Pagina, ServicoDaProva } from './cliente-da-prova.js';
import { removerInsistindo } from './remocao.js';

/** Troca `de` por `para` em `arquivo`, do projeto, e o texto novo tem de aparecer em `pagina`, da aplicação. */
export interface MudancaDeTeste { arquivo: string; de: string; para: string; pagina: string }
export interface Entrega { receita: Receita; mudanca: MudancaDeTeste }
export type ResultadoDaProva =
  | { passou: true; versao: string; temposMs: Record<string, number> }
  | { passou: false; etapa: string; motivo: string };

export interface DependenciasDaProva {
  incus: ClienteIncus;
  obterCodigo: (projeto: Projeto) => Promise<CodigoObtido>;
  empacotarAgente: (destino: string) => Promise<void>;
  segredosDeTeste: (projetoId: string) => Promise<Record<string, string>>;
  verificarProntidao: DependenciasDoGerente['verificarProntidao'];
  servico: (host: string, token: string) => ServicoDaProva;
  conferirReceita?: (projetoId: string, receita: Receita) => Promise<void>; // lança pelo que impediria guardá-la
  aoAvancar?: (mensagem: string) => void;
  prazos?: { intervaloMs?: number; paginasMs?: number; textoMs?: number; remocaoMs?: number };
}

const INTERVALO_MS = 1000;
const MAIOR_INTERVALO_MS = 10_000;
// O servidor de desenvolvimento compila cada página no primeiro acesso, e o disco ocupado já atrasou uma gravação em 96 s.
const PRAZO_DAS_PAGINAS_MS = 5 * 60_000; // de cada página
const PRAZO_DO_TEXTO_MS = 3 * 60_000; // da mudança publicada até ela aparecer, ou sumir
const LEITURAS_INCOMPLETAS = 3; // depois, a página é das que nunca param de buscar
const GIB = 2 ** 30;
const ESPACO_DA_PROVA = 10 * GIB; // com folga: o disco da sala tem 20 GiB, e a maior parte fica vazia
const COPIAS_INTEIRAS = 3; // a candidata, o snapshot dela e a VM de prova. No ZFS, só a primeira ocupa de verdade
const LIMITE_DO_TEXTO = 500;
const LIMITE_DO_ARQUIVO = 500;
const LIMITE_DA_PAGINA = 2000;
const INTERROMPIDA = 'A prova foi interrompida.';

/**
 * Constrói a imagem candidata e prova a receita numa VM que parte dela, montada como uma sala: a aplicação abre, os usuários
 * de demonstração entram, e uma mudança publicada aparece e pode ser desfeita. Nunca lança. A VM de prova é sempre apagada; a
 * candidata só fica se a prova passar, para `trocar`. Chamada dentro de `Trocas.naVez`.
 */
export async function provar(
  d: DependenciasDaProva, projeto: Projeto, { receita, mudanca }: Omit<Entrega, 'mudanca'> & Partial<Entrega>, desistir: AbortSignal,
): Promise<ResultadoDaProva> {
  const { aoAvancar = () => {}, prazos = {} } = d;
  const id = randomBytes(4).toString('hex');
  const versao = novaVersao();
  const temposMs: Record<string, number> = {};
  let etapa = 'receita';
  let senhas: string[] = [];
  let segredos: Record<string, string> = {};
  let criou = false;
  let gerente: GerenteIncus | undefined;

  async function medir<T>(nome: string, fazer: () => Promise<T>): Promise<T> {
    desistir.throwIfAborted();
    etapa = nome;
    const inicio = performance.now();
    const feito = await fazer();
    temposMs[nome] = Math.round(performance.now() - inicio);
    return feito;
  }

  const apagar = (nome: string, marca: string, valor?: string) =>
    removerInsistindo(d.incus, nome, marca, { valor, prazoMs: prazos.remocaoMs, intervaloMs: prazos.intervaloMs }).catch((erro: unknown) => {
      console.error('A VM %s não pôde ser apagada, e sai no próximo preparo ou na próxima subida: %s', nome, resumirFalha(erro));
    });

  try {
    desistir.throwIfAborted();
    if (mudanca) conferirMudanca(mudanca);
    senhas = senhasDaDemonstracao(projeto.demonstracao, receita.demonstracao);
    segredos = await d.segredosDeTeste(projeto.id);
    await d.conferirReceita?.(projeto.id, receita);

    await medir('imagem', async () => {
      await conferirEspaco(d.incus);
      criou = true;
      return construirImagemBase(d.incus, projeto.id, receita, () => d.obterCodigo(projeto), d.empacotarAgente, aoAvancar, segredos, senhas, desistir, versao);
    });

    const token = randomBytes(32).toString('hex');
    const servicoEm = (host: string) => d.servico(host, token).comDesistencia(desistir);
    const daProva = gerente = criarGerente(d, receita, token, servicoEm);
    aoAvancar('abrindo a VM de prova');
    const host = await medir('sala', () => montar(daProva, projeto, id, prazos.intervaloMs ?? INTERVALO_MS, desistir));
    await conferirAplicacao(servicoEm(host), senhas.length, mudanca, { medir, aoAvancar, prazos, desistir });
    aoAvancar('a prova passou');
    return { passou: true, versao, temposMs };
  } catch (erro) {
    await removerProva();
    // Só a desta prova: se a reserva do projeto se perdeu, a que está lá pode ser de outra preparação.
    if (criou) await apagar(nomeDaImagem('nova', projeto.id), CHAVE_DA_IMAGEM, versao);
    if (desistir.aborted) return { passou: false, etapa, motivo: INTERROMPIDA };
    const mensagem = erro instanceof Error ? erro.message : String(erro);
    return { passou: false, etapa, motivo: resumirFalha(ocultarSegredos(mensagem, protegidos(segredos), senhas)) };
  } finally {
    await removerProva();
  }

  async function removerProva(): Promise<void> {
    if (!gerente) return;
    const daProva = gerente;
    gerente = undefined;
    aoAvancar('apagando a VM de prova');
    // Primeiro por quem a monta, que para de montar e espera a cópia em andamento.
    await daProva.destruir(id, prazos.remocaoMs).catch(() => {});
    await apagar(nomeDaProva(projeto.id, id), MARCA_DA_PROVA[0]);
  }
}

async function conferirEspaco(incus: ClienteIncus): Promise<void> {
  const avisar = (motivo: string) => console.warn('Aviso: não foi possível conferir o espaço em disco das salas. %s', motivo);
  let espaco: Awaited<ReturnType<ClienteIncus['espaco']>>;
  try {
    espaco = await incus.espaco();
  } catch (erro) {
    return avisar(resumirFalha(erro));
  }
  if (!espaco) return avisar('O Incus não disse qual é o armazenamento, ou o tamanho dele.');
  const preciso = ESPACO_DA_PROVA * (espaco.copiaInteira ? COPIAS_INTEIRAS : 1);
  if (espaco.livreEmBytes >= preciso) return;
  throw new Error(
    `Falta espaço em disco para preparar o projeto: são precisos ${preciso / GIB} GiB livres no armazenamento das salas, ` +
      `e há ${Math.floor(espaco.livreEmBytes / GIB)} GiB. Libere espaço e tente de novo.`,
  );
}

/** Sem chaves da plataforma, conhecimento nem conversa: só o projeto, os dados inventados e os segredos de teste, como numa sala. */
function criarGerente(d: DependenciasDaProva, receita: Receita, token: string, servicoEm: (host: string) => ServicoDaProva): GerenteIncus {
  return new GerenteIncus({
    prova: true,
    incus: d.incus,
    lerReceita: () => receita,
    obterCodigo: d.obterCodigo,
    segredosDeTeste: d.segredosDeTeste,
    verificarProntidao: d.verificarProntidao,
    aoConhecerEndereco: () => {},
    agente: {
      empacotar: d.empacotarAgente,
      montarAmbiente: async (_id, projeto, daReceita, segredos) => montarAmbienteDoAgente({ token, projeto, receita: daReceita, segredos, modo: 'prova' }),
      responde: (host) => servicoEm(host).responde(),
    },
  });
}

/** Devolve o endereço da VM, quando a aplicação e o serviço respondem. */
async function montar(gerente: GerenteIncus, projeto: Projeto, id: string, intervaloMs: number, desistir: AbortSignal): Promise<string> {
  await gerente.criar(projeto, id);
  for (;;) {
    desistir.throwIfAborted();
    const sala = await gerente.obter(id);
    if (sala?.estado === 'falhou') throw new Error(sala.motivoDaFalha ?? 'A VM de prova não pôde ser montada.');
    const endereco = sala?.estado === 'pronta' ? await gerente.endereco(id) : undefined;
    if (endereco) return endereco.host;
    if (sala?.estado !== 'criando' && sala?.estado !== 'pronta') throw new Error('A VM de prova parou enquanto era montada.');
    await esperar(intervaloMs, undefined, { signal: desistir });
  }
}

interface Andamento {
  medir: <T>(etapa: string, fazer: () => Promise<T>) => Promise<T>;
  aoAvancar: (mensagem: string) => void;
  prazos: NonNullable<DependenciasDaProva['prazos']>;
  desistir: AbortSignal;
}

async function conferirAplicacao(
  servico: ServicoDaProva, usuarios: number, mudanca: MudancaDeTeste | undefined, { medir, aoAvancar, prazos, desistir }: Andamento,
): Promise<void> {
  /** Repete até dar certo, cada vez com mais intervalo. No prazo, lança o último problema visto. */
  async function insistir<T>(prazoMs: number, tentar: () => Promise<T>): Promise<T> {
    const prazo = performance.now() + prazoMs;
    for (let intervaloMs = prazos.intervaloMs ?? INTERVALO_MS; ; intervaloMs = Math.min(intervaloMs * 2, MAIOR_INTERVALO_MS)) {
      try {
        return await tentar();
      } catch (erro) {
        desistir.throwIfAborted();
        if (performance.now() >= prazo) throw erro;
      }
      await esperar(intervaloMs, undefined, { signal: desistir });
    }
  }
  const { paginasMs = PRAZO_DAS_PAGINAS_MS, textoMs = PRAZO_DO_TEXTO_MS } = prazos;

  await medir('paginas', async () => {
    aoAvancar('conferindo a página inicial');
    await insistir(paginasMs, async () => exigirSaudavel(await servico.ler('/', true), 'A página inicial'));
    for (let usuario = 0; usuario < usuarios; usuario++) {
      aoAvancar(`entrando com o usuário de demonstração ${usuario + 1} de ${usuarios}`);
      const quem = `Com o usuário de demonstração ${usuario + 1}`;
      await insistir(paginasMs, async () => {
        const pagina = await servico.entrar(usuario).catch((erro: unknown) => { throw new Error(`${quem}: ${(erro as Error).message}`); });
        exigirSaudavel(pagina, `${quem}, a página inicial`);
      });
    }
  });
  if (!mudanca) return;
  const { pagina, para, ...troca } = mudanca;

  const ler = async () => {
    const lida = await servico.ler(pagina);
    exigirSaudavel(lida, `A página ${pagina}`);
    return lida;
  };

  const { antes, publicada } = await medir('publicar', async () => {
    aoAvancar('publicando a mudança de teste');
    let incompletas = 0;
    const antes = await insistir(paginasMs, async () => {
      const { texto, carregando } = await ler();
      // Pela metade, ela não diria se o texto novo já estava lá, nem o que precisa voltar no fim.
      const basta = !carregando || contem(texto, troca.de) || contem(texto, para) || incompletas++ >= LEITURAS_INCOMPLETAS;
      if (!basta) throw new Error(`A página ${pagina} não terminou de carregar.`);
      return texto;
    });
    if (contem(antes, para)) throw new Error(`O texto novo da mudança de teste, "${para}", já aparecia em ${pagina}. Escolha outro.`);
    const { situacao, detalhe } = await servico.publicar({ ...troca, para });
    if (situacao !== 'publicada') throw new Error([PORQUE_NAO_PUBLICOU[situacao] ?? `A publicação terminou como "${situacao}".`, detalhe].filter(Boolean).join('\n'));
    const publicada = await insistir(textoMs, async () => {
      const { texto } = await ler();
      if (!contem(texto, para)) throw new Error(`O texto novo "${para}" não apareceu em ${pagina} depois de publicado.`);
      return texto;
    });
    return { antes, publicada };
  });
  await medir('desfazer', async () => {
    aoAvancar('desfazendo a mudança de teste');
    const { situacao } = await servico.desfazer();
    if (situacao !== 'desfeita') throw new Error(`A mudança de teste não pôde ser desfeita (${situacao}).`);
    const voltou = reconhecerAnterior(antes, publicada, mudanca);
    await insistir(textoMs, async () => {
      const { texto } = await ler();
      if (contem(texto, para)) throw new Error(`O texto novo "${para}" continua em ${pagina} depois de desfeito.`);
      if (!voltou(texto)) {
        throw new Error(`Depois de desfeita a mudança, ${pagina} não voltou a mostrar o que mostrava antes. ` +
          'Se a página muda sozinha, escolha em "de" um texto que apareça nela.');
      }
    });
  });
}

/**
 * Sem o texto novo, a página pode ser só "Carregando…" ou a tela de login. Vale como a de antes a que mostra de novo `de` ou,
 * se ele não é visível, alguma linha que a publicação tirou. Se ela só acrescentou, todas as de antes.
 */
function reconhecerAnterior(antes: string, publicada: string, { de, para }: MudancaDeTeste): (texto: string) => boolean {
  // Se `para` contém `de`, ele continua à vista na publicada; quem chama já conferiu que `para` sumiu.
  if (contem(antes, de) && (!contem(publicada, de) || contem(para, de))) return (texto) => contem(texto, de);
  const linhasDe = (texto: string) => new Set(texto.split('\n').map(comparavel).filter(Boolean));
  const ficaram = linhasDe(publicada);
  const tiradas = [...linhasDe(antes)].filter((linha) => !ficaram.has(linha));
  return (texto) => {
    const linhas = linhasDe(texto);
    return tiradas.length > 0 ? tiradas.some((linha) => linhas.has(linha)) : [...linhasDe(antes)].every((linha) => linhas.has(linha));
  };
}

const PORQUE_NAO_PUBLICOU: Record<string, string> = {
  'sem-mudanca': 'A mudança de teste não mudou nada que o git acompanhe.',
  'nao-compila': 'A mudança de teste não compila:',
  'nao-subiu': 'A mudança de teste foi publicada, mas a aplicação não subiu com ela. Fim do registro:',
};

function exigirSaudavel({ status, vazia, telaDeErro }: Pagina, qual: string): void {
  if (status !== undefined && status >= 400) throw new Error(`${qual} respondeu ${status}.`);
  if (telaDeErro) throw new Error(`${qual} mostra uma tela de erro: ${telaDeErro}`);
  if (vazia) throw new Error(`${qual} está vazia.`);
}

// A página pode mostrar o texto com outros espaços, ou em maiúsculas pelo estilo dela.
const comparavel = (texto: string) => texto.normalize('NFC').replace(/\s+/g, ' ').trim().toLowerCase();
const contem = (texto: string, parte: string) => comparavel(texto).includes(comparavel(parte));

/** Lança se `mudanca`, que vem de um agente ou de um arquivo, não servir ou apontar para fora do projeto ou da aplicação. */
export function conferirMudanca({ arquivo, de, para, pagina }: MudancaDeTeste): void {
  const recusar = (motivo: string): never => { throw new Error(`Na mudança de teste, ${motivo}`); };
  const eTexto = (valor: unknown, limite: number) => typeof valor === 'string' && valor.trim() !== '' && valor.length <= limite;
  const partes = eTexto(arquivo, LIMITE_DO_ARQUIVO) && !/[\\\x00-\x1f\x7f]/.test(arquivo) ? arquivo.split('/') : [];
  if (partes.length === 0 || partes.some((parte) => ['', '.', '..', '.git'].includes(parte.toLowerCase()))) {
    recusar('"arquivo" precisa ser o caminho de um arquivo do projeto, a partir da raiz dele.');
  }
  if (!eTexto(de, LIMITE_DO_TEXTO) || !eTexto(para, LIMITE_DO_TEXTO)) recusar(`"de" e "para" precisam ser textos de 1 a ${LIMITE_DO_TEXTO} caracteres.`);
  if (comparavel(de) === comparavel(para)) recusar('"de" e "para" precisam ser diferentes.');
  if (!eTexto(pagina, LIMITE_DA_PAGINA) || !/^\/(?![/\\])[^\\\x00-\x20\x7f]*$/.test(pagina) || /^\/_plataforma(\/|$)/.test(posix.normalize(pagina.replace(/[?#].*$/s, '')))) {
    recusar('"pagina" precisa ser um caminho da aplicação, como "/inicio".');
  }
}
