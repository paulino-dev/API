"""Cria o banco vazio de usuários, com o acervo inicial. Uso: python criar_banco.py [e-mail senha]"""
import os
import sqlite3
import sys

from werkzeug.security import generate_password_hash

banco = sqlite3.connect(os.environ.get("BANCO", "biblioteca.sqlite3"))
banco.executescript("""
CREATE TABLE IF NOT EXISTS usuarios (id INTEGER PRIMARY KEY, email TEXT UNIQUE NOT NULL, senha TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS livros (id INTEGER PRIMARY KEY, titulo TEXT NOT NULL, autoria TEXT NOT NULL, emprestado INTEGER NOT NULL DEFAULT 0);
""")
if not banco.execute("SELECT 1 FROM livros").fetchone():
    banco.executemany("INSERT INTO livros (titulo, autoria) VALUES (?, ?)", [
        ("Dom Casmurro", "Machado de Assis"), ("A hora da estrela", "Clarice Lispector"), ("Vidas secas", "Graciliano Ramos"),
    ])
if len(sys.argv) == 3:
    banco.execute("INSERT OR REPLACE INTO usuarios (email, senha) VALUES (?, ?)", (sys.argv[1], generate_password_hash(sys.argv[2])))
banco.commit()
