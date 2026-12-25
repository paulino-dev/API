import { createSdkMcpServer, tool, type McpSdkServerConfigWithInstance } from '@anthropic-ai/claude-agent-sdk';
import { z } from 'zod';
import { executar } from './aplicacao.ts';
import type { Captura } from './captura.ts';
import type { Atividade } from './protocolo.ts';
import type { AmbienteDaPublicacao, Publicador, ResultadoDaPublicacao, ResultadoDeDesfazer } from './publicacao.ts';

/** O que a conversa precisa saber: o que está sendo feito, o que mudou de verdade para o cliente e o que a tela dele deve fazer. */
export type Aviso = Atividade | 'publicada' | 'desfeita' | { entrar: string };

const LER_REGISTRO = 'journalctl -u api-app -n 60 --no-pager -o cat';
const LIMITE_DO_REGISTRO_MS = 15_000;
// Uma publicação que volta atrás compila, mexe no banco e reinicia mais de uma vez.
const LIMITE_DA_FERRAMENTA_MS = 30 * 60_000;

const texto = (text: string, isError = false) => ({ content: [{ type: 'text' as const, text }], isError });
const mensagemDe = (erro: unknown) => (erro instanceof Error ? erro.message : String(erro));

export function criarFerramentas(
  publicador: Publicador,
  captura: Captura,
  perfis: () => string[], // dos usuários de demonstração
  avisar: (aviso: Aviso) => void,
): McpSdkServerConfigWithInstance {
  return createSdkMcpServer({
    name: 'sala',
    alwaysLoad: true,
    timeout: LIMITE_DA_FERRAMENTA_MS,
    tools: definirFerramentas(publicador, captura, perfis, avisar),
  });
}

export function definirFerramentas(
  publicador: Publicador,
  captura: Captura,
  perfis: () => string[], // dos usuários de demonstração
  avisar: (aviso: Aviso) => void,
  executarComando: AmbienteDaPublicacao['executar'] = executar,
) {
  return [
    tool(
      'publicar',
      'Compila o rascunho e o leva para a aplicação que o cliente vê. É o único caminho até a tela dele.',
      { resumo: z.string().describe('O que mudou para o cliente, em uma frase') },
      async ({ resumo }) => {
        avisar('publicando');
        try {
          const resultado = await publicador.publicar(resumo);
          if (resultado.situacao === 'publicada') avisar('publicada');
          return relatarPublicacao(resultado);
        } catch (erro) {
          return texto(
            'A publicação falhou, e a mudança pode não ter chegado à tela. Tente publicar mais uma vez. ' +
              `Se falhar de novo, diga ao cliente que a equipe precisa olhar.\n\n${mensagemDe(erro)}`,
            true,
          );
        }
      },
    ),
    tool(
      'desfazer',
      'Desfaz a última mudança publicada, inclusive no banco. O que estiver no rascunho sem publicar se perde.',
      {},
      async () => {
        avisar('desfazendo');
        try {
          const resultado = await publicador.desfazer();
          if (resultado === 'desfeita') avisar('desfeita');
          return relatarDesfazer(resultado);
        } catch (erro) {
          return texto(
            `Não foi possível desfazer. Diga ao cliente que a equipe precisa olhar.\n\n${mensagemDe(erro)}`,
            true,
          );
        }
      },
    ),
    tool(
      'capturar_tela',
      'Mostra uma tela da aplicação publicada, já com um usuário de demonstração quando houver.',
      {
        caminho: z.string().describe('Caminho na aplicação, começando com /'),
        largura: z.enum(['computador', 'celular']),
      },
      async ({ caminho, largura }) => {
        avisar('conferindo');
        try {
          const imagem = await captura.tela(caminho, largura);
          return { content: [{ type: 'image', data: imagem.toString('base64'), mimeType: 'image/png' }] };
        } catch (erro) {
          return texto(`Não foi possível capturar a tela: ${mensagemDe(erro)}`, true);
        }
      },
    ),
    tool(
      'entrar_na_aplicacao',
      'Faz o login na tela do cliente com um usuário de demonstração, sem que você veja a senha. ' +
        'Se ele já estiver logado, continua com o usuário atual: para trocar, precisa sair antes.',
      { perfil: z.string().optional().describe('Perfil do usuário; sem ele, entra com o primeiro') },
      async ({ perfil }) => {
        try {
          const existentes = perfis();
          if (existentes.length === 0) return texto('Esta sala não tem usuários de demonstração.', true);
          const escolhido = perfil === undefined ? existentes[0]
            : existentes.find((nome) => nome.toLowerCase() === perfil.trim().toLowerCase());
          if (!escolhido) return texto(`Não há esse perfil. Os que existem: ${existentes.join(', ')}.`, true);
          avisar({ entrar: escolhido });
          return texto(
            `A tela do cliente está entrando com o perfil ${escolhido}. Você não vê o resultado: diga que o login foi ` +
              'iniciado e que, se a tela de entrada continuar aparecendo, "Entrar como", acima da aplicação, mostra o ' +
              'usuário e a senha para copiar.',
          );
        } catch (erro) {
          return texto(`Não foi possível entrar: ${mensagemDe(erro)}`, true);
        }
      },
    ),
    tool('ver_registro', 'Mostra as últimas linhas do registro da aplicação publicada.', {}, async () => {
      avisar('conferindo');
      const { codigo, saida } = await executarComando(LER_REGISTRO, { pasta: '/', limiteMs: LIMITE_DO_REGISTRO_MS });
      return texto(saida.trim() || 'O registro está vazio.', codigo !== 0);
    }),
  ];
}

function relatarPublicacao(resultado: ResultadoDaPublicacao) {
  switch (resultado.situacao) {
    case 'publicada':
      return texto('Publicado. A mudança já está na tela do cliente.');
    case 'sem-mudanca':
      return texto('Não há nada a publicar: o rascunho está igual ao que já está na tela.');
    case 'nao-compila':
      return texto(`Nada foi publicado: não compila. Corrija e publique de novo.\n\n${resultado.erros}`, true);
    case 'nao-subiu':
      return texto(
        (resultado.voltou
          ? 'A aplicação não subiu com a mudança, e a versão anterior voltou. O rascunho também voltou: ' +
            'descubra a causa, refaça a mudança corrigida e publique de novo.'
          : 'A aplicação não subiu com a mudança e pode estar fora do ar. A mudança talvez continue publicada. ' +
            'Tente corrigir e publicar de novo; se não conseguir, avise o cliente com palavras simples.') +
          `\n\nRegistro:\n${resultado.registro}`,
        true,
      );
  }
}

function relatarDesfazer(resultado: ResultadoDeDesfazer) {
  switch (resultado) {
    case 'desfeita':
      return texto('Desfeito. A versão anterior já está na tela do cliente, e o rascunho está igual a ela.');
    case 'nada-a-desfazer':
      return texto('Não há mudança publicada nesta sala para desfazer.');
    case 'falhou':
      return texto('Não foi possível desfazer. A aplicação funciona e continua como estava, com a mudança.', true);
    case 'fora-do-ar':
      return texto(
        'Não foi possível desfazer, e a aplicação não está respondendo. Avise o cliente, com palavras simples, ' +
          'que ela está fora do ar e que a equipe precisa olhar.',
        true,
      );
  }
}
