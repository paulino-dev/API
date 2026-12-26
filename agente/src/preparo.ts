import { execFile } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { createSdkMcpServer, tool, type McpSdkServerConfigWithInstance } from '@anthropic-ai/claude-agent-sdk';
import { z } from 'zod';
import type { Anotacoes } from './anotacoes.ts';
import { CapturaDoNavegador, type OpcoesDaCaptura } from './captura.ts';
import type { DadosDoPreparo } from './configuracao.ts';
import { conferirDesfecho, contem, LIMITES_DO_DESFECHO, type DesfechoDoPreparo, type MudancaDeTeste } from './entrega.ts';
import type { Aviso, definirFerramentasDeConhecimento } from './ferramentas.ts';
import { senhaRepetida, type Receita } from './receita.ts';
import { criarFiltro, formasDe, procurarSenha, senhasProcuradas } from './segredos.ts';

// O modo de preparo: o agente descobre como rodar o projeto e entrega uma receita. Só existe na VM do preparo.

export interface OpcoesDoPreparo {
  pastaDeDados: string;
  projeto: string; // /srv/projeto
  tem: DadosDoPreparo;
  segredos: string[]; // os valores que não podem sair daqui
  anotacoes: Pick<Anotacoes, 'todas'>;
}

const ORIGEM = 'refs/sala/origem'; // o commit do repositório
const LIMITE_DO_GIT_MS = 60_000;
const LIMITE_DO_ARQUIVO = 2_000_000; // o da prova
const RECUSAS_SEM_COMO_RODAR = 3; // quem não consegue anotar não pode ficar preso nisso
const PRAZO_DA_CAPTURA_MS = 60_000; // o servidor de desenvolvimento compila cada página no primeiro acesso

/** Como terminou o pedido, em desfecho.json: a plataforma o busca depois, mesmo que o serviço reinicie. */
export class Preparo {
  private readonly opcoes: OpcoesDoPreparo;
  private readonly caminho: string;
  private readonly limpar: (texto: string) => string;
  private guardado: DesfechoDoPreparo | null;
  private pedido = 0;
  private recusasSemComoRodar = 0;

  constructor(opcoes: OpcoesDoPreparo) {
    this.opcoes = opcoes;
    this.caminho = join(opcoes.pastaDeDados, 'desfecho.json');
    this.limpar = criarFiltro(opcoes.segredos);
    this.guardado = this.ler();
  }

  get desfecho(): DesfechoDoPreparo | null {
    return this.guardado;
  }

  /** Um pedido começou. Se lançar, ele não pode seguir: numa queda, o desfecho anterior voltaria do disco como se fosse o dele. */
  esquecer(): void {
    this.guardado = null;
    this.pedido++;
    rmSync(this.caminho, { force: true });
  }

  /** Lança, com o que corrigir, se a entrega não servir. */
  async entregar(entrega: { receita: unknown; mudanca: unknown; simulado?: unknown }): Promise<void> {
    const { pedido } = this;
    const desfecho = conferirDesfecho({ tipo: 'receita', ...entrega });
    if (desfecho.tipo !== 'receita') return;
    this.conferirReceita(desfecho.receita);
    this.conferirSimulado(desfecho.simulado, desfecho.receita);
    await this.conferirArquivo(desfecho.mudanca, desfecho.receita.ajuste);
    if (this.pedido !== pedido) throw new Error('Este pedido já terminou.');
    this.exigirComoRodar();
    this.guardar(desfecho);
  }

  perguntar(pergunta: string): void {
    this.guardar(conferirDesfecho({ tipo: 'pergunta', pergunta: this.limpar(pergunta) }));
  }

  desistir(motivo: string, tentativas: string[]): void {
    this.guardar(conferirDesfecho({ tipo: 'desistencia', motivo: this.limpar(motivo), tentativas: tentativas.map(this.limpar) }));
  }

  /** O que a plataforma recusaria por conhecer o projeto, e o que faria a prova falhar. */
  private conferirReceita(receita: Receita): void {
    const { tem, segredos } = this.opcoes;
    const textos = JSON.stringify(receita);
    if (segredos.some((segredo) => formasDe(segredo).some((forma) => textos.includes(forma)))) {
      throw new Error('A receita tem o valor de um segredo de teste. Use a variável de ambiente com o nome dele.');
    }
    if (!receita.tecnologias?.length) throw new Error('Informe em "tecnologias" as do projeto, com as versões.');
    if (tem.dadosFicticios && !receita.aplicarDados) {
      throw new Error('O projeto tem dados fictícios: informe em "aplicarDados" o comando que aplica o /srv/dados-ficticios.sql.');
    }
    if (tem.demonstracao && receita.demonstracao) {
      throw new Error('O projeto já tem usuários de demonstração, e são eles que valem: tire "demonstracao" da receita.');
    }
    for (const [i, { usuario, senha }] of (receita.demonstracao?.usuarios ?? []).entries()) {
      if (senha.trim().toLowerCase() !== usuario.trim().toLowerCase() && !/^\d+$/.test(senha.trim())) continue;
      throw new Error(`A senha do usuário de demonstração ${i + 1} precisa ser diferente do nome dele e não pode ter só números.`);
    }
    const repetida = senhaRepetida(receita);
    if (repetida) throw new Error(repetida);
  }

