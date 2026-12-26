import { protegidos } from '../../agente/src/segredos.ts';
import { abrirBanco } from '../banco/banco.js';
import { executarProcesso } from '../comando.js';
import { carregarConfiguracao } from '../config.js';
import { senhasDaDemonstracao } from '../demonstracao.js';
import { Projetos } from '../projetos/projetos.js';
import { empacotarAgente } from '../salas/agente.js';
import { obterCodigo } from '../salas/codigo.js';
import { construirImagemBase } from '../salas/imagem-base.js';
import { ClienteIncus } from '../salas/incus.js';
import { criarCifra } from '../seguranca/cifra.js';
import { ocultarSegredos } from '../seguranca/ocultar.js';
import { obterSegredo } from '../seguranca/segredo.js';

const inicio = Date.now();

function tempoDecorrido(): string {
  const segundos = Math.floor((Date.now() - inicio) / 1000);
  const doisDigitos = (valor: number) => String(valor).padStart(2, '0');
  return `${doisDigitos(Math.floor(segundos / 60))}:${doisDigitos(segundos % 60)}`;
}

/** O banco fecha antes da construção, que leva vários minutos e não precisa dele. */
async function obterProjeto(id: string | undefined) {
  const { banco: url, pastaDeDados } = carregarConfiguracao(process.env);
  const banco = await abrirBanco(url);
  try {
    const projetos = new Projetos(banco, criarCifra(obterSegredo(pastaDeDados, 'chave-mestra')));
    const projeto = id === undefined ? undefined : await projetos.obter(id);
    if (projeto) {
      const [chaves, segredos] = [await projetos.chaves(projeto.id, projeto.repositorio), await projetos.segredosDeTeste(projeto.id)];
      return { projeto, receita: await projetos.receita(projeto.id), chaves, segredos, pastaDeDados };
    }
    const ids = (await projetos.listar()).map((cadastrado) => cadastrado.id);
    throw new Error([
      id === undefined ? 'Uso: npm run imagem-base -- <id>' : `Não há projeto com o id "${id}".`,
      ids.length > 0 ? `Projetos cadastrados: ${ids.join(', ')}`
        : 'Não há nenhum projeto no banco. Cadastre o seu em Administração, na plataforma, ou com: npm run importar-projeto',
    ].join('\n'));
  } finally {
    await banco.fechar();
  }
}

let aEsconder: string[] = [];
let senhas: string[] = [];
try {
  const { projeto, receita, chaves, segredos, pastaDeDados } = await obterProjeto(process.argv[2]);
  aEsconder = protegidos(segredos);
  senhas = senhasDaDemonstracao(projeto.demonstracao, receita.demonstracao);
  await construirImagemBase(
    new ClienteIncus(executarProcesso),
    projeto.id,
    receita,
    () => obterCodigo(executarProcesso, projeto, chaves.github, pastaDeDados),
    (destino) => empacotarAgente(executarProcesso, destino),
    (mensagem) => console.log(`[${tempoDecorrido()}] ${mensagem}`),
    segredos,
    senhas,
  );
} catch (erro) {
  console.error(ocultarSegredos(erro instanceof Error ? erro.message : String(erro), aEsconder, senhas));
  process.exitCode = 1;
}
