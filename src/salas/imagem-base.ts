import type { Receita } from '../receita.js';
import { USUARIO_DA_SALA, type ClienteIncus } from './incus.js';

export const SNAPSHOT_PRONTO = 'pronta';

const LIMITE_DO_AGENTE_MS = 180_000;

// Sem `machine-id`, cada clone gera o seu; com o mesmo, todos pediriam o mesmo endereço à rede.
const LIMPEZA = 'apt-get clean && truncate -s 0 /etc/machine-id && rm -f /var/lib/dbus/machine-id';

export function nomeDaImagemBase(projetoId: string): string {
  return `api-base-${projetoId}`;
}

export async function construirImagemBase(
  incus: ClienteIncus,
  projetoId: string,
  receita: Receita,
  aoAvancar: (mensagem: string) => void = () => {},
): Promise<void> {
  const nome = nomeDaImagemBase(projetoId);

  if ((await incus.listar()).some((instancia) => instancia.nome === nome)) {
    aoAvancar('removendo a imagem base anterior');
    await incus.remover(nome);
  }

  aoAvancar(`criando a VM a partir de ${receita.imagemBase}`);
  await incus.lancarVm(receita.imagemBase, nome);
  aoAvancar('aguardando o agente da VM');
  await incus.aguardarAgente(nome, LIMITE_DO_AGENTE_MS);

  aoAvancar(`criando o usuário ${USUARIO_DA_SALA.nome}`);
  await incus.executarComSucesso(nome, `useradd -m -u ${USUARIO_DA_SALA.uid} -s /bin/bash ${USUARIO_DA_SALA.nome}`);
  for (const [indice, comando] of receita.preparo.entries()) {
    aoAvancar(`executando o preparo ${indice + 1} de ${receita.preparo.length}`);
    await incus.executarComSucesso(nome, comando);
  }

  aoAvancar('limpando a VM');
  await incus.executarComSucesso(nome, LIMPEZA);
  aoAvancar('parando a VM');
  await incus.parar(nome);
  aoAvancar('criando o snapshot');
  await incus.criarSnapshot(nome, SNAPSHOT_PRONTO);
  aoAvancar('imagem base pronta');
}
