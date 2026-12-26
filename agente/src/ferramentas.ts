import { createSdkMcpServer, tool, type McpSdkServerConfigWithInstance } from '@anthropic-ai/claude-agent-sdk';
import { z } from 'zod';
import { LIMITES, TIPOS, type Anotacoes, type NovaAnotacao } from './anotacoes.ts';
import { comandoDoRegistro, executar } from './aplicacao.ts';
import type { Captura } from './captura.ts';
import { consultar } from './conhecimento.ts';
import { descreverAfetados } from './ferramentas-dos-pontos.ts';
import type { Imagens, TelaPedida } from './imagens.ts';
import { LIMITES_DOS_PONTOS, type Pontos } from './pontos.ts';
import type { Atividade, Conhecida } from './protocolo.ts';
import type { AmbienteDaPublicacao, Publicador, ResultadoDaPublicacao, ResultadoDeDesfazer } from './publicacao.ts';

/**
 * O que a conversa precisa saber: o que está sendo feito, o que mudou de verdade para o cliente, o que a tela dele deve fazer e
 * como terminou a volta de uma publicação interrompida. `pontos`: a plataforma tem o que buscar.
 */
export type Aviso = Atividade | 'publicada' | 'desfeita' | 'pontos' | { entrar: string } | { voltou: boolean };

/** O que guarda as mudanças publicadas e as desfeitas, com as imagens. */
export type Mudancas = Pick<Imagens, 'conferir' | 'comecar'> & Pick<Pontos, 'desfeita'>;

const LIMITE_DO_REGISTRO_MS = 15_000;
// Uma publicação que volta atrás compila, mexe no banco e espera a aplicação subir duas vezes. Com o maior prazo que a
// plataforma aceita na receita, 900 s, são uns 43 minutos, e o resto é folga para o git.
const LIMITE_DA_FERRAMENTA_MS = 60 * 60_000;

const texto = (text: string, isError = false) => ({ content: [{ type: 'text' as const, text }], isError });
const mensagemDe = (erro: unknown) => (erro instanceof Error ? erro.message : String(erro));

export function criarFerramentas(
  publicador: Publicador,
  captura: Captura,
  perfis: () => string[], // dos usuários de demonstração
  avisar: (aviso: Aviso) => void,
  mudancas: Mudancas,
  outras: NonNullable<Parameters<typeof createSdkMcpServer>[0]['tools']>, // as do conhecimento e as dos pontos
  executarComando?: AmbienteDaPublicacao['executar'],
  apoio?: { nome: string }[],
): McpSdkServerConfigWithInstance {
  return createSdkMcpServer({
    name: 'sala',
    alwaysLoad: true,
    timeout: LIMITE_DA_FERRAMENTA_MS,
    tools: [...definirFerramentas(publicador, captura, perfis, avisar, mudancas, executarComando, apoio), ...outras],
  });
}

const ANOTADO_NA_SALA =
  'Anotado. Siga com o pedido, sem falar disto ao cliente. Se você já tinha escrito a resposta final, escreva-a de novo, ' +
  'inteira: ele só recebe o último texto.';

/** Não avisam a conversa: o cliente não fica sabendo que algo foi anotado ou consultado. `anotado`: o que o agente lê depois de anotar. */
export function definirFerramentasDeConhecimento(
  anotacoes: Pick<Anotacoes, 'acrescentar' | 'todas'>, conhecidas: Conhecida[], anotado = ANOTADO_NA_SALA,
) {
  const anotar = (nova: NovaAnotacao) => {
    try {
      anotacoes.acrescentar(nova);
      return texto(anotado);
    } catch (erro) {
      return texto(`Nada foi anotado. ${mensagemDe(erro)}`, true);
    }
  };
  const assunto = z.string().describe(`Do que trata, em poucas palavras; até ${LIMITES.assunto} caracteres. Repetir um assunto substitui a anotação dele`);
  return [
    tool(
      'anotar_produto',
      'Guarda, para os próximos agentes deste projeto, algo sobre o produto: telas, fluxos, regras e onde ficam.',
      { assunto, texto: z.string().describe(`O que se aprendeu, até ${LIMITES.texto} caracteres`) },
      async (nova) => anotar({ sobre: 'produto', ...nova }),
    ),
    tool(
      'anotar_tecnico',
      'Guarda algo sobre uma tecnologia, que sirva a qualquer projeto que a use. Sem nomes, regras nem código deste projeto.',
      {
        tipo: z.enum(TIPOS),
        tecnologias: z.array(z.object({ nome: z.string(), versao: z.string().optional() }))
          .describe(`De 1 a ${LIMITES.tecnologias}, com a versão quando souber, como PostgreSQL e 17`),
        assunto,
        funcionou: z.string().describe(`O que funciona, em passos, até ${LIMITES.texto} caracteres`),
        naoFuncionou: z.string().optional().describe(`O que não funciona, e o motivo, até ${LIMITES.texto} caracteres`),
      },
      async (nova) => anotar({ sobre: 'tecnico', ...nova }),
    ),
    tool(
      'consultar_conhecimento',
      'Procura no que os agentes já anotaram, com o texto completo.',
      { assunto: z.string().describe('O assunto de uma anotação, ou algumas palavras') },
      async ({ assunto: procurado }) => texto(consultar(procurado, conhecidas, anotacoes.todas)),
    ),
  ];
}