  private conferirSimulado(simulado: string | undefined, { demonstracao }: Receita): void {
    if (simulado === undefined) return;
    const senhas = senhasProcuradas(demonstracao?.usuarios.map(({ senha }) => senha) ?? []);
    if (this.limpar(simulado) === simulado && !senhas.some((senha) => procurarSenha(senha).test(simulado))) return;
    throw new Error('"simulado" tem um segredo de teste ou uma senha. Diga o que foi trocado sem citar o valor.');
  }

  /** Como uma sala terá o arquivo: o do repositório, com o ajuste. O que só existe nesta VM não conta. */
  private async conferirArquivo({ arquivo, de, para }: MudancaDeTeste, ajuste?: string): Promise<void> {
    if (contem(para, de)) throw new Error('Na mudança de teste, "para" não pode conter "de": escolha um texto novo diferente.');
    const pasta = mkdtempSync(join(tmpdir(), 'preparo-'));
    const git = (...argumentos: string[]) => promisify(execFile)('git', argumentos, {
      cwd: this.opcoes.projeto, env: { ...process.env, GIT_INDEX_FILE: join(pasta, 'indice') }, timeout: LIMITE_DO_GIT_MS, maxBuffer: LIMITE_DO_ARQUIVO,
    }).then(({ stdout }) => stdout);
    try {
      await git('read-tree', ORIGEM);
      if (ajuste) {
        const patch = join(pasta, 'ajuste.patch');
        writeFileSync(patch, ajuste);
        await git('apply', '--cached', '--whitespace=nowarn', patch).catch((erro: { stderr?: string }) => {
          throw new Error(`O "ajuste" não se aplica ao código do repositório. Use a saída inteira do "git diff", sem mudar nada.\n${(erro.stderr ?? '').slice(0, 1000)}`);
        });
      }
      const modo = (await git('--literal-pathspecs', 'ls-files', '-s', '-z', '--', arquivo)).split('\0').find((linha) => linha.endsWith(`\t${arquivo}`));
      if (!modo?.startsWith('100')) throw new Error(`Na mudança de teste, ${arquivo} não é um arquivo versionado do projeto.`);
      const conteudo = await git('cat-file', 'blob', `:${arquivo}`).catch(() => {
        throw new Error(`Na mudança de teste, ${arquivo} não pôde ser lido: ele pode ser grande demais. Escolha outro.`);
      });
      const vezes = conteudo.split(de).length - 1;
      if (vezes === 0) throw new Error(`Na mudança de teste, ${arquivo} não tem o texto de "de", exatamente como foi escrito.`);
      if (vezes > 1) throw new Error(`Na mudança de teste, o texto de "de" aparece ${vezes} vezes em ${arquivo}. Escolha um que apareça uma vez só.`);
    } finally {
      rmSync(pasta, { recursive: true, force: true });
    }
  }

  private exigirComoRodar(): void {
    if (this.opcoes.anotacoes.todas.some((anotacao) => anotacao.sobre === 'tecnico' && anotacao.tipo === 'como-rodar')) return;
    if (this.recusasSemComoRodar++ >= RECUSAS_SEM_COMO_RODAR) return console.error('A receita foi entregue sem a anotação como-rodar.');
    throw new Error(
      'Ela está certa, mas falta uma anotação. Use `anotar_tecnico` com o tipo `como-rodar`: em passos, como rodar um projeto com estas ' +
        'tecnologias, e o que não funcionou, sem nomes, regras nem código deste projeto. Depois, entregue a mesma receita de novo.',
    );
  }

  private guardar(desfecho: DesfechoDoPreparo): void {
    if (this.guardado) throw new Error('Este pedido já terminou.');
    const temporario = `${this.caminho}.tmp`;
    writeFileSync(temporario, JSON.stringify(desfecho));
    renameSync(temporario, this.caminho);
    this.guardado = desfecho;
  }

  /** O arquivo é do mesmo usuário que o agente: pode ter sido mexido. */
  private ler(): DesfechoDoPreparo | null {
    if (!existsSync(this.caminho)) return null;
    try {
      return conferirDesfecho(JSON.parse(readFileSync(this.caminho, 'utf8')));
    } catch {
      console.error('O desfecho.json não pôde ser lido, e foi ignorado.');
      return null;
    }
  }
}

