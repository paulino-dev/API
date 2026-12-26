import { LIMITES } from '../agente/src/anotacoes.ts';
import type { Tecnologia } from '../agente/src/protocolo.ts';
import { PORTA_DO_AGENTE } from '../agente/src/servidor.ts';
import { conferirDemonstracao, type Demonstracao } from './demonstracao.js';
import { eObjeto, lerObjetoJson } from './json.js';
import { CARACTERE_INVALIDO, NOME_RESERVADO } from './projetos/segredos-de-teste.js';

export interface ApoioDaReceita {
  nome: string;                       // entra no nome da unidade: api-app-<nome>
  comando: string;                    // como o `comando` da receita
  porta: number;
  caminhos?: string[];                // como "/api": o proxy leva a esta porta o que está neles, sem mudar o endereço
}

export interface Receita {
  tecnologias?: Tecnologia[];         // as do projeto: dizem que conhecimento de outros projetos serve a ele
  imagemBase: string;                 // imagem Incus de partida, do repositório público `images:`
  preparo: string[];                  // comandos como root, na construção da imagem base, depois do que é comum a toda VM
  variaveis: Record<string, string>;  // ambiente da aplicação, e também de `servicos`, `aplicarDados` e `aquecimento`
  servicos: string[];                 // comandos do usuário sala, na pasta do projeto, antes da aplicação
  comando: string;                    // sobe a aplicação em modo desenvolvimento; é o processo que o cliente abre
  porta: number;
  prontidao: { caminho: string; status: number; limiteSegundos: number };
  apoio?: ApoioDaReceita[];           // os outros processos: sobem antes de `comando` e reiniciam junto com ele
  aquecimento: string[];              // comandos do usuário sala, em /srv/projeto, na imagem base, depois do código
  aplicarDados?: string;              // do usuário sala, em /srv/projeto, com o script em /srv/dados-ficticios.sql
  ajuste?: string;                    // patch do git, que vira um commit em toda sala, antes das mudanças do cliente
  demonstracao?: Demonstracao;        // no banco, fica à parte e cifrada: tem senhas
  agente: {
    compilar?: string;                // roda em /srv/rascunho; código diferente de 0 = não compila
    desfazerBanco?: string;           // roda em /srv/rascunho antes de desfazer; recebe COMMIT_ANTERIOR no ambiente
    instrucoes: string;               // o que só vale para este projeto
    // Os dois vêm juntos. Sem eles, a aplicação não se atualiza sozinha, e toda publicação a reinicia. São expressões
    // regulares, que só o agente usa, dentro da VM: aqui, só se confere se são válidas.
    reiniciarQuando?: string;         // sobre os caminhos alterados
    sinais?: {                        // sobre as linhas do registro da aplicação, depois de uma mudança no código
      percebida: string;              // o observador de arquivos notou a mudança
      aplicada: string;               // ela chegou à aplicação, com ou sem reinício
      caiu: string;                   // a aplicação não vai subir sozinha
    };
  };
}

const MAXIMO_DE_TECNOLOGIAS = 20;
const MAXIMO_DE_APOIOS = 5;
const MAXIMO_DE_CAMINHOS = 20;
const LIMITE_DO_TEXTO = 10_000;       // os comandos viram argumentos de processo, que têm limite de tamanho
const LIMITE_DA_EXPRESSAO = 500;
const LIMITE_DO_CAMINHO = 100;
const LIMITE_DO_CAMINHO_DA_PRONTIDAO = 500;
const LIMITE_DO_AJUSTE_EM_KB = 200;
// Uma publicação que falha espera a aplicação subir duas vezes, e o total precisa caber no limite da ferramenta do agente
// (LIMITE_DA_FERRAMENTA_MS, em agente/src/ferramentas.ts).
const LIMITE_DA_ESPERA_S = 900;
const MAXIMO_DE_COMANDOS = 50;        // em cada lista
const MAXIMO_DE_VARIAVEIS = 100;
const LIMITE_DA_RECEITA_EM_KB = 500;
const PRIMEIRA_PORTA = 1024;          // abaixo dela, só o root

