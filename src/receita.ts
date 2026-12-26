import { LIMITES } from '../agente/src/anotacoes.ts';
import type { Tecnologia } from '../agente/src/protocolo.ts';
import { eObjeto, lerObjetoJson } from './json.js';

const MAXIMO_DE_TECNOLOGIAS = 20;
const FORMATO_DA_VARIAVEL = /^[A-Za-z_][A-Za-z0-9_]*$/;

export interface Receita {
  tecnologias?: Tecnologia[];         // as do projeto: dizem que conhecimento de outros projetos serve a ele
  imagemBase: string;                 // imagem Incus de partida
  preparo: string[];                  // comandos como root, na construção da imagem base
  variaveis: Record<string, string>;  // ambiente da aplicação, e também de `servicos`, `aplicarDados` e `aquecimento`
  servicos: string[];                 // comandos do usuário sala, na pasta do projeto, antes da aplicação
  comando: string;                    // sobe a aplicação em modo desenvolvimento
  porta: number;
  prontidao: { caminho: string; status: number; limiteSegundos: number };
  aquecimento: string[];              // comandos do usuário sala, em /srv/projeto, na imagem base, depois do código
  aplicarDados?: string;              // do usuário sala, em /srv/projeto, com o script em /srv/dados-ficticios.sql
  agente: {
    compilar: string;                 // roda em /srv/rascunho; código diferente de 0 = não compila
    reiniciarQuando: string;          // expressão regular sobre os caminhos alterados
    desfazerBanco: string;            // roda em /srv/rascunho antes de desfazer; recebe COMMIT_ANTERIOR no ambiente
    instrucoes: string;               // o que só vale para este projeto
    // Expressões regulares sobre as linhas do registro da aplicação, depois de uma mudança no código.
    sinais: {
      percebida: string;              // o observador de arquivos notou a mudança
      aplicada: string;               // ela chegou à aplicação, com ou sem reinício
      caiu: string;                   // a aplicação não vai subir sozinha
    };
  };
}

export function lerReceita(caminho: string): Receita {
  const campos = lerObjetoJson(caminho, 'da receita');

  function invalido(campo: string): Error {
    return new Error(`Campo obrigatório "${campo}" ausente ou inválido no arquivo da receita: ${caminho}`);
  }

  function texto(valor: unknown, campo: string): string {
    if (typeof valor !== 'string' || !valor) throw invalido(campo);
    return valor;
  }

  function inteiro(valor: unknown, campo: string, minimo: number, maximo: number): number {
    if (typeof valor !== 'number' || !Number.isInteger(valor) || valor < minimo || valor > maximo) {
      throw invalido(campo);
    }
    return valor;
  }

  function comandos(valor: unknown, campo: string): string[] {
    if (!Array.isArray(valor)) throw invalido(campo);
    return valor.map((item) => texto(item, campo));
  }

  function tecnologias(valor: unknown): Tecnologia[] {
    if (!Array.isArray(valor) || valor.length > MAXIMO_DE_TECNOLOGIAS) throw invalido('tecnologias');
    const curto = (conteudo: unknown, campo: string, limite: number) => {
      const lido = texto(conteudo, campo);
      if (lido.length > limite) throw invalido(campo);
      return lido;
    };
    return valor.map((item) => {
      const { nome, versao } = objeto(item, 'tecnologias');
      return {
        nome: curto(nome, 'tecnologias.nome', LIMITES.nomeDaTecnologia),
        ...(versao !== undefined && { versao: curto(versao, 'tecnologias.versao', LIMITES.versaoDaTecnologia) }),
      };
    });
  }

  function objeto(valor: unknown, campo: string): Record<string, unknown> {
    if (!eObjeto(valor)) throw invalido(campo);
    return valor;
  }

  // Uma variável pode ser definida como texto vazio. O nome precisa servir ao shell, que também as lê.
  function variaveis(valor: unknown): Record<string, string> {
    const pares = Object.entries(objeto(valor, 'variaveis')).map(([nome, conteudo]) => {
      if (typeof conteudo !== 'string' || !FORMATO_DA_VARIAVEL.test(nome)) throw invalido(`variaveis.${nome}`);
      return [nome, conteudo] as const;
    });
    return Object.fromEntries(pares);
  }

  function expressao(valor: unknown, campo: string): string {
    const padrao = texto(valor, campo);
    try {
      new RegExp(padrao);
    } catch {
      throw invalido(campo);
    }
    return padrao;
  }

  const prontidao = objeto(campos.prontidao, 'prontidao');
  const agente = objeto(campos.agente, 'agente');
  const sinais = objeto(agente.sinais, 'agente.sinais');

  return {
    ...(campos.tecnologias !== undefined && { tecnologias: tecnologias(campos.tecnologias) }),
    imagemBase: texto(campos.imagemBase, 'imagemBase'),
    preparo: comandos(campos.preparo, 'preparo'),
    variaveis: variaveis(campos.variaveis),
    servicos: comandos(campos.servicos, 'servicos'),
    comando: texto(campos.comando, 'comando'),
    porta: inteiro(campos.porta, 'porta', 1, 65535),
    prontidao: {
      caminho: texto(prontidao.caminho, 'prontidao.caminho'),
      status: inteiro(prontidao.status, 'prontidao.status', 100, 599),
      limiteSegundos: inteiro(prontidao.limiteSegundos, 'prontidao.limiteSegundos', 1, Number.MAX_SAFE_INTEGER),
    },
    aquecimento: comandos(campos.aquecimento, 'aquecimento'),
    ...(campos.aplicarDados !== undefined && { aplicarDados: texto(campos.aplicarDados, 'aplicarDados') }),
    agente: {
      compilar: texto(agente.compilar, 'agente.compilar'),
      reiniciarQuando: expressao(agente.reiniciarQuando, 'agente.reiniciarQuando'),
      desfazerBanco: texto(agente.desfazerBanco, 'agente.desfazerBanco'),
      instrucoes: texto(agente.instrucoes, 'agente.instrucoes'),
      sinais: {
        percebida: expressao(sinais.percebida, 'agente.sinais.percebida'),
        aplicada: expressao(sinais.aplicada, 'agente.sinais.aplicada'),
        caiu: expressao(sinais.caiu, 'agente.sinais.caiu'),
      },
    },
  };
}
