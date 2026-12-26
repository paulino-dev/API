import os
import sqlite3

from flask import Flask, abort, jsonify, request, session
from werkzeug.security import check_password_hash

app = Flask(__name__)
app.secret_key = os.environ["SEGREDO_DA_SESSAO"]


def banco():
    conexao = sqlite3.connect(os.environ.get("BANCO", "biblioteca.sqlite3"))
    conexao.row_factory = sqlite3.Row
    return conexao


@app.before_request
def exigir_sessao():
    if request.path != "/sessao" and "usuario" not in session:
        abort(401)


@app.post("/sessao")
def entrar():
    dados = request.get_json()
    usuario = banco().execute("SELECT * FROM usuarios WHERE email = ?", (dados.get("email", ""),)).fetchone()
    if not usuario or not check_password_hash(usuario["senha"], dados.get("senha", "")):
        abort(401)
    session["usuario"] = usuario["id"]
    return "", 204


@app.get("/livros")
def livros():
    return jsonify([dict(livro) for livro in banco().execute("SELECT * FROM livros ORDER BY titulo")])


@app.post("/livros/<int:livro>/trocar")
def trocar(livro):
    with banco() as conexao:
        conexao.execute("UPDATE livros SET emprestado = 1 - emprestado WHERE id = ?", (livro,))
    return "", 204
