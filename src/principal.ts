import { once } from 'node:events';
import { fileURLToPath } from 'node:url';
import { executarProcesso } from './comando.js';
import { carregarConfiguracao } from './config.js';
import { verificarProntidao } from './prontidao.js';
import { lerReceita } from './receita.js';
import { obterCodigo } from './salas/codigo.js';
import { GerenteIncus } from './salas/gerente-incus.js';
import { ClienteIncus } from './salas/incus.js';
import { criarServidor } from './servidor.js';

const CAMINHO_DO_PROJETO = 'config/projeto.json';
const PASTA_PUBLICA = fileURLToPath(new URL('../public', import.meta.url));
// Quem expõe a plataforma é o túnel, que roda na mesma máquina.
const HOST = '127.0.0.1';

const mensagemDe = (erro: unknown) => (erro instanceof Error ? erro.message : String(erro));

try {
  const configuracao = carregarConfiguracao(process.env, CAMINHO_DO_PROJETO);
  const { porta, projeto, tokenDoGitHub, pastaDeDados } = configuracao;
  const receita = lerReceita(projeto.receita);
  const gerente = new GerenteIncus({
    incus: new ClienteIncus(executarProcesso),
    projeto,
    receita,
    obterCodigo: () => obterCodigo(executarProcesso, projeto, tokenDoGitHub, pastaDeDados),
    verificarProntidao,
  });
  const servidor = criarServidor({
    configuracao,
    gerente,
    verificarProntidao,
    caminhoDeProntidao: receita.prontidao.caminho,
    statusDeProntidao: receita.prontidao.status,
    pastaPublica: PASTA_PUBLICA,
  });

  await escutar(servidor, porta);
  console.log(`plataforma ouvindo na porta ${porta}`);

  // Só depois de ocupar a porta: com outra plataforma no ar, a sala que ela está criando seria dada como falha.
  await gerente.recuperar().catch((erro: unknown) => {
    console.warn(`Aviso: não foi possível recuperar as salas existentes. ${mensagemDe(erro)}`);
  });
} catch (erro) {
  console.error(mensagemDe(erro));
  process.exitCode = 1;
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
