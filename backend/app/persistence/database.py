"""Conexão e inicialização do banco SQLite.

Cada operação abre sua própria conexão curta. Isso mantém o código simples e
evita compartilhar ``sqlite3.Connection`` entre threads do servidor HTTP.
``foreign_keys`` é ativado em toda conexão para que as exclusões em cascata
funcionem.
"""

from __future__ import annotations

import sqlite3
import time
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


def _enable_wal(connection: sqlite3.Connection) -> None:
    """Ativa WAL tolerando a disputa inicial entre inicializações concorrentes.

    ``PRAGMA journal_mode = WAL`` não respeita ``busy_timeout`` quando outro
    processo está alternando o arquivo para WAL; repetimos até o mesmo prazo
    configurado para as demais esperas de escrita.
    """
    deadline = time.monotonic() + DEFAULT_BUSY_TIMEOUT_MS / 1000
    while True:
        try:
            connection.execute("PRAGMA journal_mode = WAL")
            return
        except sqlite3.OperationalError as error:
            if "locked" not in str(error).lower() or time.monotonic() >= deadline:
                raise
            time.sleep(0.02)


def initialize_database(path: Path) -> None:
    """Cria o arquivo, ativa WAL e aplica as migrações pendentes."""
    connection = connect_database(path)
    try:
        _enable_wal(connection)
        apply_migrations(connection)
        connection.commit()
    finally:
        connection.close()
