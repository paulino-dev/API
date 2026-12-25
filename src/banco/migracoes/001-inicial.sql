CREATE TABLE usuarios (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  nome text NOT NULL,
  email text NOT NULL,
  resumo_da_senha text NOT NULL,
  papel text NOT NULL CHECK (papel IN ('administrador', 'cliente')),
  ativo boolean NOT NULL DEFAULT true,
  criado_em timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX usuarios_email ON usuarios (lower(email));

CREATE TABLE projetos (
  id text PRIMARY KEY CHECK (id ~ '^[a-z0-9-]{1,20}$'), -- entra no nome da instância Incus
  nome text NOT NULL,
  repositorio text NOT NULL,
  branch text NOT NULL,
  receita text NOT NULL,
  dados_ficticios text,
  demonstracao text,
  modelo text NOT NULL,
  -- Para o PostgreSQL, NaN é maior que tudo: só o limite de cima o recusa.
  teto_por_sala_usd numeric NOT NULL CHECK (teto_por_sala_usd > 0 AND teto_por_sala_usd < 'Infinity'),
  chave_do_github text,    -- cifrada com a chave mestra
  chave_da_anthropic text, -- cifrada com a chave mestra
  ativo boolean NOT NULL DEFAULT true
);

CREATE TABLE clientes_do_projeto (
  projeto_id text NOT NULL REFERENCES projetos,
  usuario_id uuid NOT NULL REFERENCES usuarios,
  PRIMARY KEY (projeto_id, usuario_id)
);

CREATE TABLE salas (
  id text PRIMARY KEY,
  projeto_id text NOT NULL REFERENCES projetos,
  usuario_id uuid NOT NULL REFERENCES usuarios,
  branch text NOT NULL,
  commit text NOT NULL DEFAULT '', -- vazio até o código ser obtido
  criada_em timestamptz NOT NULL DEFAULT now(),
  usada_em timestamptz NOT NULL DEFAULT now(),
  encerrada_em timestamptz,
  teto_usd numeric NOT NULL CHECK (teto_usd > 0 AND teto_usd < 'Infinity'),
  gasto_usd numeric NOT NULL DEFAULT 0 CHECK (gasto_usd >= 0 AND gasto_usd < 'Infinity')
);

CREATE TABLE sessoes (
  resumo_do_token text PRIMARY KEY, -- o token em si só existe no cookie
  usuario_id uuid NOT NULL REFERENCES usuarios,
  sala_ativa text REFERENCES salas,
  vence_em timestamptz NOT NULL
);
