"""Conexão e inicialização do banco SQLite.

Cada operação abre sua própria conexão curta. Isso mantém o código simples e
evita compartilhar ``sqlite3.Connection`` entre threads do servidor HTTP.
``foreign_keys`` é ativado em toda conexão para que as exclusões em cascata
funcionem.
"""

from __future__ import annotations

import sqlite3
from pathlib import Path

from app.persistence.migrations import apply_migrations

DEFAULT_BUSY_TIMEOUT_MS = 5000


def connect_database(path: Path) -> sqlite3.Connection:
    """Abre uma conexão configurada para o banco da aplicação."""
    database_path = Path(path)
    database_path.parent.mkdir(parents=True, exist_ok=True)
    connection = sqlite3.connect(database_path, timeout=DEFAULT_BUSY_TIMEOUT_MS / 1000)
    connection.row_factory = sqlite3.Row
    connection.execute("PRAGMA foreign_keys = ON")
    connection.execute(f"PRAGMA busy_timeout = {DEFAULT_BUSY_TIMEOUT_MS}")
    return connection


def initialize_database(path: Path) -> None:
    """Cria o arquivo, ativa WAL e aplica as migrações pendentes."""
    connection = connect_database(path)
    try:
        connection.execute("PRAGMA journal_mode = WAL")
        apply_migrations(connection)
        connection.commit()
    finally:
        connection.close()
