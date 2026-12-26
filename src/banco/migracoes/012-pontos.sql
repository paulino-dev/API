ALTER TABLE salas
  ADD COLUMN ultima_operacao integer NOT NULL DEFAULT 0,       -- até qual linha do arquivo de pontos da VM a plataforma já recebeu
  ADD COLUMN revisao_dos_pontos integer NOT NULL DEFAULT 0;    -- muda a cada alteração da lista: ninguém envia o que não viu

-- Cada publicação feita na sala. O número nasce na VM.
CREATE TABLE mudancas (
  sala_id text NOT NULL REFERENCES salas,
  numero integer NOT NULL,
  commit text NOT NULL,
  resumo text NOT NULL,
  pedido text NOT NULL,                         -- o que a originou; vazio se não se sabe ou não podia ser guardado
  pedido_de text,                               -- quem o escreveu, se não foi quem abriu a sala
  telas jsonb NOT NULL,                         -- [{ posicao, caminho, largura, antes, depois }]: a posição na VM e, nos dois últimos, se a imagem está guardada
  desfeita boolean NOT NULL DEFAULT false,
  PRIMARY KEY (sala_id, numero)
);

ALTER TABLE projetos
  ADD COLUMN permissao_de_issues text,          -- na última conferência: cria, nao-cria, desligadas, recusada ou desconhecida
  ADD COLUMN repositorio_publico boolean;       -- falta se não se sabe

CREATE TABLE pontos (
  id uuid NOT NULL UNIQUE DEFAULT gen_random_uuid(), -- vai na marca da issue
  sala_id text NOT NULL REFERENCES salas,
  numero integer NOT NULL,                      -- não se repete na sala, nem depois de removido
  titulo text NOT NULL,
  descricao text NOT NULL,
  frase text NOT NULL,                          -- vazia se veio de uma mudança sem pedido
  frase_de text,
  mudancas integer[] NOT NULL,                  -- pode citar uma que não está na tabela, se o que a VM mandou não servia
  tela text,
  simulado text,
  reve integer,                                 -- sempre menor que o próprio número
  estado text NOT NULL DEFAULT 'rascunho'
    CHECK (estado IN ('rascunho', 'na-fila', 'criando', 'enviado', 'impossivel', 'removido')), -- criando: a issue já pode existir
  enviado_por uuid REFERENCES usuarios,
  enviado_em timestamptz,
  issue integer,
  atraso text,                                  -- por que a issue ainda não existe, para a administração
  tentativas integer NOT NULL DEFAULT 0,        -- de criar a issue; no ponto enviado, de anexar as imagens
  tentado_em timestamptz,                       -- quando a criação da issue foi pedida ao GitHub; falta se é certo que ela não existe
  desfeito_no_envio boolean NOT NULL DEFAULT false, -- as mudanças foram desfeitas em `criando` ou `impossivel`: sem issue, volta a rascunho
  imagens_da_issue jsonb,                       -- [{ nome, mudanca, tela }]: as de quando ela foi escrita
  imagens text NOT NULL DEFAULT 'pendentes' CHECK (imagens IN ('pendentes', 'anexadas', 'sem')),
  motivo_das_imagens text,                      -- por que elas não entraram na issue, para a administração
  PRIMARY KEY (sala_id, numero)
);
