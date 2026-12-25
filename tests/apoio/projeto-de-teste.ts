import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const receita = {
  imagemBase: 'images:ubuntu/24.04', preparo: [], variaveis: {}, servicos: [], comando: 'subir', porta: 5000,
  prontidao: { caminho: '/', status: 200, limiteSegundos: 60 }, aquecimento: [], aplicarDados: 'aplicar',
  agente: {
    compilar: 'compilar', reiniciarQuando: 'x', desfazerBanco: 'voltar', instrucoes: 'siga',
    sinais: { percebida: 'p', aplicada: 'a', caiu: 'c' },
  },
};
const demonstracao = {
  entrar: { caminho: '/entrar', campoUsuario: '#u', campoSenha: '#s', botao: 'button' },
  usuarios: [{ perfil: 'Perfil', usuario: 'fulano', senha: 'senha-inventada' }],
};

/** Uma raiz temporária com receitas e arquivos fictícios; quem a cria apaga. */
export function criarRaizDeTeste(): string {
  const raiz = mkdtempSync(join(tmpdir(), 'api-projetos-'));
  for (const pasta of ['config', 'receitas']) mkdirSync(join(raiz, pasta));
  const gravar = (caminho: string, conteudo: unknown) => writeFileSync(join(raiz, caminho), JSON.stringify(conteudo));
  gravar('receitas/loja.json', receita);
  gravar('receitas/sem-dados.json', { ...receita, aplicarDados: undefined });
  gravar('receitas/incompleta.json', { ...receita, porta: 'segredo-inventado' });
  gravar('config/dados.sql', 'select 1;');
  gravar('config/demonstracao.json', demonstracao);
  gravar('config/invalida.json', { ...demonstracao, usuarios: [{ perfil: 'P', usuario: 'segredo-inventado' }] });
  gravar('fora.sql', 'select 1;');
  return raiz;
}

export const DADOS = {
  id: 'loja', nome: 'Loja', repositorio: 'https://github.com/exemplo/loja.git', branch: 'main',
  receita: 'receitas/loja.json', modelo: 'claude-opus-5-6', tetoPorSalaUsd: 2.5,
  dadosFicticios: 'config/dados.sql', demonstracao: 'config/demonstracao.json',
};
export const CHAVES = { github: 'ghp_chave-falsa-do-github-ab12', anthropic: 'sk-ant-chave-falsa-da-anthropic-cd34' };
