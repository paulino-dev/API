-- { NOME: valor cifrado com a chave mestra }: variáveis de ambiente que entram nas salas. Só valores de teste.
ALTER TABLE projetos ADD COLUMN segredos_de_teste jsonb NOT NULL DEFAULT '{}';
