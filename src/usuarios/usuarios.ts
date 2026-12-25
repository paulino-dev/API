import type { Banco } from '../banco/banco.js';
import { conferirSenha, resumirSenha } from '../seguranca/senha.js';
import type { Sessoes } from './sessoes.js';

export interface Usuario {
  id: string;
  nome: string;
  email: string;
  papel: 'administrador' | 'cliente';
  ativo: boolean;
}

export const COLUNAS_DO_USUARIO = 'usuarios.id, usuarios.nome, usuarios.email, usuarios.papel, usuarios.ativo';

const FORMATO_DO_EMAIL = /^[^\s@\x00-\x1f\x7f]+@[^\s@\x00-\x1f\x7f]+\.[^\s@\x00-\x1f\x7f]+$/;
export const LIMITE_DO_EMAIL = 254;
const LIMITE_DO_NOME = 100;
const MINIMO_DA_SENHA = 10;
const MAXIMO_DA_SENHA = 200;
const JA_EXISTE = '23505'; // unique_violation

/** Dados que quem cadastra precisa corrigir; a mensagem pode ir para a tela. */
export class ErroDeUsuario extends Error {}

export class Usuarios {
  constructor(private readonly banco: Banco, private readonly sessoes: Sessoes) {}

  async criar(d: { nome: string; email: string; senha: string; papel: Usuario['papel'] }): Promise<Usuario> {
    const email = normalizarEmail(d.email);
    if (!emailValido(email)) throw new ErroDeUsuario('Informe um e-mail válido.');
    const nome = exigirNome(d.nome);
    const resumo = await resumirSenhaNova(d.senha);
    try {
      const [usuario] = await this.banco.consultar<Usuario>(
        `INSERT INTO usuarios (nome, email, resumo_da_senha, papel) VALUES ($1, $2, $3, $4) RETURNING ${COLUNAS_DO_USUARIO}`,
        [nome, email, resumo, d.papel],
      );
      return usuario!;
    } catch (erro) {
      if ((erro as { code?: string }).code !== JA_EXISTE) throw erro;
      throw new ErroDeUsuario('Já existe um usuário com este e-mail.');
    }
  }

  /** Quem não existe gasta o mesmo tempo de uma senha errada: a demora não diz quais e-mails têm cadastro. */
  async autenticar(email: string, senha: string): Promise<Usuario | undefined> {
    const procurado = normalizarEmail(email);
    const [guardado] = emailValido(procurado)
      ? await this.banco.consultar<{ id: string; resumo: string }>(
          'SELECT id, resumo_da_senha AS resumo FROM usuarios WHERE lower(email) = $1', [procurado],
        )
      : [];
    if (!guardado) {
      await resumirSenha(senha);
      return undefined;
    }
    if (!(await conferirSenha(senha, guardado.resumo))) return undefined;
    // A conferência demora: a senha pode ter sido trocada, ou o usuário desativado, enquanto isso.
    const [usuario] = await this.banco.consultar<Usuario>(
      `SELECT ${COLUNAS_DO_USUARIO} FROM usuarios WHERE id = $1 AND resumo_da_senha = $2 AND ativo`,
      [guardado.id, guardado.resumo],
    );
    return usuario;
  }

  /** Senha nova, ou desativar, derruba as sessões do usuário. */
  async alterar(id: string, d: { nome?: string; senha?: string; ativo?: boolean }): Promise<void> {
    const nome = d.nome === undefined ? null : exigirNome(d.nome);
    const resumo = d.senha === undefined ? null : await resumirSenhaNova(d.senha);
    const avisar = await this.banco.transacao(async (banco) => {
      const alterados = await banco.consultar(
        `UPDATE usuarios SET nome = coalesce($2, nome), resumo_da_senha = coalesce($3, resumo_da_senha),
           ativo = coalesce($4, ativo) WHERE id = $1 RETURNING id`,
        [id, nome, resumo, d.ativo ?? null],
      );
      if (alterados.length === 0) throw new ErroDeUsuario('Usuário não encontrado.');
      return resumo !== null || d.ativo === false ? this.sessoes.derrubarDoUsuario(id, banco) : undefined;
    });
    avisar?.();
  }

  async listar(): Promise<Usuario[]> {
    return this.banco.consultar<Usuario>(`SELECT ${COLUNAS_DO_USUARIO} FROM usuarios ORDER BY lower(nome), email`);
  }
}

/** Só quando ainda não há nenhum usuário. Com algum cadastrado, as duas variáveis podem sair do `.env`. */
export async function criarPrimeiroAdministrador(
  usuarios: Usuarios,
  { email, senha }: { email?: string; senha?: string },
): Promise<void> {
  if ((await usuarios.listar()).length > 0) return;
  const motivo = 'Ainda não há nenhum usuário, e o primeiro administrador nasce de API_USUARIO e API_SENHA, no .env.';
  if (!email || !senha) throw new Error(`${motivo} Falta informar ${email ? 'API_SENHA' : 'API_USUARIO'}.`);
  if (!emailValido(normalizarEmail(email))) throw new Error(`${motivo} API_USUARIO precisa ser um e-mail válido.`);
  if (!senhaValida(senha)) {
    throw new Error(`${motivo} API_SENHA precisa ter de ${MINIMO_DA_SENHA} a ${MAXIMO_DA_SENHA} caracteres.`);
  }
  await usuarios.criar({ nome: 'Administrador', email, senha, papel: 'administrador' });
}

export function normalizarEmail(email: string): string {
  return email.trim().toLowerCase();
}

function emailValido(email: string): boolean {
  return email.length <= LIMITE_DO_EMAIL && FORMATO_DO_EMAIL.test(email);
}

function exigirNome(nome: string): string {
  const limpo = nome.trim();
  if (!limpo || limpo.length > LIMITE_DO_NOME) throw new ErroDeUsuario(`Informe um nome de 1 a ${LIMITE_DO_NOME} caracteres.`);
  return limpo;
}

/** NFC, como no resumo: conforme o teclado, "ç" chega como um caractere ou como dois. */
function senhaValida(senha: string): boolean {
  const { length } = [...senha.normalize('NFC')];
  return length >= MINIMO_DA_SENHA && length <= MAXIMO_DA_SENHA;
}

async function resumirSenhaNova(senha: string): Promise<string> {
  if (!senhaValida(senha)) {
    throw new ErroDeUsuario(`A senha precisa ter de ${MINIMO_DA_SENHA} a ${MAXIMO_DA_SENHA} caracteres.`);
  }
  return resumirSenha(senha);
}
