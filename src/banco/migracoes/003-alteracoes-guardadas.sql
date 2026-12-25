-- Ao encerrar: se havia alterações no código e a cópia delas foi feita (true), ou não pôde ser feita (false). Sem valor
-- quando não havia o que guardar, ou não se sabe: a sala foi apagada por fora, ou encerrada antes desta coluna.
ALTER TABLE salas ADD COLUMN alteracoes_guardadas boolean;
