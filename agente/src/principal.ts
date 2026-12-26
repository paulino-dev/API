// Ponto de entrada do serviço do agente, que roda na VM da sala como o usuário `sala`.
//
// Variáveis, em /etc/api-agente.env:
//   API_AGENTE_TOKEN      token que a plataforma apresenta em cada chamada; sai do ambiente
//   API_AGENTE_MODELO     modelo, como `claude-opus-5-6`
//   API_AGENTE_RECEITA    JSON num objeto só: a parte `agente` da receita, em que só `instrucoes` é obrigatório,
//                         mais porta e prontidao { caminho, status, limiteSegundos? } da aplicação, e apoio [{ nome, porta, caminhos }]
//   API_AGENTE_MODO       opcional; `prova` liga só o serviço que confere uma receita, sem conversa nem IA (ver prova.ts), e
//                         `preparo`, o agente que descobre como rodar o projeto (ver preparo.ts)
//   API_AGENTE_PREPARO    só no `preparo`, em que não há receita: JSON com o que o projeto já tem, { dadosFicticios, demonstracao }
//   API_AGENTE_SEGREDO_*  opcionais; os segredos de teste do projeto, um em cada, que também saem do ambiente
//   API_AGENTE_DADOS      opcional; pasta do estado, das anotações, dos pontos e das imagens, do demonstracao.json e do conhecimento.json
//                         (padrão: /srv/agente-dados)
// PLAYWRIGHT_BROWSERS_PATH, lida pelo playwright, diz onde está o Chromium.
// A chave da Anthropic e o teto da sala não vêm para cá: ficam na plataforma, que atende as chamadas do agente.
import { once } from 'node:events';
import type { Server } from 'node:http';
import { join } from 'node:path';
import { setTimeout as esperar } from 'node:timers/promises';
import { query } from '@anthropic-ai/claude-agent-sdk';
import { Anotacoes } from './anotacoes.ts';
import { executar, todosRespondem } from './aplicacao.ts';
import { CapturaDoNavegador, lerDemonstracao } from './captura.ts';
import { lerConfiguracao, type Configuracao } from './configuracao.ts';
import { lerConhecimento } from './conhecimento.ts';
import { Conversa } from './conversa.ts';
import { criarFerramentas, definirFerramentasDeConhecimento } from './ferramentas.ts';
import { definirFerramentasDosPontos } from './ferramentas-dos-pontos.ts';
import { Imagens } from './imagens.ts';
import { LIMITE_DO_PEDIDO_NO_PREPARO, montarInstrucoesDoPreparo } from './instrucoes-do-preparo.ts';
import { montarInstrucoes } from './instrucoes.ts';
import { Pontos } from './pontos.ts';
import { ambienteDoSdk, criarPortaLocal } from './portao.ts';
import { CapturaDoPreparo, criarFerramentasDoPreparo, Preparo } from './preparo.ts';
import { criarServidorDaProva, Prova } from './prova.ts';
import { Publicador, type AmbienteDaPublicacao } from './publicacao.ts';
import { criarFiltro, protegidos } from './segredos.ts';
import { criarServidorDoAgente, PORTA_DO_AGENTE } from './servidor.ts';

const PRAZO_PARA_ENCERRAR_MS = 8000;
const PROJETO = '/srv/projeto';
const RASCUNHO = '/srv/rascunho';
const PRAZO_DA_LEITURA_NA_PROVA_MS = 60_000; // o servidor de desenvolvimento compila cada página no primeiro acesso
// Instalar os programas de um projeto demora mais que os 2 minutos que o SDK dá a um comando.
const PRAZOS_DOS_COMANDOS_NO_PREPARO = { BASH_DEFAULT_TIMEOUT_MS: '600000', BASH_MAX_TIMEOUT_MS: '1800000' };

/** O que atende a plataforma, e como parar o que ele tem em andamento. */
interface Servico { servidor: Server; parar: () => Promise<unknown> }

async function servirPreparo(
  { token, modelo, pastaDeDados, preparo: tem, ambienteDoAgente, segredos }: Extract<Configuracao, { modo: 'preparo' }>,
): Promise<Servico> {
  const anotacoes = new Anotacoes(pastaDeDados);
  const conhecidas = lerConhecimento(join(pastaDeDados, 'conhecimento.json'));
  const portao = await criarPortaLocal();
  const captura = new CapturaDoPreparo(join(pastaDeDados, 'demonstracao.json'));
  const preparo = new Preparo({ pastaDeDados, projeto: PROJETO, tem, segredos: protegidos(segredos), anotacoes });
  const conversa: Conversa = await Conversa.abrir({
    consultar: query,
    ferramentas: criarFerramentasDoPreparo(
      preparo, captura, (aviso) => conversa.avisar(aviso), definirFerramentasDeConhecimento(anotacoes, conhecidas, 'Anotado. Siga com o preparo.'),
    ),
    modelo,
    tetoAtingido: portao.tetoAtingido,
    pastaDeEstado: pastaDeDados,
    pastaDeTrabalho: PROJETO,
    instrucoes: montarInstrucoesDoPreparo({ conhecidas, segredos: Object.keys(segredos).sort(), tem }),
    ambiente: { ...ambienteDoSdk(ambienteDoAgente, portao.porta), ...PRAZOS_DOS_COMANDOS_NO_PREPARO },
    segredos: [token, ...protegidos(segredos)],
    aoPedir: () => preparo.esquecer(),
  });
  const servidor = criarServidorDoAgente(conversa, token, {
    aceitarPortao: portao.aceitar, anotacoes: (desde) => anotacoes.desde(desde), desfecho: () => preparo.desfecho,
    limiteDoTexto: LIMITE_DO_PEDIDO_NO_PREPARO,
  });
  return { servidor, parar: () => Promise.allSettled([conversa.encerrar(), captura.fechar()]) };
}

