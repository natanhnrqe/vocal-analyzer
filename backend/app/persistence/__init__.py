"""Persistência local do projeto.

O SQLite é usado apenas como infraestrutura: o domínio não importa este pacote.
As migrações são aplicadas de forma idempotente na primeira conexão do
repositório, sem ORM e sem dependência externa.
"""
