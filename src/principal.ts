import { once } from 'node:events';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { PORTA_DO_AGENTE } from '../agente/src/servidor.ts';
import { abrirBanco, type Banco } from './banco/banco.js';
import { Chat } from './chat/chat.js';
import { ClienteDoAgente, tokenDoAgente } from './chat/cliente-do-agente.js';
import { executarEmGrupo, executarProcesso } from './comando.js';
import { carregarConfiguracao } from './config.js';
import { BuscaDeAnotacoes } from './conhecimento/busca.js';
import { Conhecimento, type Tecnologia } from './conhecimento/conhecimento.js';
import { montarEntrega } from './conhecimento/entrega.js';
import { lerDemonstracao } from './demonstracao.js';
import { encerrarComSinal } from './encerramento.js';
import { conferirAcesso } from './github/acesso.js';
import { branchExiste, enviarBranch } from './github/branch-da-sala.js';
import { anexarImagens, conferirIssues, criarIssue, procurarIssue } from './github/issues.js';
import { BuscaDePontos } from './pontos/busca.js';
import { FilaDeIssues } from './pontos/fila.js';
import { Pontos } from './pontos/pontos.js';
import { ligarPortao } from './portao/ligacao.js';
import { criarPortao } from './portao/portao.js';
import { montarPreparo } from './preparo/composicao.js';
import { Preparos } from './preparo/preparos.js';
import { provar } from './preparo/prova.js';
import { VmDoPreparo } from './preparo/vm-do-preparo.js';
import { conferirCadastro } from './projetos/conferencia.js';
import { Projetos } from './projetos/projetos.js';
import { verificarProntidao } from './prontidao.js';
import { empacotarAgente, montarAmbienteDoAgente } from './salas/agente.js';
import { CicloDeVida } from './salas/ciclo-de-vida.js';
import { arquivosAlterados } from './salas/codigo.js';
import { Espelho } from './salas/espelho.js';
import { GerenteIncus } from './salas/gerente-incus.js';
import { ClienteIncus } from './salas/incus.js';
import { Salas } from './salas/salas.js';
import { criarCifra } from './seguranca/cifra.js';
import { obterSegredo } from './seguranca/segredo.js';
import { criarServidor } from './servidor.js';
import { Sessoes } from './usuarios/sessoes.js';
import { criarPrimeiroAdministrador, Usuarios } from './usuarios/usuarios.js';

const PASTA_PUBLICA = fileURLToPath(new URL('../public', import.meta.url));
// Quem expõe a plataforma é o túnel, que roda na mesma máquina.
const HOST = '127.0.0.1';

// Muda a cada vez que a workstation é ligada.
const PARTIDA = '/proc/sys/kernel/random/boot_id';

const mensagemDe = (erro: unknown) => (erro instanceof Error ? erro.message : String(erro));

