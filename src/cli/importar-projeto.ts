import { abrirBanco, type Banco } from '../banco/banco.js';
import { carregarConfiguracao } from '../config.js';
import { importarProjeto } from '../projetos/importar.js';
import { Projetos } from '../projetos/projetos.js';
import { criarCifra } from '../seguranca/cifra.js';
import { obterSegredo } from '../seguranca/segredo.js';

const CAMINHO_DO_PROJETO = 'config/projeto.json';

let banco: Banco | undefined;
try {
  const configuracao = carregarConfiguracao(process.env);
  banco = await abrirBanco(configuracao.banco);
  const projetos = new Projetos(banco, criarCifra(obterSegredo(configuracao.pastaDeDados, 'chave-mestra')));
  console.log(await importarProjeto(projetos, CAMINHO_DO_PROJETO, process.env));
} catch (erro) {
  console.error(erro instanceof Error ? erro.message : String(erro));
  process.exitCode = 1;
} finally {
  await banco?.fechar();
}
