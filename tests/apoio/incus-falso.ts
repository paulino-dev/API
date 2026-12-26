import { readFileSync, writeFileSync } from 'node:fs';
import type { Executor, Gravador, Resultado } from '../../src/comando.js';
import { ClienteIncus } from '../../src/salas/incus.js';
import { sucesso } from './executor-falso.js';

export interface InstanciaFalsa { status: string; config: Record<string, string> | null; ipv4?: string; perfis?: string[]; snapshots?: string[]; placas?: Placas }
type Placas = Record<string, Record<string, string>>; // as próprias da instância, por nome; as do perfil não aparecem
type Resposta = Resultado | undefined;

// Um Incus em memória: guarda as instâncias e a configuração delas, e grava as chamadas.
// `interceptar` vê cada chamada antes; se devolver um resultado, ele vale e nada muda no estado.
export function incusFalso(interceptar: (argumentos: string[]) => Resposta | Promise<Resposta> = () => undefined) {
  const instancias = new Map<string, InstanciaFalsa>();
  const chamadas: string[][] = [];
  const placasDosSnapshots = new Map<string, Placas>();
  const enviados: { origem: string; destino: string; conteudo: string }[] = [];

  function aplicar(argumentos: string[]): Resultado {
    const [operacao, alvo = '', destino = ''] = argumentos;
    const inexistente: Resultado = { codigo: 1, saida: '', erro: 'Error: Instance not found' };
    if (operacao === 'query') {
      const { driver, total, usado } = falso.armazenamento;
      const outras: Record<string, object> = {
        '/1.0/profiles/api-sala': { devices: { eth0: { type: 'nic' }, root: { type: 'disk', path: '/', pool: 'api' } } },
        '/1.0/storage-pools/api': { driver }, '/1.0/storage-pools/api/resources': { space: { total, used: usado } },
      };
      if (outras[alvo]) return { ...sucesso, saida: JSON.stringify(outras[alvo]) };
      const [, uma, deSnapshots] = /^\/1\.0\/instances\/([^/?]+)(\/snapshots)?$/.exec(alvo) ?? [];
      if (uma) {
        const instancia = instancias.get(uma);
        if (!instancia) return inexistente;
        const { perfis = ['api-sala'], snapshots = [] } = instancia;
        const dados = deSnapshots ? snapshots.map((nome) => `/1.0/instances/${uma}/snapshots/${nome}`) : { type: 'virtual-machine', profiles: perfis };
        return { ...sucesso, saida: JSON.stringify(dados) };
      }
      const [, nome] = /^\/1\.0\/instances\/(.+)\/state$/.exec(alvo) ?? [];
      if (!nome) return { ...sucesso, saida: JSON.stringify([...instancias].map(([name, { status, config }]) => ({ name, status, config }))) };
      const { status, ipv4 } = instancias.get(nome) ?? {};
      if (!status) return inexistente;
      // Só a VM no ar diz o endereço dela.
      const network = status === 'Running' ? { enp5s0: { addresses: ipv4 ? [{ family: 'inet', address: ipv4 }] : [] } } : null;
      return { ...sucesso, saida: JSON.stringify({ network }) };
    }
    if (operacao === 'copy' || operacao === 'launch') {
      const config = Object.fromEntries(argumentos.flatMap((argumento, i) => {
        if (argumentos[i - 1] !== '--config') return [];
        const [chave = '', ...valor] = argumento.split('=');
        return [[chave, valor.join('=')]];
      }));
      if (instancias.has(destino)) return { codigo: 1, saida: '', erro: 'Error: Instance already exists' };
      const placas = structuredClone(placasDosSnapshots.get(alvo) ?? {});
      for (const [i, argumento] of argumentos.entries()) {
        const [, placa, chave, valor] = (argumentos[i - 1] === '--device' && /^(\w+),([^=]+)=(.*)$/.exec(argumento)) || [];
        if (placa) (placas[placa] ??= {})[chave!] = valor!;
      }
      instancias.set(destino, {
        status: operacao === 'copy' ? 'Stopped' : 'Running', config, ipv4: '10.77.0.23', ...(Object.keys(placas).length > 0 && { placas }),
      });
      return sucesso;
    }
    if (operacao === 'rename') {
      const instancia = instancias.get(alvo);
      if (!instancia) return inexistente;
      if (instancias.has(destino)) return { codigo: 1, saida: '', erro: 'Error: Instance already exists' };
      instancias.delete(alvo);
      instancias.set(destino, instancia);
      return sucesso;
    }
    if (operacao === 'snapshot') {
      const instancia = instancias.get(argumentos[2]!);
      (instancia ? instancia.snapshots ??= [] : []).push(argumentos[3]!);
      placasDosSnapshots.set(`${argumentos[2]}/${argumentos[3]}`, structuredClone(instancia?.placas ?? {}));
      return instancia ? sucesso : inexistente;
    }
    if (operacao === 'file') {
      const enviado = argumentos[3]!;
      const barra = enviado.indexOf('/');
      if (!instancias.has(enviado.slice(0, barra))) return inexistente;
      enviados.push({ origem: destino, destino: enviado.slice(barra), conteudo: readFileSync(destino, 'utf8') });
      return sucesso;
    }
    if (operacao === 'config' && alvo === 'device') {
      const { placas } = instancias.get(argumentos[3]!) ?? {};
      const placa = argumentos[4]!;
      if (destino !== 'remove' || !placas?.[placa]) return { codigo: 1, saida: '', erro: "Error: Device doesn't exist" };
      delete placas[placa];
      return sucesso;
    }
    const nome = operacao === 'config' ? destino : alvo;
    const instancia = instancias.get(nome);
    if (!instancia) return inexistente;
    if (operacao === 'config') {
      const [chave = '', ...valor] = argumentos[3]!.split('=');
      (instancia.config ??= {})[chave] = valor.join('=');
    }
    if (operacao === 'pause' && instancia.status !== 'Running') return { codigo: 1, saida: '', erro: 'Error: The instance is not running' };
    if (operacao === 'resume' && instancia.status !== 'Frozen') return { codigo: 1, saida: '', erro: 'Error: The instance is not frozen' };
    if (operacao === 'exec' && instancia.status !== 'Running') return { codigo: 1, saida: '', erro: "Error: VM agent isn't currently running" };
    const novoStatus = ({ pause: 'Frozen', resume: 'Running', start: 'Running', stop: 'Stopped' } as Record<string, string>)[operacao!];
    if (novoStatus) instancia.status = novoStatus;
    if (operacao === 'delete') instancias.delete(nome);
    return sucesso;
  }

  const executor: Executor = async (_programa, argumentos) => {
    chamadas.push(argumentos);
    return (await interceptar(argumentos)) ?? aplicar(argumentos);
  };
  /** O que o comando escreveria vai para o arquivo: `patch`. */
  const gravador: Gravador = async (_programa, argumentos, destino) => {
    chamadas.push(argumentos);
    const resultado = (await interceptar(argumentos)) ?? aplicar(argumentos);
    writeFileSync(destino, resultado.codigo === 0 ? falso.patch : 'pela metade', { flag: 'wx', mode: 0o600 });
    return resultado;
  };
  const falso = { cliente: new ClienteIncus(executor, gravador), instancias, chamadas, enviados, patch: 'diff --git a/x b/x\n',
    armazenamento: { driver: 'zfs', total: 1000 * 2 ** 30, usado: 0 } };
  return falso;
}
