# Biblioteca do bairro

Empréstimo de livros: a equipe entra, vê o acervo e registra o que saiu e o que voltou.

## Como rodar

1. Instale o Node 12 e o Python 2.7.
2. Crie o banco com `flask db upgrade`.
3. Suba a API com `python api/server.py`. Ela ouve na porta 5000.
4. Informe a API em `BACKEND_URL` e rode `npm run dev` na raiz.
5. Abra http://localhost:8080 e entre com `admin` / `admin`.
