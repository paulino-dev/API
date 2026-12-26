-- Até qual anotação do arquivo da sala a plataforma já recebeu: nenhuma volta, nem depois de apagada.
ALTER TABLE salas ADD COLUMN ultima_anotacao integer NOT NULL DEFAULT 0;

-- Nas duas: a origem é da última versão que o agente escreveu, vinda de uma sala ou de um preparo.
CREATE TABLE conhecimento_do_produto (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  projeto_id text NOT NULL REFERENCES projetos,
  assunto text NOT NULL,
  texto text NOT NULL,
  sala_id text REFERENCES salas,
  preparo_id text,                              -- sem referência até existir a tabela dos preparos
  branch text NOT NULL,
  commit text NOT NULL,
  atualizada_em timestamptz NOT NULL DEFAULT now(),
  corrigida boolean NOT NULL DEFAULT false,     -- pelo administrador: o que o agente trouxer depois vira proposta
  proposta jsonb,                               -- { conteudo, origem, em }
  revisao integer NOT NULL DEFAULT 1,           -- muda a cada gravação: ninguém aprova o que não leu
  CHECK (num_nonnulls(sala_id, preparo_id) = 1)
);
CREATE UNIQUE INDEX conhecimento_do_produto_assunto ON conhecimento_do_produto (projeto_id, lower(assunto));

CREATE TABLE conhecimento_tecnico (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  projeto_id text NOT NULL REFERENCES projetos,
  tipo text NOT NULL CHECK (tipo IN ('como-rodar', 'problema', 'dica')),
  assunto text NOT NULL,
  tecnologias jsonb NOT NULL,                   -- [{ nome, versao? }]
  funcionou text NOT NULL,
  nao_funcionou text,
  liberada jsonb,                               -- { conteudo, em }: a versão que os outros projetos recebem; falta se nenhuma
  sala_id text REFERENCES salas,
  preparo_id text,
  branch text NOT NULL,
  commit text NOT NULL,
  atualizada_em timestamptz NOT NULL DEFAULT now(),
  corrigida boolean NOT NULL DEFAULT false,
  proposta jsonb,
  revisao integer NOT NULL DEFAULT 1,
  CHECK (num_nonnulls(sala_id, preparo_id) = 1)
);
CREATE UNIQUE INDEX conhecimento_tecnico_assunto ON conhecimento_tecnico (projeto_id, tipo, lower(assunto));
