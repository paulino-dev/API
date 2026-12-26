ALTER TABLE projetos
  ADD COLUMN receita_aprendida jsonb,           -- a que um preparo escreveu, que vale mais que o arquivo; sem a demonstração
  ADD COLUMN demonstracao_aprendida text;       -- JSON cifrado com a chave mestra: tem as senhas dos usuários inventados
