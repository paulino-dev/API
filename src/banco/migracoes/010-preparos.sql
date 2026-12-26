ALTER TABLE projetos
  ALTER COLUMN receita DROP NOT NULL,           -- quem a escreve agora é o preparo; o arquivo continua aceito
  ADD COLUMN teto_do_preparo_usd numeric        -- sem ele, o da configuração
    CHECK (teto_do_preparo_usd > 0 AND teto_do_preparo_usd < 'Infinity');

CREATE TABLE preparos (
  id text PRIMARY KEY,                          -- com o formato do id de uma sala, e nunca igual ao de uma
  projeto_id text NOT NULL REFERENCES projetos,
  tipo text NOT NULL CHECK (tipo IN ('completo', 'estudo')),
  estado text NOT NULL DEFAULT 'na-fila'
    CHECK (estado IN ('na-fila', 'explorando', 'provando', 'estudando', 'aguardando', 'pronto', 'nao-conseguiu', 'interrompido')),
  criado_em timestamptz NOT NULL DEFAULT now(),
  na_fila_desde timestamptz NOT NULL DEFAULT clock_timestamp(),
  terminado_em timestamptz,
  repositorio text NOT NULL,                    -- estes, o modelo e o teto: os do projeto quando ele começou
  branch text NOT NULL,
  commit text NOT NULL DEFAULT '',              -- vazio até o código ser obtido
  modelo text NOT NULL,
  imagem text,                                  -- a versão que passou na prova; se é a do projeto, a troca valeu
  teto_usd numeric NOT NULL CHECK (teto_usd > 0 AND teto_usd < 'Infinity'),
  gasto_usd numeric NOT NULL DEFAULT 0 CHECK (gasto_usd >= 0 AND gasto_usd < 'Infinity'),
  trabalhado_ms bigint NOT NULL DEFAULT 0,      -- sem a espera por resposta; o trecho em andamento conta desde `trabalha_desde`
  trabalha_desde timestamptz,
  provas integer NOT NULL DEFAULT 0,
  pergunta text,
  perguntado_em timestamptz,
  resposta text,                                -- só até ser entregue ao agente
  motivo text,                                  -- por que não ficou pronto
  aviso text,                                   -- ficou pronto, mas o estudo não terminou
  tentativas jsonb NOT NULL DEFAULT '[]',       -- textos
  ultimo_evento integer NOT NULL DEFAULT 0,     -- da conversa com o agente
  ultima_anotacao integer NOT NULL DEFAULT 0
);
CREATE UNIQUE INDEX preparos_um_por_projeto ON preparos (projeto_id) WHERE estado IN ('na-fila', 'explorando', 'provando', 'estudando', 'aguardando');
CREATE INDEX preparos_do_projeto ON preparos (projeto_id, criado_em);

ALTER TABLE conhecimento_do_produto ADD FOREIGN KEY (preparo_id) REFERENCES preparos;
ALTER TABLE conhecimento_tecnico ADD FOREIGN KEY (preparo_id) REFERENCES preparos;