interface Alvo { porta: number; apoio?: { porta: number; caminhos?: string[] }[] }
export interface CapturaDeUmaPorta { tela(alvo: Alvo, caminho: string, largura: 'computador' | 'celular'): Promise<Buffer> }

/** Aqui não se sabe de antemão onde a aplicação responde: quem diz é o agente, a cada vez. */
export class CapturaDoPreparo implements CapturaDeUmaPorta {
  private readonly demonstracao: string;
  private readonly abrir: (opcoes: OpcoesDaCaptura) => Pick<CapturaDoNavegador, 'tela' | 'fechar'>;
  private atual: { alvo: string; captura: Pick<CapturaDoNavegador, 'tela' | 'fechar'> } | undefined;

  constructor(demonstracao: string, abrir: CapturaDoPreparo['abrir'] = (opcoes) => new CapturaDoNavegador(opcoes)) {
    this.demonstracao = demonstracao;
    this.abrir = abrir;
  }

  async tela({ porta, apoio }: Alvo, caminho: string, largura: 'computador' | 'celular'): Promise<Buffer> {
    const alvo = JSON.stringify([porta, apoio]);
    if (this.atual?.alvo !== alvo) {
      await this.fechar();
      const captura = this.abrir({ porta, ...(apoio && { apoio }), demonstracao: this.demonstracao, prazoMs: PRAZO_DA_CAPTURA_MS });
      this.atual = { alvo, captura };
    }
    return this.atual!.captura.tela(caminho, largura);
  }

  async fechar(): Promise<void> {
    const anterior = this.atual;
    this.atual = undefined;
    await anterior?.captura.fechar();
  }
}

const texto = (text: string, isError = false) => ({ content: [{ type: 'text' as const, text }], isError });
/** Com a marca, o SDK não chama mais o modelo neste pedido. Num resultado de erro, ele a ignora. */
const encerrar = (text: string) => ({ ...texto(text), _meta: { 'claude/endTurn': true } });
const mensagemDe = (erro: unknown) => (erro instanceof Error ? erro.message : String(erro));

export function criarFerramentasDoPreparo(
  preparo: Preparo, captura: CapturaDeUmaPorta, avisar: (aviso: Aviso) => void, doConhecimento: ReturnType<typeof definirFerramentasDeConhecimento>,
): McpSdkServerConfigWithInstance {
  return createSdkMcpServer({ name: 'preparo', alwaysLoad: true, tools: [...definirFerramentasDoPreparo(preparo, captura, avisar), ...doConhecimento] });
}

// Só a forma, para o agente saber o que escrever. Quem confere é `conferirDesfecho`, igual na plataforma.
const comandos = (descricao: string) => z.array(z.string()).describe(descricao);
const RECEITA = z.strictObject({
  tecnologias: z.array(z.strictObject({ nome: z.string(), versao: z.string().optional() })).describe('As principais do projeto, como PostgreSQL e 17'),
  imagemBase: z.string().describe('Use images:ubuntu/24.04'),
  preparo: comandos('Como root, na construção da imagem, antes de o código chegar'),
  variaveis: z.record(z.string(), z.string()).describe('Ambiente da aplicação, e também de aquecimento, servicos e aplicarDados. Sem senhas'),
  aquecimento: comandos('Do usuário sala, em /srv/projeto, na construção da imagem'),
  servicos: comandos('Do usuário sala, em /srv/projeto, em cada sala, antes da aplicação; cada um precisa terminar'),
  comando: z.string().describe('Sobe a aplicação em modo de desenvolvimento, em primeiro plano, ouvindo em 0.0.0.0'),
  porta: z.number().describe('A que o cliente abre, de 1024 em diante'),
  prontidao: z.strictObject({ caminho: z.string(), status: z.number(), limiteSegundos: z.number().describe('Até 900') }),
  apoio: z.array(z.strictObject({
    nome: z.string().describe('Letras minúsculas, números e hífen'), comando: z.string(), porta: z.number(),
    caminhos: z.array(z.string()).optional().describe('Os endereços da aplicação que este processo atende, como /api'),
  })).optional().describe('Os outros processos da aplicação, se houver'),
  aplicarDados: z.string().optional().describe('Aplica o /srv/dados-ficticios.sql; só se o projeto tiver esse arquivo'),
  ajuste: z.string().optional().describe('A saída do git diff, só se foi preciso mudar arquivo versionado'),
  demonstracao: z.strictObject({
    entrar: z.strictObject({
      caminho: z.string(), campoUsuario: z.string().describe('Seletor CSS'), campoSenha: z.string().describe('Seletor CSS'), botao: z.string().describe('Seletor CSS'),
    }),
    usuarios: z.array(z.strictObject({ perfil: z.string(), usuario: z.string(), senha: z.string() })),
  }).optional().describe('Se há login: como entrar, e um usuário por perfil'),
  agente: z.strictObject({
    compilar: z.string().optional().describe('Em /srv/rascunho; termina com erro se o código não compila'),
    desfazerBanco: z.string().optional().describe('Em /srv/rascunho; volta o banco ao que era em $COMMIT_ANTERIOR'),
    instrucoes: z.string().describe('O que o agente da sala precisa saber para mudar este projeto'),
    reiniciarQuando: z.string().optional().describe('Expressão regular sobre os caminhos alterados; só com sinais'),
    sinais: z.strictObject({ percebida: z.string(), aplicada: z.string(), caiu: z.string() }).optional()
      .describe('Expressões regulares sobre as linhas do registro, se a recarga automática for confiável'),
  }),
});
const MUDANCA = z.strictObject({
  arquivo: z.string().describe('Versionado, a partir da raiz do projeto'),
  de: z.string().describe('Texto visível na página, que aparece uma vez só no arquivo'),
  para: z.string().describe('O texto novo, que não contém o de antes'),
  pagina: z.string().describe('O caminho em que ele aparece, como /inicio'),
});

