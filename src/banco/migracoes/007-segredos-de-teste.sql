-- Cifrados com a chave mestra. Só valores de teste.
ALTER TABLE projetos
  ADD COLUMN segredos_de_teste jsonb NOT NULL DEFAULT '{}',  -- { NOME: valor }: variáveis de ambiente que entram nas salas
  ADD COLUMN segredos_antigos jsonb NOT NULL DEFAULT '[]';   -- [valor], do mais antigo ao mais novo: só para procurar no que sai
