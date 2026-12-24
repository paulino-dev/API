import { readFileSync } from 'node:fs';
import type { Executor, Resultado } from '../../src/comando.js';
import { ClienteIncus } from '../../src/salas/incus.js';
import { sucesso } from './executor-falso.js';

export interface InstanciaFalsa { status: string; config: Record<string, string> | null; ipv4?: string }
type Resposta = Resultado | undefined;

// Um Incus em memória: guarda as instâncias e a configuração delas, e grava as chamadas.
// `interceptar` vê cada chamada antes; se devolver um resultado, ele vale e nada muda no estado.
export function incusFalso(interceptar: (argumentos: string[]) => Resposta | Promise<Resposta> = () => undefined) {
  const instancias = new Map<string, InstanciaFalsa>();
  const chamadas: string[][] = [];
  const enviados: { origem: string; destino: string; conteudo: string }[] = [];

  function aplicar(argumentos: string[]): Resultado {
    const [operacao, alvo = '', destino = ''] = argumentos;
    const inexistente: Resultado = { codigo: 1, saida: '', erro: 'Error: Instance not found' };
    if (operacao === 'list') {
      const lista = [...instancias].map(([name, { status, config, ipv4 }]) => ({
        name,
        status,
        config,
        state: { network: { enp5s0: { addresses: ipv4 ? [{ family: 'inet', address: ipv4 }] : [] } } },
      }));
      return { codigo: 0, saida: JSON.stringify(lista), erro: '' };
    }
    if (operacao === 'copy') {
      instancias.set(destino, { status: 'Stopped', config: {}, ipv4: '10.77.0.23' });
      return sucesso;
    }
    if (operacao === 'file') {
      const enviado = argumentos[3]!;
      const barra = enviado.indexOf('/');
      if (!instancias.has(enviado.slice(0, barra))) return inexistente;
      enviados.push({ origem: destino, destino: enviado.slice(barra), conteudo: readFileSync(destino, 'utf8') });
      return sucesso;
    }
    const nome = operacao === 'config' ? destino : alvo;
    const instancia = instancias.get(nome);
    if (!instancia) return inexistente;
    if (operacao === 'config') {
      const [chave = '', ...valor] = argumentos[3]!.split('=');
      (instancia.config ??= {})[chave] = valor.join('=');
    }
    if (operacao === 'delete') instancias.delete(nome);
    return sucesso;
  }

  const executor: Executor = async (_programa, argumentos) => {
    chamadas.push(argumentos);
    return (await interceptar(argumentos)) ?? aplicar(argumentos);
  };
  return { cliente: new ClienteIncus(executor), instancias, chamadas, enviados };
}
