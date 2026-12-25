-- De que repositório veio o código da sala: os commits dela nunca vão para outro, mesmo que o do projeto mude. Nas salas
-- de antes desta coluna, é o que o projeto tem agora.
ALTER TABLE salas ADD COLUMN repositorio text;
UPDATE salas SET repositorio = projetos.repositorio FROM projetos WHERE projetos.id = projeto_id;

ALTER TABLE salas ADD COLUMN branch_commit text;                         -- o que está na branch `sala/<id>`; falta se ela não foi criada
ALTER TABLE salas ADD COLUMN branch_erro text;                           -- por que está atrasada, para o administrador
ALTER TABLE salas ADD COLUMN branch_pendente boolean NOT NULL DEFAULT false; -- a sala mudou, e a branch ainda não

-- O que a chave do GitHub pode fazer, na última conferência: grava, so-le, recusada ou desconhecida.
ALTER TABLE projetos ADD COLUMN permissao_do_github text;
