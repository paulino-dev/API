import { executarProcesso } from '../comando.js';
import { carregarConfiguracao } from '../config.js';
import { lerReceita } from '../receita.js';
import { empacotarAgente } from '../salas/agente.js';
import { obterCodigo } from '../salas/codigo.js';
import { construirImagemBase } from '../salas/imagem-base.js';
import { ClienteIncus } from '../salas/incus.js';

const CAMINHO_DO_PROJETO = 'config/projeto.json';

const inicio = Date.now();

function tempoDecorrido(): string {
  const segundos = Math.floor((Date.now() - inicio) / 1000);
  const doisDigitos = (valor: number) => String(valor).padStart(2, '0');
  return `${doisDigitos(Math.floor(segundos / 60))}:${doisDigitos(segundos % 60)}`;
}

try {
  const { projeto, tokenDoGitHub, pastaDeDados } = carregarConfiguracao(process.env, CAMINHO_DO_PROJETO);
  await construirImagemBase(
    new ClienteIncus(executarProcesso),
    projeto.id,
    lerReceita(projeto.receita),
    () => obterCodigo(executarProcesso, projeto, tokenDoGitHub, pastaDeDados),
    (destino) => empacotarAgente(executarProcesso, destino),
    (mensagem) => console.log(`[${tempoDecorrido()}] ${mensagem}`),
  );
} catch (erro) {
  console.error(erro instanceof Error ? erro.message : String(erro));
  process.exitCode = 1;
}
