-- O modelo do projeto quando a sala abriu, que é o que o agente dela usa. Falta nas salas de antes desta coluna.
ALTER TABLE salas ADD COLUMN modelo text;
