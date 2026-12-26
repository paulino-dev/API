import type { Receita } from '../../src/receita.js';

// Projetos inventados, um por forma de rodar.

/** Uma página em PHP: sem compilação, sem recarga automática e sem banco. */
export const SEM_RECARGA: Receita = {
  tecnologias: [{ nome: 'PHP', versao: '8.3' }],
  imagemBase: 'images:ubuntu/24.04',
  preparo: ['apt-get install -y php-cli'],
  variaveis: {},
  servicos: [],
  comando: 'php -S 0.0.0.0:8000 -t public',
  porta: 8000,
  prontidao: { caminho: '/', status: 200, limiteSegundos: 60 },
  aquecimento: [],
  agente: { instrucoes: 'Siga o README.' },
};

/** A tela e a API em processos separados, com uma fila que só a API usa. */
export const TELA_E_API: Receita = {
  tecnologias: [{ nome: 'Vite', versao: '7' }, { nome: 'Express', versao: '5' }],
  imagemBase: 'images:ubuntu/24.04',
  preparo: ['instalar-node'],
  variaveis: { NODE_ENV: 'development' },
  servicos: [],
  comando: 'npm run dev -- --host 0.0.0.0',
  porta: 5173,
  prontidao: { caminho: '/', status: 200, limiteSegundos: 120 },
  aquecimento: ['npm ci'],
  apoio: [
    { nome: 'api', comando: 'cd api && PORT=3001 npm start', porta: 3001, caminhos: ['/api', '/imagens'] },
    { nome: 'fila', comando: 'npm run fila', porta: 3002 },
  ],
  agente: {
    compilar: 'npm run build', reiniciarQuando: '^api/', instrucoes: 'A API fica em api/.',
    sinais: { percebida: 'hmr update', aplicada: 'hmr update|ready in', caiu: 'Internal server error' },
  },
};

/** Muda `porta.txt` de "80" para "8000". */
export const AJUSTE = `diff --git a/porta.txt b/porta.txt
--- a/porta.txt
+++ b/porta.txt
@@ -1 +1 @@
-80
+8000
`;

export const DEMONSTRACAO = {
  entrar: { caminho: '/entrar', campoUsuario: '#u', campoSenha: '#s', botao: 'button' },
  usuarios: [{ perfil: 'Gerente', usuario: 'gerente@exemplo.invalid', senha: 'senha-de-mentira-1' }],
};
