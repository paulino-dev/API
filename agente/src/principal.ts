// Ponto de entrada do serviço do agente, que roda na VM da sala como o usuário `sala`.
//
// Variáveis, em /etc/api-agente.env:
//   API_AGENTE_TOKEN      token que a plataforma apresenta em cada chamada; sai do ambiente
//   API_AGENTE_MODELO     modelo, como `claude-opus-5-6`
//   API_AGENTE_RECEITA    JSON num objeto só: a parte `agente` da receita, em que só `instrucoes` é obrigatório,
//                         mais porta e prontidao { caminho, status, limiteSegundos? } da aplicação, e apoio [{ nome, porta, caminhos }]
//   API_AGENTE_MODO       opcional; `prova` liga só o serviço que confere uma receita, sem conversa nem IA (ver prova.ts)
//   API_AGENTE_SEGREDO_*  opcionais; os segredos de teste do projeto, um em cada, que também saem do ambiente
//   API_AGENTE_DADOS      opcional; pasta do estado, das anotações, do demonstracao.json e do conhecimento.json
//                         (padrão: /srv/agente-dados)
// PLAYWRIGHT_BROWSERS_PATH, lida pelo playwright, diz onde está o Chromium.
// A chave da Anthropic e o teto da sala não vêm para cá: ficam na plataforma, que atende as chamadas do agente.
import { once } from 'node:events';
import { join } from 'node:path';
import { setTimeout as esperar } from 'node:timers/promises';
import { query } from '@anthropic-ai/claude-agent-sdk';
import { Anotacoes } from './anotacoes.ts';
import { executar, todosRespondem } from './aplicacao.ts';
import { CapturaDoNavegador, lerDemonstracao } from './captura.ts';
import { lerConfiguracao } from './configuracao.ts';
import { lerConhecimento } from './conhecimento.ts';
import { Conversa } from './conversa.ts';
import { criarFerramentas, definirFerramentasDeConhecimento } from './ferramentas.ts';
import { montarInstrucoes } from './instrucoes.ts';
import { ambienteDoSdk, criarPortaLocal } from './portao.ts';
import { Publicador, type AmbienteDaPublicacao } from './publicacao.ts';
import { criarServidorDaProva, Prova } from './prova.ts';
import { criarFiltro, protegidos } from './segredos.ts';
import { criarServidorDoAgente, PORTA_DO_AGENTE } from './servidor.ts';

const PRAZO_PARA_ENCERRAR_MS = 8000;
const RASCUNHO = '/srv/rascunho';
const PRAZO_DA_LEITURA_NA_PROVA_MS = 60_000; // o servidor de desenvolvimento compila cada página no primeiro acesso

try {
  const { token, modo, modelo, pastaDeDados, receita, ambienteDoAgente, segredos } = lerConfiguracao(process.env);

  const publicador = new Publicador({
    projeto: '/srv/projeto',
    rascunho: RASCUNHO,
    receita,
    segredos,
    executar,
    responde: () => todosRespondem(receita),
  });
  const demonstracao = join(pastaDeDados, 'demonstracao.json');
  const captura = new CapturaDoNavegador({ porta: receita.porta, apoio: receita.apoio, demonstracao, ...(modo === 'prova' && { prazoMs: PRAZO_DA_LEITURA_NA_PROVA_MS }) });
  const limpar = criarFiltro(protegidos(segredos));

  /** O serviço de uma sala, e como parar o que ele tem em andamento. */
  async function servirConversa() {
    const perfis = () => lerDemonstracao(demonstracao)?.usuarios.map(({ perfil }) => perfil) ?? [];
    const anotacoes = new Anotacoes(pastaDeDados);
    const conhecidas = lerConhecimento(join(pastaDeDados, 'conhecimento.json'));
    const portao = await criarPortaLocal();
    const executarSemSegredos: AmbienteDaPublicacao['executar'] = async (comando, opcoes) => {
      const { codigo, saida } = await executar(comando, opcoes);
      return { codigo, saida: limpar(saida) }; // a aplicação pode ter escrito um no registro
    };
    const conversa: Conversa = await Conversa.abrir({
      consultar: query,
      publicador,
      ferramentas: criarFerramentas(
        publicador, captura, perfis, (aviso) => conversa.avisar(aviso), definirFerramentasDeConhecimento(anotacoes, conhecidas),
        executarSemSegredos, receita.apoio,
      ),
      modelo,
      tetoAtingido: portao.tetoAtingido,
      pastaDeEstado: pastaDeDados,
      instrucoes: montarInstrucoes(receita.instrucoes, conhecidas, Object.keys(segredos).sort(), receita.apoio?.flatMap(({ caminhos = [] }) => caminhos)),
      ambiente: ambienteDoSdk(ambienteDoAgente, portao.porta),
      segredos: [token, ...protegidos(segredos)],
    });

    const servidor = criarServidorDoAgente(conversa, token, {
      aceitarPortao: portao.aceitar, anotacoes: (desde) => anotacoes.desde(desde),
    });
    return { servidor, parar: () => conversa.encerrar() };
  }

  const servirProva = () => ({
    servidor: criarServidorDaProva(new Prova({ rascunho: RASCUNHO, publicador, captura, limpar }), token),
    parar: async () => {},
  });

  const { servidor, parar } = modo === 'prova' ? servirProva() : await servirConversa();
  servidor.listen(PORTA_DO_AGENTE, '0.0.0.0');
  await once(servidor, 'listening');
  servidor.on('error', (erro) => console.error('Falha no servidor:', erro));
  console.log(`serviço do agente ouvindo na porta ${PORTA_DO_AGENTE}`);

  const encerrar = async () => {
    // Se o prazo não bastar, o pedido é dado como falho quando o serviço voltar.
    await Promise.race([Promise.allSettled([parar(), captura.fechar()]), esperar(PRAZO_PARA_ENCERRAR_MS)]);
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
