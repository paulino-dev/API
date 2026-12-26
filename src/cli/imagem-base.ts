import { readFile, stat } from 'node:fs/promises';
import { conferirMudanca, type MudancaDeTeste } from '../../agente/src/entrega.ts';
import { protegidos } from '../../agente/src/segredos.ts';
import { abrirBanco, type Banco } from '../banco/banco.js';
import { executarProcesso } from '../comando.js';
import { carregarConfiguracao } from '../config.js';
import { senhasDaDemonstracao } from '../demonstracao.js';
import { eObjeto } from '../json.js';
import { montarPreparo } from '../preparo/composicao.js';
import { provar } from '../preparo/prova.js';
import { exigirVaga } from '../preparo/vaga-do-comando.js';
import { Projetos } from '../projetos/projetos.js';
import { ClienteIncus } from '../salas/incus.js';
import { criarCifra } from '../seguranca/cifra.js';
import { ocultarSegredos } from '../seguranca/ocultar.js';
import { obterSegredo } from '../seguranca/segredo.js';

// Constrói a imagem base de um projeto, prova a receita numa VM à parte e só então troca a imagem em uso. Até a troca, as
// salas continuam abrindo com a de antes.

const USO = 'Uso: npm run imagem-base -- <id> [arquivo.json com a mudança de teste]';
const LIMITE_DA_MUDANCA = 64 * 1024;
const REPETICAO_DO_SINAL_MS = 1000; // com Ctrl+C, o terminal e o npm mandam cada um o seu
const inicio = Date.now();

function avisar(mensagem: string): void {
  const segundos = Math.floor((Date.now() - inicio) / 1000);
  const doisDigitos = (valor: number) => String(valor).padStart(2, '0');
  console.log(`[${doisDigitos(Math.floor(segundos / 60))}:${doisDigitos(segundos % 60)}] ${mensagem}`);
}

async function obterProjeto(projetos: Projetos, id: string | undefined) {
  const projeto = id === undefined ? undefined : await projetos.obter(id);
  if (projeto) return projeto;
  const ids = (await projetos.listar()).map((cadastrado) => cadastrado.id);
  throw new Error([
    id === undefined ? USO : `Não há projeto com o id "${id}".`,
    ids.length > 0 ? `Projetos cadastrados: ${ids.join(', ')}`
      : 'Não há nenhum projeto no banco. Cadastre o seu em Administração, na plataforma, ou com: npm run importar-projeto',
  ].join('\n'));
}

async function lerMudanca(arquivo: string): Promise<MudancaDeTeste> {
  let dados: unknown;
  try {
    if ((await stat(arquivo)).size <= LIMITE_DA_MUDANCA) dados = JSON.parse(await readFile(arquivo, 'utf8'));
  } catch {
    // Fica sem valor, e a mensagem abaixo diz o que se esperava.
  }
  if (!eObjeto(dados)) throw new Error(`${arquivo} precisa ser um JSON com "arquivo", "de", "para" e "pagina".`);
  const mudanca = dados as unknown as MudancaDeTeste;
  conferirMudanca(mudanca);
  return mudanca;
}

let aEsconder: string[] = [];
let senhas: string[] = [];
let banco: Banco | undefined;
const desistencia = new AbortController();
let interrompidaEm = 0;
for (const sinal of ['SIGINT', 'SIGTERM', 'SIGHUP'] as const) {
  process.on(sinal, () => {
    if (!desistencia.signal.aborted) {
      interrompidaEm = Date.now();
      avisar('interrompendo e apagando o que foi criado');
      desistencia.abort();
    } else if (sinal !== 'SIGHUP' && Date.now() - interrompidaEm > REPETICAO_DO_SINAL_MS) {
      process.exit(1); // quem insiste sai na hora: o que sobrar sai na próxima vez, ou na subida da plataforma
    }
  });
}
// Fechado o terminal, escrever nele falha, e isso não pode impedir a limpeza.
for (const fluxo of [process.stdout, process.stderr]) fluxo.on('error', () => {});
try {
  const [id, arquivoDaMudanca] = process.argv.slice(2);
  const { banco: url, pastaDeDados, limites } = carregarConfiguracao(process.env);
  const aberto = banco = await abrirBanco(url);
  const projetos = new Projetos(aberto, criarCifra(obterSegredo(pastaDeDados, 'chave-mestra')));
  const projeto = await obterProjeto(projetos, id);
  const receita = await projetos.receita(projeto.id);
  senhas = senhasDaDemonstracao(projeto.demonstracao, receita.demonstracao);
  aEsconder = protegidos(await projetos.segredosDeTeste(projeto.id));
  await projetos.chaves(projeto.id); // sem elas, é melhor parar antes de criar a VM
  const mudanca = arquivoDaMudanca === undefined ? undefined : await lerMudanca(arquivoDaMudanca);
  if (!mudanca) avisar('sem a mudança de teste, publicar e desfazer não serão provados');

  const incus = new ClienteIncus(executarProcesso);
  const { trocas, prova } = montarPreparo({ banco: aberto, projetos, incus, pastaDeDados });
  await trocas.naVez(projeto.id, async () => {
    await exigirVaga({ banco: aberto, incus, trocas, limites, projetoId: projeto.id });
    const resultado = await provar({ ...prova, aoAvancar: avisar }, projeto, { receita, mudanca }, desistencia.signal);
    if (!resultado.passou) throw new Error(`A imagem em uso não mudou. A prova parou em "${resultado.etapa}": ${resultado.motivo}`);
    if (desistencia.signal.aborted) throw new Error('Interrompida antes da troca. A imagem em uso não mudou.');
    avisar('trocando a imagem em uso');
    await trocas.trocarImagem(projeto.id, receita, resultado.versao);
  });
  avisar('imagem base pronta');
} catch (erro) {
  console.error(ocultarSegredos(erro instanceof Error ? erro.message : String(erro), aEsconder, senhas));
  process.exitCode = 1;
} finally {
  await banco?.fechar().catch(() => {});
}
if (desistencia.signal.aborted) process.exit(); // um comando que não é mais esperado seguraria o processo