export function definirFerramentas(
  publicador: Publicador,
  captura: Captura,
  perfis: () => string[], // dos usuários de demonstração
  avisar: (aviso: Aviso) => void,
  mudancas: Mudancas,
  executarComando: AmbienteDaPublicacao['executar'] = executar,
  apoio?: { nome: string }[], // os outros processos da aplicação
) {
  return [
    tool(
      'publicar',
      'Compila o rascunho e o leva para a aplicação que o cliente vê. É o único caminho até a tela dele.',
      {
        resumo: z.string().describe('O que mudou para o cliente, em uma frase'),
        telas: z.array(z.object({ caminho: z.string(), largura: z.enum(['computador', 'celular']) })).optional().describe(
          `As páginas que mudam, de 0 a ${LIMITES_DOS_PONTOS.telas}, com o caminho começando com /: a equipe vê como eram e como ficaram`,
        ),
      },
      async ({ resumo, telas = [] }) => {
        let conferidas: TelaPedida[];
        try {
          conferidas = mudancas.conferir(telas);
        } catch (erro) {
          return texto(`Nada foi publicado. ${mensagemDe(erro)}`, true);
        }
        avisar('publicando');
        try {
          const { antes, terminar } = mudancas.comecar(conferidas);
          const resultado = await publicador.publicar(resumo, { aoVoltar: () => avisar('voltando'), ...(antes && { antesDeTrocar: antes }) });
          if (resultado.situacao === 'publicada') {
            avisar('publicada'); // antes das imagens: a mudança já está na tela
            if (conferidas.length > 0) avisar('conferindo');
            const numero = await terminar(resultado.commit, resumo);
            return texto(numero ? `Publicado como mudança ${numero}. A mudança já está na tela do cliente.` : PUBLICADO_SEM_NUMERO);
          }
          if (resultado.situacao === 'interrompida' && resultado.volta !== 'nada-mudou') avisar({ voltou: resultado.volta === 'voltou' });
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
          if (resultado.situacao !== 'desfeita') return relatarDesfazer(resultado.situacao);
          avisar('desfeita');
          return texto([DESFEITO, guardarDesfeita(mudancas, resultado.commit)].filter(Boolean).join('\n\n'));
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
      const { codigo, saida } = await executarComando(`${comandoDoRegistro(apoio)} -n 60 --no-pager -o cat`, { pasta: '/', limiteMs: LIMITE_DO_REGISTRO_MS });
      return texto(saida.trim() || 'O registro está vazio.', codigo !== 0);
    }),
  ];
}

const PUBLICADO_SEM_NUMERO =
  'Publicado. A mudança já está na tela do cliente.\n\nMas não foi possível guardá-la, e ela ficou sem número: não publique de novo ' +
  'por isso. Ela não pode ser ligada a um ponto. Se o cliente a aprovar, registre o ponto só como texto, sem `mudancas`.';

const DESFEITO = 'Desfeito. A versão anterior já está na tela do cliente, e o rascunho está igual a ela.';

const DESFEITA_NAO_GUARDADA =
  'Mas não foi possível guardar que ela foi desfeita: a lista de pontos ainda a mostra como publicada. Confira com `ver_pontos` os ' +
  'pontos ligados a ela. Com `alterar_ponto`, tire-a de cada um e corrija a descrição. Se um ficar sem nenhuma mudança, pergunte ao ' +
  'cliente se ele fica só como texto ou sai da lista, com `remover_ponto`.';

/** Devolve o que dizer dos pontos afetados. O que foi desfeito continua desfeito mesmo que isto falhe. */
function guardarDesfeita(mudancas: Mudancas, commit: string): string {
  try {
    return descreverAfetados(mudancas.desfeita(commit));
  } catch (erro) {
    console.error('A mudança desfeita não pôde ser guardada:', mensagemDe(erro));
    return DESFEITA_NAO_GUARDADA;
  }
}

function relatarPublicacao(resultado: Exclude<ResultadoDaPublicacao, { situacao: 'publicada' }>) {
  switch (resultado.situacao) {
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
    case 'interrompida':
      return texto(
        resultado.volta === 'nao-voltou'
          ? `O cliente interrompeu, e a versão anterior não pôde voltar.\n\nRegistro:\n${resultado.registro}`
          : 'O cliente interrompeu. Nada foi publicado, e a tela está na versão anterior.',
        true,
      );
  }
}

function relatarDesfazer(resultado: Exclude<ResultadoDeDesfazer['situacao'], 'desfeita'>) {
  switch (resultado) {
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
