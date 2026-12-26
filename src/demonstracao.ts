import { readFileSync } from 'node:fs';
import { eObjeto } from './json.js';

/** Os usuários fictícios de toda sala e como entrar com eles. O formato é o que a captura do agente lê. */
export interface Demonstracao {
  entrar: { caminho: string; campoUsuario: string; campoSenha: string; botao: string };
  usuarios: { perfil: string; usuario: string; senha: string }[];
}

const MAXIMO_DE_USUARIOS = 100;
const LIMITE_DO_TEXTO = 1000;

// O arquivo tem senhas: as mensagens citam o campo, nunca o conteúdo.
export function lerDemonstracao(caminho: string): Demonstracao {
  let dados: unknown;
  try {
    dados = JSON.parse(readFileSync(caminho, 'utf8'));
  } catch (erro) {
    // Sem `cause`: o erro do JSON.parse traz um trecho do texto.
    const motivo = erro instanceof SyntaxError ? 'O arquivo de demonstração não é um JSON válido'
      : 'Não foi possível ler o arquivo de demonstração';
    throw new Error(`${motivo}: ${caminho}`);
  }

  return conferirDemonstracao(dados, (campo) => new Error(`Campo "${campo}" ausente ou inválido no arquivo de demonstração: ${caminho}`));
}

/** As senhas dos usuários que valem para as salas: os do arquivo do projeto ou, sem ele, os da receita. */
export function senhasDaDemonstracao(arquivo: string | undefined, daReceita?: Demonstracao): string[] {
  try {
    return (arquivo ? lerDemonstracao(arquivo) : daReceita)?.usuarios.map(({ senha }) => senha) ?? [];
  } catch (erro) {
    console.warn('Aviso: os comandos da receita ficam sem as senhas de demonstração. %s', (erro as Error).message);
    return [];
  }
}

/** `invalido`: o erro para um campo. */
export function conferirDemonstracao(dados: unknown, invalido: (campo: string) => Error): Demonstracao {
  function objeto(valor: unknown, campo: string): Record<string, unknown> {
    if (!eObjeto(valor)) throw invalido(campo);
    return valor;
  }

  function texto(valor: unknown, campo: string): string {
    if (typeof valor !== 'string' || !valor || valor.length > LIMITE_DO_TEXTO || valor.includes('\0') || !valor.isWellFormed()) {
      throw invalido(campo);
    }
    return valor;
  }

  const raiz = objeto(dados, 'entrar');
  const entrar = objeto(raiz.entrar, 'entrar');
  const destino = texto(entrar.caminho, 'entrar.caminho');
  if (!eDaAplicacao(destino)) throw invalido('entrar.caminho');
  const { usuarios } = raiz;
  if (!Array.isArray(usuarios) || usuarios.length === 0 || usuarios.length > MAXIMO_DE_USUARIOS) throw invalido('usuarios');

  return {
    entrar: {
      caminho: destino,
      campoUsuario: texto(entrar.campoUsuario, 'entrar.campoUsuario'),
      campoSenha: texto(entrar.campoSenha, 'entrar.campoSenha'),
      botao: texto(entrar.botao, 'entrar.botao'),
    },
    usuarios: usuarios.map((item, i) => {
      const usuario = objeto(item, `usuarios[${i}]`);
      return {
        perfil: texto(usuario.perfil, `usuarios[${i}].perfil`),
        usuario: texto(usuario.usuario, `usuarios[${i}].usuario`),
        senha: texto(usuario.senha, `usuarios[${i}].senha`),
      };
    }),
  };
}

/** Como o navegador o entende: ele lê `\` como `/`, tira as tabulações e resolve os `..`. A plataforma fica no mesmo endereço. */
function eDaAplicacao(caminho: string): boolean {
  const base = 'http://sala.invalid';
  try {
    const { origin, pathname } = new URL(caminho, base);
    return caminho.startsWith('/') && origin === base && !/^\/+_plataforma(\/|$)/i.test(decodeURIComponent(pathname));
  } catch {
    return false;
  }
}