/** O de uma sala, ou só o que confere a receita na VM de prova. */
async function servirSala(configuracao: Exclude<Configuracao, { modo: 'preparo' }>): Promise<Servico> {
  const { token, modo, modelo, pastaDeDados, receita, ambienteDoAgente, segredos } = configuracao;

  const publicador = new Publicador({
    projeto: PROJETO,
    rascunho: RASCUNHO,
    receita,
    segredos,
    executar,
    responde: () => todosRespondem(receita),
  });
  const demonstracao = join(pastaDeDados, 'demonstracao.json');
  const captura = new CapturaDoNavegador({ porta: receita.porta, apoio: receita.apoio, demonstracao, ...(modo === 'prova' && { prazoMs: PRAZO_DA_LEITURA_NA_PROVA_MS }) });
  const limpar = criarFiltro(protegidos(segredos));

  async function servirConversa() {
    const perfis = () => lerDemonstracao(demonstracao)?.usuarios.map(({ perfil }) => perfil) ?? [];
    const anotacoes = new Anotacoes(pastaDeDados);
    const conhecidas = lerConhecimento(join(pastaDeDados, 'conhecimento.json'));
    const portao = await criarPortaLocal();
    const executarSemSegredos: AmbienteDaPublicacao['executar'] = async (comando, opcoes) => {
      const { codigo, saida } = await executar(comando, opcoes);
      return { codigo, saida: limpar(saida) }; // a aplicação pode ter escrito um no registro
    };
    const ocultos = [token, ...protegidos(segredos)];
    const pontos = new Pontos({ pasta: pastaDeDados, pedidos: () => conversa.pedidos, segredos: ocultos, avisar: () => conversa.avisar('pontos') });
    const imagens = new Imagens({ pasta: pastaDeDados, captura, pontos, segredos: ocultos });
    const conversa: Conversa = await Conversa.abrir({
      consultar: query,
      publicador,
      ferramentas: criarFerramentas(
        publicador, captura, perfis, (aviso) => conversa.avisar(aviso),
        {
          conferir: (telas) => imagens.conferir(telas), comecar: (telas) => imagens.comecar(telas),
          desfeita: (commit) => pontos.desfeita(commit),
        },
        [...definirFerramentasDeConhecimento(anotacoes, conhecidas), ...definirFerramentasDosPontos(pontos)],
        executarSemSegredos, receita.apoio,
      ),
      modelo,
      tetoAtingido: portao.tetoAtingido,
      pastaDeEstado: pastaDeDados,
      instrucoes: montarInstrucoes(receita.instrucoes, conhecidas, Object.keys(segredos).sort(), receita.apoio?.flatMap(({ caminhos = [] }) => caminhos)),
      ambiente: ambienteDoSdk(ambienteDoAgente, portao.porta),
      segredos: ocultos,
      aoPedir: (lista) => { if (lista) pontos.receber(lista); }, // uma plataforma antiga não a manda
      aoParar: () => imagens.desistir(),
    });

    const servidor = criarServidorDoAgente(conversa, token, {
      aceitarPortao: portao.aceitar, anotacoes: (desde) => anotacoes.desde(desde), pontos: (desde) => pontos.desde(desde),
      imagem: (mudanca, tela, momento) => imagens.ler(mudanca, tela, momento),
    });
    return { servidor, parar: () => conversa.encerrar() };
  }

  const servirProva = () => ({
    servidor: criarServidorDaProva(new Prova({ rascunho: RASCUNHO, publicador, captura, limpar }), token),
    parar: async () => {},
  });

  const { servidor, parar } = modo === 'prova' ? servirProva() : await servirConversa();
  return { servidor, parar: () => Promise.allSettled([parar(), captura.fechar()]) };
}

try {
  const configuracao = lerConfiguracao(process.env);
  const { servidor, parar } = await (configuracao.modo === 'preparo' ? servirPreparo(configuracao) : servirSala(configuracao));
  servidor.listen(PORTA_DO_AGENTE, '0.0.0.0');
  await once(servidor, 'listening');
  servidor.on('error', (erro) => console.error('Falha no servidor:', erro));
  console.log(`serviço do agente ouvindo na porta ${PORTA_DO_AGENTE}`);

  const encerrar = async () => {
    // Se o prazo não bastar, o pedido é dado como falho quando o serviço voltar.
    await Promise.race([parar(), esperar(PRAZO_PARA_ENCERRAR_MS)]);
    servidor.close();
    servidor.closeAllConnections();
    process.exit(0);
  };
  process.once('SIGTERM', () => void encerrar());
  process.once('SIGINT', () => void encerrar());
} catch (erro) {
  console.error(erro instanceof Error ? erro.message : String(erro));
  process.exit(1);
}
