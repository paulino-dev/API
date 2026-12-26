import { readdirSync, realpathSync, statSync } from 'node:fs';
import { join, posix, sep } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import type { Tecnologia } from '../../agente/src/protocolo.ts';
import { senhaRepetida } from '../../agente/src/receita.ts';
import { formasDe } from '../../agente/src/segredos.ts';
import type { Banco } from '../banco/banco.js';
import { lerDemonstracao, type Demonstracao } from '../demonstracao.js';
import type { Permissao } from '../github/acesso.js';
import type { PermissaoDeIssues } from '../github/issues.js';
import { modeloTemPreco } from '../portao/precos.js';
import { lerReceita, type Receita } from '../receita.js';
import type { Cifra } from '../seguranca/cifra.js';
import { eTetoValido, TETO_INVALIDO } from '../teto.js';
import type { Usuario } from '../usuarios/usuarios.js';
import { chavesTrocadas, type ACadastrar, type ChavesInformadas } from './conferencia.js';
import { ErroDeProjeto } from './erro.js';
import {
  abrirProtegidos, abrirSegredos, mudarSegredos, nomesDosSegredos, recusarChaves, tentarDecifrar, type SegredosGuardados,
} from './segredos-de-teste.js';

export { ErroDeProjeto };

export interface Projeto {
  id: string;
  nome: string;
  repositorio: string;
  branch: string;
  receita?: string;                   // o arquivo; sem ele, só a que um preparo escrever
  modelo: string;
  tetoPorSalaUsd: number;
  tetoDoPreparoUsd?: number;          // sem ele, vale o da configuração
  dadosFicticios?: string;            // caminho do .sql aplicado em toda sala nova
  demonstracao?: string;              // caminho do demonstracao.json
  ativo: boolean;
}

/** De cada chave, só o final, como "…ab12": o bastante para saber qual está cadastrada. */
export interface ProjetoParaAdmin extends Projeto {
  chaves: { github?: string; anthropic?: string };
  permissaoDoGithub?: Permissao;      // falta até a chave ser conferida
  permissaoDeIssues?: PermissaoDeIssues; // também
  repositorioPublico?: boolean;       // falta se não se sabe
  segredosDeTeste: string[];          // só os nomes
}

/** De onde vem a receita que as salas usam, e se ela muda algum arquivo do código. */
export interface ReceitaEmUso { origem: 'preparo' | 'arquivo'; comAjuste: boolean }

export interface DadosDoProjeto extends Omit<Projeto, 'ativo' | 'dadosFicticios' | 'demonstracao' | 'tetoDoPreparoUsd'> {
  ativo?: boolean;                    // ao criar, verdadeiro
  dadosFicticios?: string | null;     // ao alterar, `null` ou vazio retira
  demonstracao?: string | null;
  tetoDoPreparoUsd?: number | null;   // `null` volta ao da configuração
  github?: string;                    // chave vazia conta como omitida: nunca apaga a que existe
  anthropic?: string;
  segredosDeTeste?: Record<string, string | null>; // só os que mudam: vazio mantém o valor, e `null` tira o segredo
}

type Linha = Omit<Projeto, 'receita' | 'dadosFicticios' | 'demonstracao' | 'tetoPorSalaUsd' | 'tetoDoPreparoUsd'> & {
  receita: string | null;
  dadosFicticios: string | null;
  demonstracao: string | null;
  tetoPorSalaUsd: string;             // o `pg` devolve numeric como texto
  tetoDoPreparoUsd: string | null;
};
type ReceitaAprendida = { aprendida: unknown; demonstracaoAprendida: string | null };
type LinhaComChaves = Linha & SegredosGuardados & {
  github: string | null; anthropic: string | null; permissao: Permissao | null; issues: PermissaoDeIssues | null; publico: boolean | null;
};

const COLUNAS = `projetos.id, projetos.nome, projetos.repositorio, projetos.branch, projetos.receita, projetos.modelo,
  projetos.teto_por_sala_usd AS "tetoPorSalaUsd", projetos.teto_do_preparo_usd AS "tetoDoPreparoUsd", projetos.dados_ficticios AS "dadosFicticios", projetos.demonstracao,
  projetos.ativo`;
const COLUNAS_DAS_CHAVES = `projetos.chave_do_github AS github, projetos.chave_da_anthropic AS anthropic,
  projetos.permissao_do_github AS permissao, projetos.permissao_de_issues AS issues, projetos.repositorio_publico AS publico, projetos.segredos_de_teste AS segredos, projetos.segredos_antigos AS antigos`;
const ORDEM = 'ORDER BY lower(projetos.nome), projetos.id';

