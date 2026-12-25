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
const FORMATO_DO_ID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/; // um uuid, como o banco o escreve
const LIMITE_DO_NOME = 100;
const MINIMO_DA_SENHA = 10;
const MAXIMO_DA_SENHA = 200;
const JA_EXISTE = '23505'; // unique_violation

/** O resumo só vai do login para `Sessoes.abrir`, que confere se a senha ainda é a mesma. Nunca em resposta nem em log. */
export interface Conferido { usuario: Usuario; resumo: string }

/** Dados que quem cadastra precisa corrigir. A mensagem pode ir para a tela, ao lado do `campo`, quando há um. */
export class ErroDeUsuario extends Error {
  constructor(mensagem: string, readonly campo?: 'nome' | 'email' | 'senha' | 'papel' | 'ativo') {
    super(mensagem);
  }
}
export class ErroDeUsuarioInexistente extends ErroDeUsuario {
  constructor() {
    super('Usuário não encontrado.');
  }
}
/** O que deixaria a pessoa, ou a plataforma, sem quem a administre. */
export class ErroDeProtecao extends ErroDeUsuario {}

export class Usuarios {
  constructor(private readonly banco: Banco, private readonly sessoes: Sessoes) {}

  async criar(d: { nome: string; email: string; senha: string; papel: Usuario['papel'] }): Promise<Usuario> {
    const email = typeof d.email === 'string' ? normalizarEmail(d.email) : '';
    if (!emailValido(email)) throw new ErroDeUsuario('Informe um e-mail válido.', 'email');
    const nome = exigirNome(d.nome);
    const papel = exigirPapel(d.papel);
    const resumo = await resumirSenhaNova(d.senha);
    try {
      const [usuario] = await this.banco.consultar<Usuario>(
        `INSERT INTO usuarios (nome, email, resumo_da_senha, papel) VALUES ($1, $2, $3, $4) RETURNING ${COLUNAS_DO_USUARIO}`,
        [nome, email, resumo, papel],
      );
      return usuario!;
    } catch (erro) {
      if ((erro as { code?: string }).code !== JA_EXISTE) throw erro;
      throw new ErroDeUsuario('Já existe um usuário com este e-mail.', 'email');
    }
  }

  /** Quem não existe gasta o mesmo tempo de uma senha errada: a demora não diz quais e-mails têm cadastro. */
  async autenticar(email: string, senha: string): Promise<Conferido | undefined> {
    const procurado = normalizarEmail(email);
    const [guardado] = emailValido(procurado)
      ? await this.banco.consultar<Usuario & { resumo: string }>(
          `SELECT ${COLUNAS_DO_USUARIO}, resumo_da_senha AS resumo FROM usuarios WHERE lower(email) = $1`, [procurado],
        )
      : [];
    if (!guardado) {
      await resumirSenha(senha);
      return undefined;
    }
    const { resumo, ...usuario } = guardado;
    return (await conferirSenha(senha, resumo)) && usuario.ativo ? { usuario, resumo } : undefined;
  }

  /**
   * Senha nova, papel novo ou desativar derruba as sessões do usuário. `autorId`: quem está alterando, que não pode
   * desativar a si mesmo nem mudar o próprio papel.
   */
  async alterar(
    id: string, d: { nome?: string; senha?: string; papel?: Usuario['papel']; ativo?: boolean }, autorId?: string,
  ): Promise<void> {
    if (!FORMATO_DO_ID.test(id)) throw new ErroDeUsuarioInexistente(); // pode vir de um endereço digitado
    const nome = d.nome === undefined ? null : exigirNome(d.nome);
    const papel = d.papel === undefined ? null : exigirPapel(d.papel);
    const ativo = d.ativo === undefined ? null : exigirAtivo(d.ativo);
    if (id === autorId && ativo === false) throw new ErroDeProtecao('Você não pode desativar a si mesmo.');
    const resumo = d.senha === undefined ? null : await resumirSenhaNova(d.senha);
    const avisar = await this.banco.transacao(async (banco) => {
      if (ativo === false || papel === 'cliente') await exigirOutroAdministrador(banco, id);
      const [alterado] = await banco.consultar<{ mudouDePapel: boolean }>(
        `UPDATE usuarios SET nome = coalesce($2, usuarios.nome), resumo_da_senha = coalesce($3, usuarios.resumo_da_senha),
           ativo = coalesce($4, usuarios.ativo), papel = coalesce($5, usuarios.papel)
         FROM (SELECT id, papel FROM usuarios WHERE id = $1 FOR UPDATE) AS antes WHERE usuarios.id = antes.id
         RETURNING usuarios.papel <> antes.papel AS "mudouDePapel"`,
        [id, nome, resumo, ativo, papel],
      );
      if (!alterado) throw new ErroDeUsuarioInexistente();
      if (alterado.mudouDePapel && id === autorId) throw new ErroDeProtecao('Você não pode mudar o próprio papel.', 'papel');
      return resumo !== null || ativo === false || alterado.mudouDePapel ? this.sessoes.derrubarDoUsuario(id, banco) : undefined;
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

/**
 * A trava faz duas alterações simultâneas contarem uma de cada vez: a segunda já não vê o administrador que a primeira
 * tirou.
 */
async function exigirOutroAdministrador(banco: Banco, id: string): Promise<void> {
  const ativos = await banco.consultar<{ id: string }>(
    `SELECT id FROM usuarios WHERE papel = 'administrador' AND ativo ORDER BY id FOR UPDATE`,
  );
  if (ativos.length === 1 && ativos[0]!.id === id) {
    throw new ErroDeProtecao('Este é o último administrador ativo. Cadastre ou reative outro antes.');
  }
}

// O que vem da tela pode ter qualquer tipo.
function exigirNome(nome: unknown): string {
  const limpo = typeof nome === 'string' ? nome.trim() : '';
  if (!limpo || limpo.length > LIMITE_DO_NOME || /[\x00-\x1f\x7f]/.test(limpo)) {
    throw new ErroDeUsuario(`Informe um nome de 1 a ${LIMITE_DO_NOME} caracteres.`, 'nome');
  }
  return limpo;
}

function exigirPapel(papel: unknown): Usuario['papel'] {
  if (papel !== 'administrador' && papel !== 'cliente') throw new ErroDeUsuario('Escolha entre cliente e administrador.', 'papel');
  return papel;
}

function exigirAtivo(ativo: unknown): boolean {
  if (typeof ativo !== 'boolean') throw new ErroDeUsuario('Informe se o usuário está ativo.', 'ativo');
  return ativo;
}

/** NFC, como no resumo: conforme o teclado, "ç" chega como um caractere ou como dois. */
function senhaValida(senha: string): boolean {
  const { length } = [...senha.normalize('NFC')];
  return length >= MINIMO_DA_SENHA && length <= MAXIMO_DA_SENHA;
}

async function resumirSenhaNova(senha: string): Promise<string> {
  if (typeof senha !== 'string' || !senhaValida(senha)) {
    throw new ErroDeUsuario(`A senha precisa ter de ${MINIMO_DA_SENHA} a ${MAXIMO_DA_SENHA} caracteres.`, 'senha');
  }
  return resumirSenha(senha);
}