export function definirFerramentasDoPreparo(preparo: Preparo, captura: CapturaDeUmaPorta, avisar: (aviso: Aviso) => void) {
  async function terminar(fazer: () => void | Promise<void>, feito: string, recusa: string) {
    if (preparo.desfecho) return encerrar('Este pedido já terminou, e vale o primeiro desfecho. Nada mais foi registrado.');
    try {
      await fazer();
      return encerrar(feito);
    } catch (erro) {
      return texto(`${recusa} ${mensagemDe(erro)}`, true);
    }
  }
  return [
    tool(
      'entregar_receita',
      'Entrega a receita com que a plataforma vai rodar o projeto, e a mudança de teste com que ela vai prová-la. Termina o pedido.',
      {
        receita: RECEITA, mudanca: MUDANCA,
        simulado: z.string().optional()
          .describe(`Só se algo que a aplicação deveria ter foi trocado por dado inventado ou simulação: o quê e por quê, em português simples, até ${LIMITES_DO_DESFECHO.simulado} caracteres`),
      },
      async (entrega) => terminar(() => preparo.entregar(entrega), 'Receita entregue. A plataforma vai prová-la.', 'A receita não foi aceita.'),
    ),
    tool(
      'perguntar',
      'Pergunta ao administrador o que só ele sabe. Termina o pedido; a resposta vem no seguinte.',
      { pergunta: z.string().describe(`Uma só, em português simples, com as opções; até ${LIMITES_DO_DESFECHO.pergunta} caracteres`) },
      async ({ pergunta }) => terminar(() => preparo.perguntar(pergunta), 'Pergunta enviada.', 'A pergunta não foi enviada.'),
    ),
    tool(
      'desistir',
      'Diz que o projeto não pode ser preparado. Termina o pedido.',
      {
        motivo: z.string().describe(`Em português simples, para quem não programa; até ${LIMITES_DO_DESFECHO.motivo} caracteres`),
        tentativas: z.array(z.string()).describe(`O que foi tentado e o que aconteceu, até ${LIMITES_DO_DESFECHO.tentativas} itens de até ${LIMITES_DO_DESFECHO.tentativa} caracteres`),
      },
      async ({ motivo, tentativas }) => terminar(() => preparo.desistir(motivo, tentativas), 'Registrado.', 'Nada foi registrado.'),
    ),
    tool(
      'capturar_tela',
      'Mostra uma tela da aplicação que está rodando nesta VM, já com o primeiro usuário de demonstração quando houver.',
      {
        porta: z.number().int().min(1).max(65535).describe('A da aplicação'),
        apoio: z.array(z.strictObject({ porta: z.number().int().min(1).max(65535), caminhos: z.array(z.string()) })).optional()
          .describe('Os processos que atendem parte dos caminhos, como na receita'),
        caminho: z.string().describe('Caminho na aplicação, começando com /'),
        largura: z.enum(['computador', 'celular']),
      },
      async ({ porta, apoio, caminho, largura }) => {
        avisar('conferindo');
        try {
          const imagem = await captura.tela({ porta, ...(apoio && { apoio }) }, caminho, largura);
          return { content: [{ type: 'image' as const, data: imagem.toString('base64'), mimeType: 'image/png' }] };
        } catch (erro) {
          return texto(`Não foi possível capturar a tela: ${mensagemDe(erro)}`, true);
        }
      },
    ),
  ];
}