const FORMATO_DA_VARIAVEL = /^[A-Za-z_][A-Za-z0-9_]*$/;
const FORMATO_DO_APOIO = /^[a-z0-9-]{1,20}$/;
const FORMATO_DO_CAMINHO = /^(?:\/(?!\.{1,2}(?:\/|$))[\w.~-]+)+$/;
// É um argumento do `incus launch`, que roda na workstation: não pode virar opção, nem partir do que é de outro projeto.
const FORMATO_DA_IMAGEM = /^images:[a-z0-9][\w./-]*$/i;
const SO_ALTERACOES = /^(?:@@ -|GIT binary patch$|rename to |new file mode |deleted file mode |new mode )/m;
// Só arquivos comuns: um atalho ou um submódulo levaria para fora do projeto o que é gravado depois.
const OUTRO_MODO = /^(?:(?:new file|deleted file|new|old) mode |index \S+ )(?!100(?:644|755)$)./m;

/**
 * Confere o formato e devolve só os campos conhecidos. A receita pode ter vindo de um agente que leu um repositório qualquer:
 * os comandos dela só rodam dentro da VM, e o que chega à workstation, ou a um arquivo de sistema da VM, é limitado aqui.
 */
export function lerReceita(origem: { arquivo: string } | { dados: unknown }): Receita {
  const arquivo = 'arquivo' in origem ? origem.arquivo : undefined;
  const campos = 'arquivo' in origem ? lerObjetoJson(origem.arquivo, 'da receita') : origem.dados;
  if (!eObjeto(campos)) throw new Error('A receita deve ser um objeto.');

  /** Nunca cita o valor, que pode ser uma senha. */
  function invalido(campo: string, motivo?: string): Error {
    if (motivo) return new Error(`Campo "${campo}" inválido: ${motivo}.${arquivo === undefined ? '' : ` Arquivo da receita: ${arquivo}`}`);
    const onde = arquivo === undefined ? 'na receita' : `no arquivo da receita: ${arquivo}`;
    return new Error(`Campo obrigatório "${campo}" ausente ou inválido ${onde}`);
  }

  function texto(valor: unknown, campo: string, limite = LIMITE_DO_TEXTO): string {
    if (typeof valor !== 'string' || !valor) throw invalido(campo);
    if (valor.length > limite) throw invalido(campo, `passa de ${limite} caracteres`);
    if (valor.includes('\0') || !valor.isWellFormed()) throw invalido(campo, 'tem um caractere inválido'); // nem o banco o aceita
    return valor;
  }

  function inteiro(valor: unknown, campo: string, minimo: number, maximo: number): number {
    if (typeof valor !== 'number' || !Number.isInteger(valor) || valor < minimo || valor > maximo) {
      throw invalido(campo);
    }
    return valor;
  }

  function espera(valor: unknown): number {
    const segundos = inteiro(valor, 'prontidao.limiteSegundos', 1, Infinity);
    if (segundos > LIMITE_DA_ESPERA_S) throw invalido('prontidao.limiteSegundos', `são até ${LIMITE_DA_ESPERA_S} segundos`);
    return segundos;
  }

  function lista(valor: unknown, campo: string, maximo: number): unknown[] {
    if (!Array.isArray(valor)) throw invalido(campo);
    if (valor.length > maximo) throw invalido(campo, `são até ${maximo}`);
    return valor;
  }

  const comandos = (valor: unknown, campo: string) => lista(valor, campo, MAXIMO_DE_COMANDOS).map((item) => texto(item, campo));

  function objeto(valor: unknown, campo: string): Record<string, unknown> {
    if (!eObjeto(valor)) throw invalido(campo);
    return valor;
  }

  function tecnologias(valor: unknown): Tecnologia[] {
    return lista(valor, 'tecnologias', MAXIMO_DE_TECNOLOGIAS).map((item) => {
      const { nome, versao } = objeto(item, 'tecnologias');
      return {
        nome: texto(nome, 'tecnologias.nome', LIMITES.nomeDaTecnologia),
        ...(versao !== undefined && { versao: texto(versao, 'tecnologias.versao', LIMITES.versaoDaTecnologia) }),
      };
    });
  }

  function imagem(valor: unknown): string {
    const nome = texto(valor, 'imagemBase', 100);
    if (!FORMATO_DA_IMAGEM.test(nome)) throw invalido('imagemBase', 'precisa ser uma imagem pública, como images:ubuntu/24.04');
    return nome;
  }

  // Uma variável pode ser definida como texto vazio. O nome precisa servir ao shell, que também as lê.
  function variaveis(valor: unknown): Record<string, string> {
    const informadas = Object.entries(objeto(valor, 'variaveis'));
    if (informadas.length > MAXIMO_DE_VARIAVEIS) throw invalido('variaveis', `são até ${MAXIMO_DE_VARIAVEIS}`);
    const pares = informadas.map(([nome, conteudo]) => {
      const campo = `variaveis.${nome.slice(0, 100)}`;
      if (typeof conteudo !== 'string' || !FORMATO_DA_VARIAVEL.test(nome)) throw invalido(campo);
      if (NOME_RESERVADO.test(nome)) throw invalido(campo, 'este nome é do sistema da sala; use outro nome');
      if (CARACTERE_INVALIDO.test(conteudo)) throw invalido(campo, 'o valor não pode ter quebra de linha nem outros caracteres de controle');
      return [nome, conteudo && texto(conteudo, campo)] as const;
    });
    return Object.fromEntries(pares);
  }

  function expressao(valor: unknown, campo: string): string {
    const padrao = texto(valor, campo, LIMITE_DA_EXPRESSAO);
    try {
      new RegExp(padrao);
    } catch {
      throw invalido(campo);
    }
    return padrao;
  }

  const portas = new Set<number>();
  function porta(valor: unknown, campo: string): number {
    const numero = inteiro(valor, campo, 1, 65535);
    if (numero < PRIMEIRA_PORTA) throw invalido(campo, `a porta precisa ser de ${PRIMEIRA_PORTA} em diante`);
    if (numero === PORTA_DO_AGENTE) throw invalido(campo, `a porta ${numero} é do serviço do agente`);
    if (portas.has(numero)) throw invalido(campo, `a porta ${numero} está repetida`);
    portas.add(numero);
    return numero;
  }

  function caminhoDaProntidao(valor: unknown): string {
    const caminho = texto(valor, 'prontidao.caminho', LIMITE_DO_CAMINHO_DA_PRONTIDAO);
    if (!/^\/[\x21-\x7e]*$/.test(caminho)) throw invalido('prontidao.caminho', 'precisa começar por "/" e não ter espaços nem acentos');
    return caminho;
  }

  function apoios(valor: unknown): ApoioDaReceita[] {
    const nomes = new Set<string>();
    const todos = new Set<string>();
    return lista(valor, 'apoio', MAXIMO_DE_APOIOS).map((item, i) => {
      const campo = `apoio[${i}]`;
      const dados = objeto(item, campo);
      const nome = texto(dados.nome, `${campo}.nome`);
      if (!FORMATO_DO_APOIO.test(nome)) throw invalido(`${campo}.nome`, 'use de 1 a 20 letras minúsculas sem acento, números e hífen');
      if (nomes.has(nome)) throw invalido(`${campo}.nome`, 'está repetido');
      nomes.add(nome);
      const caminhos = dados.caminhos === undefined ? undefined
        : lista(dados.caminhos, `${campo}.caminhos`, MAXIMO_DE_CAMINHOS).map((caminho, j) => caminhoDoApoio(caminho, `${campo}.caminhos[${j}]`, todos));
      return {
        nome,
        comando: texto(dados.comando, `${campo}.comando`),
        porta: porta(dados.porta, `${campo}.porta`),
        ...(caminhos && { caminhos }),
      };
    });
  }

  function caminhoDoApoio(valor: unknown, campo: string, todos: Set<string>): string {
    const caminho = texto(valor, campo, LIMITE_DO_CAMINHO);
    if (!FORMATO_DO_CAMINHO.test(caminho)) throw invalido(campo, 'precisa ser como "/api", só com letras sem acento, números, ".", "_", "~" e "-"');
    if (/^\/_plataforma(?:\/|$)/i.test(caminho)) throw invalido(campo, 'este endereço é da plataforma');
    if (todos.has(caminho)) throw invalido(campo, 'está repetido');
    todos.add(caminho);
    return caminho;
  }

  // Quem confere os caminhos que ele muda é o git da VM, ao aplicá-lo: `../`, `.git/` e o que passa por um atalho são recusados.
  function ajuste(valor: unknown): string {
    if (typeof valor === 'string' && Buffer.byteLength(valor) > LIMITE_DO_AJUSTE_EM_KB * 1024) throw invalido('ajuste', `passa de ${LIMITE_DO_AJUSTE_EM_KB} KB`);
    const patch = texto(valor, 'ajuste', Infinity);
    if (!patch.startsWith('diff --git ') || !SO_ALTERACOES.test(patch)) throw invalido('ajuste', 'não é um patch, como o que o "git diff" escreve');
    if (OUTRO_MODO.test(patch)) throw invalido('ajuste', 'não pode mexer em atalhos (links simbólicos) nem em submódulos');
    return patch.endsWith('\n') ? patch : `${patch}\n`; // sem isto, o git o dá por cortado
  }

  function sinaisDo(agente: Record<string, unknown>): Pick<Receita['agente'], 'reiniciarQuando' | 'sinais'> {
    if (agente.sinais === undefined) {
      if (agente.reiniciarQuando !== undefined) throw invalido('agente.reiniciarQuando', 'só vale com "agente.sinais": os dois vêm juntos');
      return {};
    }
    const sinais = objeto(agente.sinais, 'agente.sinais');
    return {
      reiniciarQuando: expressao(agente.reiniciarQuando, 'agente.reiniciarQuando'),
      sinais: {
        percebida: expressao(sinais.percebida, 'agente.sinais.percebida'),
        aplicada: expressao(sinais.aplicada, 'agente.sinais.aplicada'),
        caiu: expressao(sinais.caiu, 'agente.sinais.caiu'),
      },
    };
  }

  if (arquivo !== undefined && campos.demonstracao !== undefined) {
    throw invalido('demonstracao', 'tem senhas, e a receita é versionada: informe-a num arquivo à parte, no cadastro do projeto');
  }
  const prontidao = objeto(campos.prontidao, 'prontidao');
  const agente = objeto(campos.agente, 'agente');

  const lida: Receita = {
    ...(campos.tecnologias !== undefined && { tecnologias: tecnologias(campos.tecnologias) }),
    imagemBase: imagem(campos.imagemBase),
    preparo: comandos(campos.preparo, 'preparo'),
    variaveis: variaveis(campos.variaveis),
    servicos: comandos(campos.servicos, 'servicos'),
    comando: texto(campos.comando, 'comando'),
    porta: porta(campos.porta, 'porta'),
    prontidao: {
      caminho: caminhoDaProntidao(prontidao.caminho),
      status: inteiro(prontidao.status, 'prontidao.status', 100, 599),
      limiteSegundos: espera(prontidao.limiteSegundos),
    },
    ...(campos.apoio !== undefined && { apoio: apoios(campos.apoio) }),
    aquecimento: comandos(campos.aquecimento, 'aquecimento'),
    ...(campos.aplicarDados !== undefined && { aplicarDados: texto(campos.aplicarDados, 'aplicarDados') }),
    ...(campos.ajuste !== undefined && { ajuste: ajuste(campos.ajuste) }),
    ...(campos.demonstracao !== undefined && {
      demonstracao: conferirDemonstracao(campos.demonstracao, (campo) => invalido(`demonstracao.${campo}`)),
    }),
    agente: {
      ...(agente.compilar !== undefined && { compilar: texto(agente.compilar, 'agente.compilar') }),
      ...(agente.desfazerBanco !== undefined && { desfazerBanco: texto(agente.desfazerBanco, 'agente.desfazerBanco') }),
      instrucoes: texto(agente.instrucoes, 'agente.instrucoes'),
      ...sinaisDo(agente),
    },
  };
  if (Buffer.byteLength(JSON.stringify(lida)) > LIMITE_DA_RECEITA_EM_KB * 1024) {
    throw new Error(`A receita passa de ${LIMITE_DA_RECEITA_EM_KB} KB.${arquivo === undefined ? '' : ` Arquivo da receita: ${arquivo}`}`);
  }
  return lida;
}