const OBRIGATORIOS = ['id', 'nome', 'repositorio', 'branch', 'modelo', 'tetoPorSalaUsd'] as const;
const FORMATO_DO_ID = /^[a-z0-9-]{1,20}$/; // entra no nome da instância Incus
const LIMITE_DO_NOME = 100;
const LIMITE_DA_BRANCH = 200;
// Só o GitHub, e com https: o token do projeto é enviado a este endereço.
const FORMATO_DO_REPOSITORIO = /^https:\/\/github\.com\/[A-Za-z0-9][\w-]*\/(?!\.{1,2}$)[\w.-]+$/;
// O que o git recusa num nome de branch (git-check-ref-format), e o `-` inicial, que ele leria como opção.
const BRANCH_INVALIDA = /^[-/]|^@$|[\x00-\x20\x7f~^:?*[\\]|\.\.|@\{|\/\/|(^|\/)\.|\.lock(\/|$)|[/.]$/;
const FORMATO_DA_CHAVE = /^[\x21-\x7e]+$/; // vai num cabeçalho HTTP
const FINAL_DA_CHAVE = 4;
const MINIMO_PARA_MOSTRAR_O_FINAL = 16; // no máximo um quarto da chave aparece
const JA_EXISTE = '23505'; // unique_violation
const SEM_ESTE_USUARIO = ['23503', '22P02', '22021']; // foreign_key_violation, ou um id que nem é um uuid

export class Projetos {
  private readonly ajustes = new Map<string, { versao: string; tem: boolean }>(); // por arquivo de receita

  /** `raiz` é a pasta de onde partem os caminhos da receita e dos arquivos de cada projeto. */
  constructor(private readonly banco: Banco, private readonly cifra: Cifra, private readonly raiz = '.') {}

  /**
   * O que perguntar ao GitHub e à Anthropic antes de salvar, com as chaves para isso. Lança pelo que já se vê que está
   * errado. `id`: o do projeto que vai ser alterado.
   */
  async aConferir(d: Partial<DadosDoProjeto>, id?: string): Promise<[ACadastrar, ChavesInformadas]> {
    const novos = id === undefined ? this.conferirNovo(d) : this.conferir(d);
    const atual = id === undefined ? undefined : await this.ler(id);
    if (id !== undefined && !atual) throw naoEncontrado();
    if (atual) exigirChaveDoNovo(novos, atual);
    this.mudarOsSegredos(d, atual);
    const { repositorio = atual!.repositorio, branch = atual!.branch } = novos;
    const chaves = { github: lerChave(d.github, 'github'), anthropic: lerChave(d.anthropic, 'anthropic') };
    const mudou: ACadastrar['mudou'] = [];
    if (!atual || !mesmoRepositorio(repositorio, atual.repositorio)) mudou.push('repositorio');
    if (!atual || branch !== atual.branch) mudou.push('branch');
    if (chaves.github !== undefined) mudou.push('github');
    if (chaves.anthropic !== undefined) mudou.push('anthropic');
    // Com a chave mestra perdida, só não dá para conferir.
    if (mudou.includes('branch') && atual?.github) chaves.github ??= tentarDecifrar(this.cifra, atual.github);
    return [{ repositorio, branch, mudou }, chaves];
  }

  async criar(d: DadosDoProjeto): Promise<Projeto> {
    const valores = { ...this.conferirNovo(d), ...this.mudarOsSegredos(d).valores };
    this.conferirComAReceita(valores.receita, valores.dados_ficticios);
    const colunas = Object.keys(valores);
    try {
      const [linha] = await this.banco.consultar<Linha>(
        `INSERT INTO projetos (${colunas.join(', ')}) VALUES (${colunas.map((_, i) => `$${i + 1}`).join(', ')})
         RETURNING ${COLUNAS}`,
        Object.values(valores),
      );
      return paraProjeto(linha!);
    } catch (erro) {
      if ((erro as { code?: string }).code !== JA_EXISTE) throw erro;
      throw new ErroDeProjeto(`Já existe um projeto com o id "${valores.id}".`, 'id');
    }
  }

  /**
   * Só o que foi informado é conferido: um arquivo que sumiu não impede, por exemplo, desativar o projeto. `avisos`: o que
   * quem salvou precisa saber.
   */
  async alterar(id: string, d: Partial<DadosDoProjeto>): Promise<Projeto & { avisos?: string[] }> {
    if (d.id !== undefined && d.id !== id) {
      throw new ErroDeProjeto('O id não pode mudar: ele faz parte do nome das salas e da imagem base.', 'id');
    }
    const conferidos = this.conferir(d);
    const outroAcesso = conferidos.chave_do_github !== undefined || conferidos.repositorio !== undefined;
    return this.banco.transacao(async (banco) => {
      // A trava mantém a receita e os dados fícticios coerentes entre duas alterações ao mesmo tempo.
      const atual = await this.ler(id, banco, 'FOR UPDATE');
      if (!atual) throw naoEncontrado();
      const segredos = this.mudarOsSegredos(d, atual);
      const valores = {
        ...conferidos,
        ...(outroAcesso && { permissao_do_github: null, permissao_de_issues: null, repositorio_publico: null }), // o que se sabia era do acesso anterior
        ...segredos.valores,
      };
      const colunas = Object.keys(valores);
      if (colunas.length === 0) return paraProjeto(atual);
      exigirChaveDoNovo(valores, atual);
      if (valores.receita !== undefined || valores.dados_ficticios) {
        const { dados_ficticios: dadosFicticios = atual.dadosFicticios } = valores;
        this.conferirComAReceita(valores.receita ?? atual.receita, dadosFicticios, (await this.lerAprendida(id, banco))?.aprendida);
      }
      const [linha] = await banco.consultar<Linha>(
        `UPDATE projetos SET ${colunas.map((coluna, i) => `${coluna} = $${i + 2}`).join(', ')}
         WHERE id = $1 RETURNING ${COLUNAS}`,
        [id, ...Object.values(valores)],
      );
      return { ...paraProjeto(linha!), ...(segredos.avisos.length > 0 && { avisos: segredos.avisos }) };
    });
  }

  async obter(id: string, banco = this.banco): Promise<Projeto | undefined> {
    const linha = await this.ler(id, banco);
    return linha && paraProjeto(linha);
  }

  async listar(): Promise<ProjetoParaAdmin[]> {
    const linhas = await this.banco.consultar<LinhaComChaves>(
      `SELECT ${COLUNAS}, ${COLUNAS_DAS_CHAVES} FROM projetos ${ORDEM}`,
    );
    return linhas.map(({ github, anthropic, permissao, issues, publico, segredos, antigos: _, ...linha }) => ({
      ...paraProjeto(linha),
      ...(permissao !== null && { permissaoDoGithub: permissao }),
      ...(issues !== null && { permissaoDeIssues: issues }),
      ...(publico !== null && { repositorioPublico: publico }),
      chaves: {
        ...(github !== null && { github: this.finalDaChave(github) }),
        ...(anthropic !== null && { anthropic: this.finalDaChave(anthropic) }),
      },
      segredosDeTeste: nomesDosSegredos(segredos),
    }));
  }

  /** As que podem ser escolhidas no cadastro. O conteúdo só é conferido ao gravar. */
  receitas(): string[] {
    try {
      return readdirSync(join(this.raiz, 'receitas')).filter((nome) => nome.endsWith('.json')).sort().map((nome) => `receitas/${nome}`);
    } catch {
      return []; // sem a pasta, o cadastro diz o que falta
    }
  }

  /**
   * Só para obter o código e para o portão da LLM. Nunca em resposta, log ou argumento de processo. `repositorio`: aonde
   * a do GitHub vai ser enviada; se o cadastro já for de outro, lança.
   */
  async chaves(id: string, repositorio?: string): Promise<{ github: string; anthropic: string }> {
    const linha = await this.ler(id);
    if (!linha) throw naoEncontrado();
    if (repositorio !== undefined && !mesmoRepositorio(repositorio, linha.repositorio)) {
      throw new ErroDeProjeto(`O repositório do projeto "${id}" mudou enquanto o código era obtido. Tente de novo.`);
    }
    const { github, anthropic } = linha;
    if (github === null || anthropic === null) {
      const faltam = [github === null && 'a chave do GitHub', anthropic === null && 'a chave da Anthropic'].filter(Boolean);
      throw new ErroDeProjeto(`Falta cadastrar no projeto "${id}": ${faltam.join(' e ')}.`);
    }
    return { github: this.cifra.decifrar(github), anthropic: this.cifra.decifrar(anthropic) };
  }

  /** Por nome, para a sala e a imagem base. Nunca em resposta, log ou argumento de processo. */
  async segredosDeTeste(id: string): Promise<Record<string, string>> {
    const linha = await this.ler(id);
    if (!linha) throw naoEncontrado();
    return abrirSegredos(id, linha.segredos, this.cifra);
  }

  /** Só para enviar as salas: lidos de uma vez, a chave é a deste repositório. `segredos`: os valores que não podem ir. */
  async acessoAoGithub(id: string): Promise<{ projeto: Projeto; chave: string; segredos: string[] }> {
    const linha = await this.ler(id);
    if (!linha) throw naoEncontrado();
    if (linha.github === null) throw new ErroDeProjeto(`Falta cadastrar no projeto "${id}": a chave do GitHub.`);
    return { projeto: paraProjeto(linha), chave: this.cifra.decifrar(linha.github), segredos: this.protegidosDe(linha) };
  }

  /** O projeto e tudo dele que não pode aparecer num texto, para conferir o que vem de fora. Nunca em resposta ou log. */
  async comSegredos(id: string, banco = this.banco): Promise<{ projeto: Projeto; segredos: string[] }> {
    const linha = await this.ler(id, banco);
    if (!linha) throw naoEncontrado();
    const chaves = [['do GitHub', linha.github], ['da Anthropic', linha.anthropic]].flatMap(([qual, cifrada]) => {
      try {
        return cifrada ? [this.cifra.decifrar(cifrada)] : [];
      } catch {
        // Com a chave mestra perdida, ninguém mais a lê: não é motivo para parar.
        console.warn(`Aviso: a chave ${qual} do projeto "${id}" não pôde ser decifrada: os textos dele não são comparados com ela.`);
        return [];
      }
    });
    return { projeto: paraProjeto(linha), segredos: [...chaves, ...this.protegidosDe(linha)] };
  }

  private protegidosDe(linha: LinhaComChaves): string[] {
    return abrirProtegidos(linha.id, linha, this.cifra);
  }

  /** Os valores por coluna. Confere também se algum segredo é uma chave do projeto, mesmo que só ela mude. */
  private mudarOsSegredos(d: Partial<DadosDoProjeto>, atual?: LinhaComChaves) {
    const guardados = { segredos: atual?.segredos ?? {}, antigos: atual?.antigos ?? [] };
    const mudancas = d.segredosDeTeste;
    const { segredos, antigos, avisos } = mudancas === undefined ? { ...guardados, avisos: [] } : mudarSegredos(guardados, mudancas, this.cifra);
    const informadas = { github: lerChave(d.github, 'github'), anthropic: lerChave(d.anthropic, 'anthropic') };
    if (mudancas !== undefined || informadas.github !== undefined || informadas.anthropic !== undefined) {
      const guardada = (cifrada?: string | null) => (cifrada ? tentarDecifrar(this.cifra, cifrada) : undefined);
      const chaves = { github: informadas.github ?? guardada(atual?.github), anthropic: informadas.anthropic ?? guardada(atual?.anthropic) };
      recusarChaves({ segredos, antigos }, mudancas ?? {}, chaves, this.cifra);
    }
    const valores = mudancas === undefined ? {} : { segredos_de_teste: JSON.stringify(segredos), segredos_antigos: JSON.stringify(antigos) };
    return { valores, avisos };
  }

  /** A que vale para as salas e a imagem base: a que um preparo escreveu ou, sem ela, a do arquivo. Tem senhas de demonstração. */
  async receita(id: string, banco = this.banco): Promise<Receita> {
    const linha = await this.lerAprendida(id, banco);
    if (!linha) throw naoEncontrado();
    if (linha.aprendida === null) {
      if (linha.receita === null) throw new ErroDeProjeto(`O projeto "${id}" ainda não foi preparado.`);
      return this.lerReceita(linha.receita);
    }
    const demonstracao = this.abrirDemonstracao(id, linha.demonstracaoAprendida);
    return { ...lerReceita({ dados: linha.aprendida }), ...(demonstracao && { demonstracao }) };
  }

  /** Por projeto; falta no que ainda não tem nenhuma. */
  async receitasEmUso(): Promise<Map<string, ReceitaEmUso>> {
    const linhas = await this.banco.consultar<{ id: string; receita: string | null; aprendida: boolean; comAjuste: boolean }>(
      `SELECT id, receita, receita_aprendida IS NOT NULL AS aprendida, coalesce(receita_aprendida ->> 'ajuste', '') <> '' AS "comAjuste"
       FROM projetos WHERE receita IS NOT NULL OR receita_aprendida IS NOT NULL`,
    );
    return new Map(linhas.map(({ id, receita, aprendida, comAjuste }) => [
      id, aprendida ? { origem: 'preparo', comAjuste } : { origem: 'arquivo', comAjuste: this.temAjuste(receita!) },
    ]));
  }

  /** A lista dos projetos pergunta a cada poucos segundos: o arquivo só é lido de novo quando muda. */
  private temAjuste(arquivo: string): boolean {
    let versao: string | undefined;
    try {
      const { mtimeMs, ctimeMs, size, ino } = statSync(join(this.raiz, arquivo));
      versao = [mtimeMs, ctimeMs, size, ino].join();
      const lido = this.ajustes.get(arquivo);
      if (lido?.versao === versao) return lido.tem;
      const tem = Boolean(this.lerReceita(arquivo).ajuste);
      this.ajustes.set(arquivo, { versao, tem });
      return tem;
    } catch {
      if (versao) this.ajustes.set(arquivo, { versao, tem: false });
      return false; // quem abre a sala diz o que há de errado no arquivo
    }
  }

  /** A versão da imagem base em uso: `null` na que é de antes de haver versões, e `undefined` se o projeto não existe. */
  async imagemEmUso(id: string): Promise<string | null | undefined> {
    const [linha] = await this.banco.consultar<{ imagem: string | null }>('SELECT imagem FROM projetos WHERE id = $1', [id]);
    return linha?.imagem;
  }

  /** `receita`: a que valia quando a imagem começou a ser construída. Lança se já não for ela. */
  async guardarImagem(id: string, receita: Receita, imagem: string): Promise<void> {
    await this.banco.transacao(async (banco) => {
      if (!(await this.ler(id, banco, 'FOR UPDATE'))) throw naoEncontrado();
      if (!isDeepStrictEqual(await this.receita(id, banco), receita)) {
        throw new ErroDeProjeto('A receita do projeto mudou enquanto a imagem era construída. Construa-a de novo.');
      }
      // A receita é a mesma: o preparo que a escreveu continua sendo o da imagem em uso.
      await banco.consultar('UPDATE preparos SET imagem = $2 WHERE projeto_id = $1 AND imagem = (SELECT imagem FROM projetos WHERE id = $1)', [id, imagem]);
      await banco.consultar('UPDATE projetos SET imagem = $2 WHERE id = $1', [id, imagem]);
    });
  }

  /** Lança pelo mesmo que `guardarReceita`, sem guardar. */
  async conferirReceita(id: string, dados: unknown): Promise<void> {
    await this.exigirReceitaSemSegredos(id, dados, this.banco);
  }

  /** `dados`: o que o preparo escreveu. É conferido aqui, e nada do que é secreto no projeto pode estar nele. `imagem`: a versão da construída com ela. */
  async guardarReceita(id: string, dados: unknown, imagem?: string): Promise<void> {
    await this.banco.transacao(async (banco) => {
      if (!(await this.ler(id, banco, 'FOR UPDATE'))) throw naoEncontrado();
      const { demonstracao, ...receita } = await this.exigirReceitaSemSegredos(id, dados, banco);
      await banco.consultar(
        'UPDATE projetos SET receita_aprendida = $2, demonstracao_aprendida = $3, imagem = coalesce($4, imagem) WHERE id = $1',
        [id, JSON.stringify(receita), demonstracao ? this.cifra.cifrar(JSON.stringify(demonstracao)) : null, imagem ?? null],
      );
    });
  }

  private async exigirReceitaSemSegredos(id: string, dados: unknown, banco: Banco): Promise<Receita> {
    let lida: Receita;
    try {
      lida = lerReceita({ dados });
    } catch (erro) {
      throw new ErroDeProjeto((erro as Error).message, 'receita');
    }
    const { projeto, segredos } = await this.comSegredos(id, banco);
    const repetida = senhaRepetida(lida) ?? this.senhaDoArquivoRepetida(projeto, lida);
    if (repetida) throw new ErroDeProjeto(repetida, 'receita');
    const textos = JSON.stringify(lida);
    // No JSON, as aspas e as barras de um segredo aparecem com escape: é uma das formas dele.
    if (segredos.some((segredo) => formasDe(segredo).some((forma) => textos.includes(forma)))) {
      throw new ErroDeProjeto('A receita tem uma chave ou um segredo de teste do projeto, que não podem ficar nela.', 'receita');
    }
    conferirDadosFicticios(projeto, lida);
    return lida;
  }

  /** As dos usuários que o administrador cadastrou em arquivo, que também não podem estar nos comandos. */
  private senhaDoArquivoRepetida({ demonstracao: arquivo }: Projeto, receita: Receita): string | undefined {
    if (!arquivo) return undefined;
    let demonstracao: Demonstracao;
    try {
      demonstracao = lerDemonstracao(join(this.raiz, arquivo));
    } catch {
      return undefined; // quem monta a sala já avisa que o arquivo não serve
    }
    return senhaRepetida({ ...receita, demonstracao });
  }

  /** As do projeto. As que a receita informar tomam o lugar das guardadas. */
  async tecnologias(id: string, daReceita?: Tecnologia[]): Promise<Tecnologia[]> {
    const [linha] = await this.banco.consultar<{ tecnologias: Tecnologia[] | null }>(
      daReceita ? 'UPDATE projetos SET tecnologias = $2 WHERE id = $1 RETURNING tecnologias' : 'SELECT tecnologias FROM projetos WHERE id = $1',
      [id, ...(daReceita ? [JSON.stringify(daReceita)] : [])],
    );
    return linha?.tecnologias ?? [];
  }

  /** Guarda o que `perguntar` responder. Sem `agora`, não há o que conferir, ou a chave foi trocada nesse meio-tempo. */
  async conferirPermissao(
    id: string, perguntar: (repositorio: string, chave: string) => Promise<Permissao>,
  ): Promise<{ antes?: Permissao; agora?: Permissao }> {
    const linha = await this.ler(id);
    if (!linha || linha.github === null) return {};
    const resposta = await perguntar(linha.repositorio, this.cifra.decifrar(linha.github));
    // Cifrada de novo, até a mesma chave fica diferente. Sem resposta do GitHub, vale o que já se sabia.
    const [gravada] = await this.banco.consultar<{ permissao: Permissao }>(
      `UPDATE projetos SET permissao_do_github = CASE WHEN $2 = 'desconhecida' THEN coalesce(permissao_do_github, $2) ELSE $2 END
       WHERE id = $1 AND repositorio = $3 AND chave_do_github = $4 RETURNING permissao_do_github AS permissao`,
      [id, resposta, linha.repositorio, linha.github],
    );
    return { ...(linha.permissao !== null && { antes: linha.permissao }), ...(gravada && { agora: gravada.permissao }) };
  }

  /** Como `conferirPermissao`, para as issues. */
  async conferirIssues(
    id: string, perguntar: (repositorio: string, chave: string) => Promise<{ permissao: PermissaoDeIssues; publico?: boolean }>,
  ): Promise<void> {
    const linha = await this.ler(id);
    if (!linha || linha.github === null) return;
    const { permissao, publico } = await perguntar(linha.repositorio, this.cifra.decifrar(linha.github));
    await this.banco.consultar(
      `UPDATE projetos SET permissao_de_issues = CASE WHEN $2 = 'desconhecida' THEN coalesce(permissao_de_issues, $2) ELSE $2 END,
         repositorio_publico = coalesce($3, repositorio_publico)
       WHERE id = $1 AND repositorio = $4 AND chave_do_github = $5`,
      [id, permissao, publico ?? null, linha.repositorio, linha.github],
    );
  }

  async vincular(id: string, usuarioId: string): Promise<void> {
    if (!(await this.ler(id))) throw naoEncontrado();
    try {
      await this.banco.consultar(
        'INSERT INTO clientes_do_projeto (projeto_id, usuario_id) VALUES ($1, $2) ON CONFLICT DO NOTHING', [id, usuarioId],
      );
    } catch (erro) {
      if (!SEM_ESTE_USUARIO.includes((erro as { code?: string }).code ?? '')) throw erro;
      throw new ErroDeProjeto('Usuário não encontrado.');
    }
  }

  async desvincular(id: string, usuarioId: string): Promise<void> {
    // Comparado como texto, um id que nem é um uuid só não encontra ninguém.
    await this.banco.consultar(
      'DELETE FROM clientes_do_projeto WHERE projeto_id = $1 AND usuario_id::text = $2', [id, usuarioId],
    );
  }

  /** Os projetos de cada cliente, pelo id dele. */
  async porCliente(): Promise<Map<string, string[]>> {
    const linhas = await this.banco.consultar<{ usuarioId: string; projetos: string[] }>(
      `SELECT usuario_id AS "usuarioId", array_agg(projeto_id ORDER BY projeto_id) AS projetos FROM clientes_do_projeto GROUP BY usuario_id`,
    );
    return new Map(linhas.map(({ usuarioId, projetos }) => [usuarioId, projetos]));
  }

  /** Os ativos que a pessoa pode abrir: o administrador, todos; o cliente, só os dele. */
  async doUsuario(usuario: Usuario): Promise<Projeto[]> {
    const linhas = await this.banco.consultar<Linha>(
      `SELECT ${COLUNAS} FROM projetos WHERE ativo AND ($1 OR EXISTS (
         SELECT 1 FROM clientes_do_projeto WHERE projeto_id = projetos.id AND usuario_id = $2)) ${ORDEM}`,
      [usuario.papel === 'administrador', usuario.id],
    );
    return linhas.map(paraProjeto);
  }

  private async ler(id: string, banco = this.banco, trava = ''): Promise<LinhaComChaves | undefined> {
    if (!FORMATO_DO_ID.test(id)) return undefined; // pode vir de um endereço digitado, com o que o banco recusaria
    const [linha] = await banco.consultar<LinhaComChaves>(
      `SELECT ${COLUNAS}, ${COLUNAS_DAS_CHAVES} FROM projetos WHERE id = $1 ${trava}`, [id],
    );
    return linha;
  }

  private conferirNovo(d: Partial<DadosDoProjeto>) {
    for (const campo of OBRIGATORIOS) if (d[campo] === undefined) throw new ErroDeProjeto('Preencha este campo.', campo);
    return { id: exigirId(d.id), ...this.conferir(d) };
  }

  /** Do que foi informado, menos o id e os segredos de teste, os valores por coluna. O que vem da tela pode ter qualquer tipo. */
  private conferir(d: Partial<DadosDoProjeto>) {
    exigirChavesNoLugar(d);
    const github = this.cifrarChave(d.github, 'github');
    const anthropic = this.cifrarChave(d.anthropic, 'anthropic');
    return {
      ...(d.nome !== undefined && { nome: exigirNome(d.nome) }),
      ...(d.repositorio !== undefined && { repositorio: exigirRepositorio(d.repositorio) }),
      ...(d.branch !== undefined && { branch: exigirBranch(d.branch) }),
      ...(d.receita !== undefined && { receita: this.exigirReceita(d.receita) }),
      ...(d.modelo !== undefined && { modelo: exigirModelo(d.modelo) }),
      ...(d.tetoPorSalaUsd !== undefined && { teto_por_sala_usd: exigirTeto(d.tetoPorSalaUsd, 'tetoPorSalaUsd') }),
      ...(d.tetoDoPreparoUsd !== undefined && { teto_do_preparo_usd: d.tetoDoPreparoUsd === null ? null : exigirTeto(d.tetoDoPreparoUsd, 'tetoDoPreparoUsd') }),
      ...(d.dadosFicticios !== undefined && { dados_ficticios: this.arquivoOpcional(d.dadosFicticios, 'dadosFicticios') }),
      ...(d.demonstracao !== undefined && { demonstracao: this.exigirDemonstracao(d.demonstracao) }),
      ...(d.ativo !== undefined && { ativo: exigirAtivo(d.ativo) }),
      ...(github !== undefined && { chave_do_github: github }),
      ...(anthropic !== undefined && { chave_da_anthropic: anthropic }),
    };
  }

  private exigirReceita(valor: unknown): string {
    const caminho = this.exigirArquivo(valor, 'receitas', 'receita');
    if (!/^receitas\/[^/]+\.json$/.test(caminho)) {
      throw new ErroDeProjeto('Informe um arquivo .json da pasta "receitas".', 'receita');
    }
    return caminho; // o conteúdo é conferido com os dados fictícios, em `conferirComAReceita`
  }

  private exigirDemonstracao(valor: unknown): string | null {
    const caminho = this.arquivoOpcional(valor, 'demonstracao');
    if (caminho !== null) this.comoErroDoCampo('demonstracao', caminho, lerDemonstracao);
    return caminho;
  }

  private arquivoOpcional(valor: unknown, campo: 'dadosFicticios' | 'demonstracao'): string | null {
    return valor === null || valor === '' ? null : this.exigirArquivo(valor, 'config', campo);
  }

  /** Um arquivo que existe dentro da pasta, inclusive depois de seguidos os links simbólicos. */
  private exigirArquivo(valor: unknown, pasta: string, campo: keyof DadosDoProjeto): string {
    const caminho = posix.normalize(exigirTexto(valor, campo));
    if (!caminho.startsWith(`${pasta}/`) || String(valor).split('/').includes('..')) {
      throw new ErroDeProjeto(`Informe um arquivo da pasta "${pasta}", como "${pasta}/arquivo", sem "..".`, campo);
    }
    let real: string | undefined;
    try {
      real = realpathSync(join(this.raiz, caminho));
    } catch {
      // Fica sem valor: o erro do sistema mostraria o caminho completo.
    }
    if (!real || !statSync(real, { throwIfNoEntry: false })?.isFile()) {
      throw new ErroDeProjeto(`O arquivo não existe: ${caminho}`, campo);
    }
    if (!real.startsWith(realpathSync(join(this.raiz, pasta)) + sep)) {
      throw new ErroDeProjeto(`O arquivo é um atalho para fora da pasta "${pasta}": ${caminho}`, campo);
    }
    return caminho;
  }

  private lerReceita(caminho: string): Receita {
    return this.comoErroDoCampo('receita', caminho, (arquivo) => lerReceita({ arquivo }));
  }

  /** Sem receita nenhuma, não há o que conferir: o preparo a escreve para os dados que o projeto tiver. */
  private conferirComAReceita(receita: string | null | undefined, dadosFicticios: string | null | undefined, aprendida?: unknown): void {
    const doArquivo = receita ? this.lerReceita(receita) : undefined;
    const usada = aprendida ? lerReceita({ dados: aprendida }) : doArquivo;
    if (usada) conferirDadosFicticios({ ...(receita && { receita }), ...(dadosFicticios && { dadosFicticios }) }, usada);
  }

  private async lerAprendida(id: string, banco = this.banco): Promise<ReceitaAprendida & { receita: string | null } | undefined> {
    const [linha] = await banco.consultar<ReceitaAprendida & { receita: string | null }>(
      `SELECT receita, receita_aprendida AS aprendida, demonstracao_aprendida AS "demonstracaoAprendida" FROM projetos WHERE id = $1`, [id],
    );
    return linha;
  }

  private abrirDemonstracao(id: string, cifrada: string | null): Demonstracao | undefined {
    if (cifrada === null) return undefined;
    const aberta = tentarDecifrar(this.cifra, cifrada);
    if (aberta === undefined) console.warn(`Aviso: os usuários de demonstração do projeto "${id}" não puderam ser decifrados. Prepare-o de novo.`);
    return aberta === undefined ? undefined : JSON.parse(aberta) as Demonstracao;
  }

  /** As mensagens de quem lê citam o arquivo e o campo dele, nunca o conteúdo. O caminho volta a ser o cadastrado. */
  private comoErroDoCampo<T>(campo: keyof DadosDoProjeto, caminho: string, ler: (caminho: string) => T): T {
    const completo = join(this.raiz, caminho);
    try {
      return ler(completo);
    } catch (erro) {
      throw new ErroDeProjeto((erro as Error).message.replaceAll(completo, caminho), campo);
    }
  }

  private cifrarChave(valor: unknown, campo: 'github' | 'anthropic'): string | undefined {
    const chave = lerChave(valor, campo);
    return chave === undefined ? undefined : this.cifra.cifrar(chave);
  }

  private finalDaChave(cifrada: string): string {
    let chave: string;
    try {
      chave = this.cifra.decifrar(cifrada);
    } catch {
      return '…'; // com a chave mestra perdida, a lista precisa abrir para as chaves serem cadastradas de novo
    }
    return chave.length < MINIMO_PARA_MOSTRAR_O_FINAL ? '…' : `…${chave.slice(-FINAL_DA_CHAVE)}`;
  }
}

/**
 * O script sem o comando seria ignorado em silêncio: é erro. O comando sem o script só avisa, porque a receita
 * é versionada e os dados fictícios são de cada máquina.
 */
export function conferirDadosFicticios(
  { dadosFicticios, receita = 'a que o preparo escreveu' }: Pick<Projeto, 'dadosFicticios' | 'receita'>,
  { aplicarDados }: Pick<Receita, 'aplicarDados'>,
): void {
  if (dadosFicticios && !aplicarDados) {
    throw new ErroDeProjeto(
      `O projeto informa "dadosFicticios", mas a receita não tem "aplicarDados": ${receita}`, 'dadosFicticios',
    );
  }
  if (!dadosFicticios && aplicarDados) {
    console.warn('Aviso: as salas vão abrir sem dados: falta "dadosFicticios" no projeto.');
  }
}

function paraProjeto(linha: Linha): Projeto {
  const { id, nome, repositorio, branch, receita, modelo, tetoPorSalaUsd, tetoDoPreparoUsd, dadosFicticios, demonstracao, ativo } = linha;
  return {
    id, nome, repositorio, branch, ...(receita !== null && { receita }), modelo, tetoPorSalaUsd: Number(tetoPorSalaUsd),
    ...(tetoDoPreparoUsd !== null && { tetoDoPreparoUsd: Number(tetoDoPreparoUsd) }),
    ...(dadosFicticios !== null && { dadosFicticios }),
    ...(demonstracao !== null && { demonstracao }),
    ativo,
  };
}

function naoEncontrado(): ErroDeProjeto {
  return new ErroDeProjeto('Projeto não encontrado.');
}

/** `undefined` se não foi informada. */
function lerChave(valor: unknown, campo: 'github' | 'anthropic'): string | undefined {
  if (valor === undefined || valor === null) return undefined;
  const chave = typeof valor === 'string' ? valor.trim() : undefined;
  if (chave === '') return undefined;
  if (chave === undefined || !FORMATO_DA_CHAVE.test(chave)) {
    throw new ErroDeProjeto('A chave tem espaços ou caracteres inválidos. Copie-a de novo.', campo);
  }
  return chave;
}

function exigirChavesNoLugar({ github, anthropic }: Partial<Record<'github' | 'anthropic', unknown>>): void {
  const texto = (valor: unknown) => (typeof valor === 'string' ? valor.trim() : undefined);
  const problemas = chavesTrocadas({ github: texto(github), anthropic: texto(anthropic) }).map(({ campo, erro }) => ({ campo, erro }));
  const [primeiro] = problemas;
  if (primeiro) throw new ErroDeProjeto(primeiro.erro, primeiro.campo, problemas);
}

/** A chave guardada não pode ser enviada a outro repositório, por engano ou por quem usa a sessão de outra pessoa. */
function exigirChaveDoNovo(novos: { repositorio?: string; chave_do_github?: string }, atual: LinhaComChaves): void {
  const mudou = novos.repositorio !== undefined && !mesmoRepositorio(novos.repositorio, atual.repositorio);
  if (mudou && atual.github !== null && novos.chave_do_github === undefined) {
    throw new ErroDeProjeto('Você mudou o repositório: informe de novo a chave do GitHub.', 'github');
  }
}

function exigirTexto(valor: unknown, campo: keyof DadosDoProjeto): string {
  if (typeof valor !== 'string' || !valor.trim()) throw new ErroDeProjeto('Preencha este campo.', campo);
  return valor.trim();
}

function exigirId(valor: unknown): string {
  if (typeof valor !== 'string' || !FORMATO_DO_ID.test(valor)) {
    throw new ErroDeProjeto('Use de 1 a 20 caracteres entre letras minúsculas, números e hífen.', 'id');
  }
  return valor;
}

function exigirNome(valor: unknown): string {
  const nome = exigirTexto(valor, 'nome');
  if (nome.length > LIMITE_DO_NOME || /[\x00-\x1f\x7f]/.test(nome)) {
    throw new ErroDeProjeto(`Informe um nome de 1 a ${LIMITE_DO_NOME} caracteres.`, 'nome');
  }
  return nome;
}

function exigirRepositorio(valor: unknown): string {
  const repositorio = exigirTexto(valor, 'repositorio').replace(/\/$/, ''); // copiado do navegador, pode vir com a barra
  if (!FORMATO_DO_REPOSITORIO.test(repositorio)) {
    throw new ErroDeProjeto(
      'Informe o endereço do repositório no GitHub, sem credenciais, como https://github.com/organizacao/repositorio.git.',
      'repositorio',
    );
  }
  return repositorio;
}

/** Para o GitHub, maiúsculas e o `.git` do fim não mudam o repositório. Os dois já passaram por `exigirRepositorio`. */
export function mesmoRepositorio(a: string, b: string): boolean {
  const normalizar = (repositorio: string) => repositorio.toLowerCase().replace(/\.git$/, '');
  return normalizar(a) === normalizar(b);
}

function exigirBranch(valor: unknown): string {
  const branch = exigirTexto(valor, 'branch');
  if (branch.length > LIMITE_DA_BRANCH || BRANCH_INVALIDA.test(branch)) {
    throw new ErroDeProjeto(`Informe um nome de branch válido, como "main", de até ${LIMITE_DA_BRANCH} caracteres.`, 'branch');
  }
  return branch;
}

function exigirModelo(valor: unknown): string {
  const modelo = exigirTexto(valor, 'modelo');
  if (!modeloTemPreco(modelo)) throw new ErroDeProjeto('Este modelo não está na tabela de preços da plataforma.', 'modelo');
  return modelo;
}

function exigirTeto(valor: unknown, campo: 'tetoPorSalaUsd' | 'tetoDoPreparoUsd'): number {
  if (!eTetoValido(valor)) throw new ErroDeProjeto(TETO_INVALIDO, campo);
  return valor;
}

function exigirAtivo(valor: unknown): boolean {
  if (typeof valor !== 'boolean') throw new ErroDeProjeto('Informe se o projeto está ativo.', 'ativo');
  return valor;
}