let banco: Banco | undefined;
try {
  const configuracao = carregarConfiguracao(process.env);
  const { porta, pastaDeDados } = configuracao;
  const segredo = obterSegredo(pastaDeDados, 'segredo-do-agente');
  // Criada já na primeira subida, para entrar na cópia de segurança antes de cifrar alguma coisa.
  const cifra = criarCifra(obterSegredo(pastaDeDados, 'chave-mestra'));
  banco = await abrirBanco(configuracao.banco);
  const sessoes = new Sessoes(banco);
  const usuarios = new Usuarios(banco, sessoes);
  await criarPrimeiroAdministrador(usuarios, configuracao.primeiroAdministrador);
  const projetos = new Projetos(banco, cifra);
  const conhecimento = new Conhecimento(banco, projetos);
  const pontos = new Pontos(banco, projetos, () => fila.chegou());
  const clienteDoAgente = (host: string, salaId: string) =>
    new ClienteDoAgente({ host, porta: PORTA_DO_AGENTE }, tokenDoAgente(segredo, salaId));
  const portao = criarPortao({
    sala: async (id) => {
      const conta = (await preparos.conta(id)) ?? (await salas.conta(id));
      // Lida a cada chamada: a chave trocada no cadastro vale na hora, também nas salas abertas.
      return conta && { ...conta, chave: (await projetos.chaves(conta.projetoId)).anthropic };
    },
    registrarGasto: async (id, usd) => ((await preparos.existe(id)) ? preparos : salas).registrarGasto(id, usd),
  });
  const chat = new Chat({
    pastaDeDados,
    contas: portao,
    usou: (salaId) => ciclo.usou(salaId),
    aoMudarCodigo: (salaId) => espelho.mudou(salaId),
    aoPoderMudar: (salaId) => espelho.conferir(salaId),
    aoPoderAnotar: (salaId) => anotacoes.buscar(salaId),
    aoPoderHaverPontos: (salaId) => buscaDePontos.buscar(salaId),
    pontos: {
      buscarAgora: (salaId, prazoMs) => buscaDePontos.buscarAgora(salaId, prazoMs),
      paraAgente: (salaId) => pontos.paraAgente(salaId),
    },
    // Chamado também quando a VM muda de endereço: o portão acompanha a sala junto com a conversa.
    conectar: (sala, { host }) => {
      conexoesDoPortao.manter(sala.id, { host, porta: PORTA_DO_AGENTE });
      return clienteDoAgente(host, sala.id);
    },
  });
  const anotacoes = new BuscaDeAnotacoes({ banco, conhecimento, cliente: (salaId) => chat.cliente(salaId) });
  const buscaDePontos = new BuscaDePontos({
    pontos, pastaDeDados, cliente: (salaId) => chat.cliente(salaId), aoAplicar: (salaId) => chat.avisarPontos(salaId),
  });
  const incus = new ClienteIncus(executarProcesso);
  const entregaPara = (projetoId: string, tecnologias: Tecnologia[], commit: string, comOutrasTecnologias = false) => montarEntrega(
    { conhecimento, alterados: (de, ate) => arquivosAlterados(executarProcesso, projetoId, pastaDeDados, de, ate) },
    { projetoId, tecnologias, commit, comOutrasTecnologias },
  );
  const { trocas, obterCodigo, prova } = montarPreparo({ banco, projetos, incus, pastaDeDados });
  const gerente = new GerenteIncus({
    incus,
    lerReceita: ({ id }) => projetos.receita(id),
    obterCodigo,
    usarImagem: (projetoId, usar) => trocas.usarImagem(projetoId, usar),
    segredosDeTeste: (projetoId) => projetos.segredosDeTeste(projetoId),
    verificarProntidao,
    partida: readFileSync(PARTIDA, 'utf8').trim(),
    agente: {
      empacotar: (destino) => empacotarAgente(executarProcesso, destino),
      montarAmbiente: async (salaId, projeto, receita, segredos) =>
        montarAmbienteDoAgente({ token: tokenDoAgente(segredo, salaId), projeto, receita, segredos }),
      responde: (host, salaId) => clienteDoAgente(host, salaId).responde(),
      conhecimento: async ({ id }, receita, commit) => entregaPara(id, await projetos.tecnologias(id, receita.tecnologias), commit),
    },
    aoObterCodigo: (salaId, commit) => salas.registrarCommit(salaId, commit),
    aoConhecerEndereco: (salaId, endereco) => {
      salas.ocuparEndereco(salaId, endereco);
      conexoesDoPortao.ocupar(salaId, { host: endereco.host, porta: PORTA_DO_AGENTE });
    },
    aoFicarPronta: (sala, endereco) => chat.acompanhar(sala, endereco),
  });
  const salas = new Salas({
    banco, projetos, gerente, limites: configuracao.limites, pastaDeDados,
    terminarEspelho: (id, prazoMs) => espelho.terminar(id, prazoMs),
    terminarAnotacoes: (id, prazoMs) => anotacoes.terminar(id, prazoMs),
    terminarPontos: (id, prazoMs) => buscaDePontos.terminar(id, prazoMs),
  });
  salas.aoEncerrar((id) => {
    anotacoes.esquecer(id);
    buscaDePontos.esquecer(id);
  });
  const preparos = new Preparos({
    banco, projetos, conhecimento, trocas, limites: configuracao.preparo,
    vm: new VmDoPreparo({
      incus, obterCodigo, empacotarAgente: prova.empacotarAgente, segredosDeTeste: prova.segredosDeTeste,
      token: (id) => tokenDoAgente(segredo, id),
      responde: (host, id) => clienteDoAgente(host, id).responde(),
      usarImagem: (projetoId, usar) => trocas.usarImagem(projetoId, usar),
      lerReceita: (projetoId) => projetos.receita(projetoId),
      conhecimento: async ({ id }, commit) => entregaPara(id, await projetos.tecnologias(id), commit, true),
    }),
    provar: (projeto, entrega, desistir, aoAvancar) => provar({ ...prova, aoAvancar }, projeto, entrega, desistir),
    reservarVaga: (projetoId, gravar) => salas.reservarPreparo(projetoId, gravar),
    cliente: (id, host) => clienteDoAgente(host, id),
    portao: {
      manter: (id, host) => conexoesDoPortao.manter(id, { host, porta: PORTA_DO_AGENTE }),
      parar: (id) => conexoesDoPortao.parar(id),
      fecharConta: (id) => portao.fecharConta(id),
    },
  });
  const espelho = new Espelho({
    banco, projetos, salas, gerente, pastaDeDados,
    github: {
      enviar: (envio, chave) => enviarBranch(executarEmGrupo, envio, chave, pastaDeDados),
      branchExiste: (projeto, salaId, chave) => branchExiste(executarEmGrupo, projeto, salaId, chave, pastaDeDados),
      conferirAcesso,
    },
  });
  const fila = new FilaDeIssues({
    banco, projetos, pastaDeDados,
    github: {
      criar: criarIssue, procurar: procurarIssue, conferir: conferirIssues,
      anexar: (repositorio, chave, issue, imagens) => anexarImagens(executarEmGrupo, repositorio, chave, issue, imagens),
    },
    esperarBranch: (salaId, prazoMs) => espelho.esperarEnvio(salaId, prazoMs),
    avisar: (salaId) => chat.avisarPontos(salaId),
  });
  const ciclo = new CicloDeVida({ salas, gerente, banco, prazos: configuracao.prazos, ocupada: (id) => chat.ocupada(id) });
  const conexoesDoPortao = ligarPortao({
    salas, token: (salaId) => tokenDoAgente(segredo, salaId), receber: (socket, salaId) => portao.receber(socket, salaId),
  });
  const servidor = criarServidor({
    salas, projetos, chat, usuarios, conhecimento, preparos, pontos, sessoes, verificarProntidao, lerDemonstracao, pastaPublica: PASTA_PUBLICA, pastaDeDados,
    buscarPontos: (salaId, prazoMs) => buscaDePontos.buscarAgora(salaId, prazoMs),
    usou: (salaId) => ciclo.usou(salaId), porQueNaoGuardou: (salaId) => ciclo.porQueNaoGuardou(salaId),
    // A branch antes: as issues que voltarem a andar esperam o envio dela.
    conferirPermissao: async (projetoId, conferido) => {
      await espelho.conferirPermissao(projetoId, conferido);
      await fila.conferirPermissao(projetoId);
    },
    conferirCadastro,
  });

  let pararPrazos = () => {};
  let pararTrocas = () => {};
  const pararDeRepetir = () => {
    pararPrazos();
    pararTrocas();
    anotacoes.parar();
    buscaDePontos.parar();
  };
  encerrarComSinal({ pararPrazos: pararDeRepetir, servidor, conexoes: conexoesDoPortao, portao, espelho, fila, preparos, banco });
  await escutar(servidor, porta);
  await preparos.fecharAntigos().catch(() => {}); // `iniciar` tenta de novo, e avisa
  console.log(`plataforma ouvindo na porta ${porta}`);
  if ((await projetos.listar()).length === 0) {
    console.warn('Aviso: não há nenhum projeto no banco. Cadastre o seu em Administração, na plataforma, ou com: npm run importar-projeto');
  }

  // Só depois de ocupar a porta: com outra plataforma no ar, a sala que ela está criando seria dada como falha.
  await gerente.recuperar().catch((erro: unknown) => {
    console.warn(`Aviso: não foi possível recuperar as salas existentes. ${mensagemDe(erro)}`);
  });
  // Sem esperar: apagar uma imagem leva minutos, e a sala que precisar de uma troca que parou no meio a termina antes.
  pararTrocas = trocas.iniciar();
  pararPrazos = ciclo.iniciar();
  await preparos.iniciar();
  void espelho.iniciar().then(() => fila.iniciar()); // antes das conversas, que podem trazer mudanças de quando a plataforma estava parada
  // A conversa continua na sala mesmo com a plataforma parada: busca logo o que faltou guardar.
  try {
    for (const { sala, endereco } of await salas.prontas()) chat.acompanhar(sala, endereco);
  } catch (erro) {
    console.warn(`Aviso: não foi possível retomar a conversa das salas. ${mensagemDe(erro)}`);
  }
} catch (erro) {
  console.error(mensagemDe(erro));
  process.exitCode = 1;
  await banco?.fechar(); // as conexões abertas segurariam o processo
}

async function escutar(servidor: ReturnType<typeof criarServidor>, porta: number): Promise<void> {
  servidor.listen(porta, HOST);
  try {
    await once(servidor, 'listening');
  } catch (erro) {
    if ((erro as NodeJS.ErrnoException).code !== 'EADDRINUSE') throw erro;
    throw new Error(`A porta ${porta} já está em uso.`);
  }
  // Uma conexão que não pôde ser aceita também chega como 'error'.
  servidor.on('error', (erro) => console.error('Falha no servidor:', erro));
}
