"""Migrações versionadas do SQLite.

O projeto não usa Alembic nesta fase: a lista abaixo é pequena, determinística
e aplicada em transação. ``schema_migrations`` registra o que já foi aplicado,
permitindo evoluir o schema sem recriar o banco.
"""

from __future__ import annotations

import sqlite3
from dataclasses import dataclass
from datetime import UTC, datetime


@dataclass(frozen=True, slots=True)
class Migration:
    version: int
    description: str
    sql: str


MIGRATIONS: tuple[Migration, ...] = (
    Migration(
        version=1,
        description="biblioteca de referências musicais",
        sql="""
        CREATE TABLE reference_tracks (
            id TEXT PRIMARY KEY,
            title TEXT NOT NULL,
            artist TEXT,
            bpm REAL,
            key_signature TEXT,
            time_signature TEXT,
            processing_status TEXT NOT NULL,
            data_source TEXT NOT NULL,
            schema_version INTEGER NOT NULL,
            created_at TEXT NOT NULL,
            updated_at TEXT NOT NULL
        );

        CREATE TABLE reference_audio (
            track_id TEXT PRIMARY KEY,
            original_name TEXT NOT NULL,
            format TEXT NOT NULL,
            size_bytes INTEGER NOT NULL CHECK (size_bytes > 0),
            duration_seconds REAL NOT NULL CHECK (duration_seconds > 0),
            sample_rate_hz INTEGER NOT NULL CHECK (sample_rate_hz > 0),
            channels INTEGER NOT NULL CHECK (channels IN (1, 2)),
            storage_key TEXT NOT NULL UNIQUE,
            checksum_sha256 TEXT NOT NULL,
            FOREIGN KEY (track_id) REFERENCES reference_tracks(id) ON DELETE CASCADE
        );

        CREATE TABLE reference_note_sequences (
            track_id TEXT PRIMARY KEY,
            source TEXT NOT NULL,
            extraction_method TEXT,
            validation_state TEXT NOT NULL,
            created_at TEXT NOT NULL,
            FOREIGN KEY (track_id) REFERENCES reference_tracks(id) ON DELETE CASCADE
        );

        CREATE TABLE reference_notes (
            id TEXT PRIMARY KEY,
            track_id TEXT NOT NULL,
            position INTEGER NOT NULL,
            midi_note INTEGER NOT NULL CHECK (midi_note BETWEEN 0 AND 127),
            start_seconds REAL NOT NULL CHECK (start_seconds >= 0),
            end_seconds REAL NOT NULL,
            confidence REAL NOT NULL CHECK (confidence BETWEEN 0 AND 1),
            source TEXT NOT NULL,
            voice INTEGER NOT NULL CHECK (voice >= 0),
            CHECK (end_seconds > start_seconds),
            FOREIGN KEY (track_id) REFERENCES reference_note_sequences(track_id) ON DELETE CASCADE
        );

        CREATE INDEX reference_notes_track_start
            ON reference_notes(track_id, start_seconds);
        """,
    ),
    Migration(
        version=2,
        description="trajetória vocal contínua das referências",
        sql="""
        CREATE TABLE reference_pitch_trajectories (
            track_id TEXT PRIMARY KEY,
            source TEXT NOT NULL,
            extraction_method TEXT,
            created_at TEXT NOT NULL,
            FOREIGN KEY (track_id) REFERENCES reference_tracks(id) ON DELETE CASCADE
        );

        CREATE TABLE reference_pitch_samples (
            track_id TEXT NOT NULL,
            position INTEGER NOT NULL,
            time_seconds REAL NOT NULL CHECK (time_seconds >= 0),
            frequency_hz REAL,
            confidence REAL NOT NULL CHECK (confidence BETWEEN 0 AND 1),
            PRIMARY KEY (track_id, position),
            CHECK (frequency_hz IS NULL OR frequency_hz > 0),
            FOREIGN KEY (track_id) REFERENCES reference_pitch_trajectories(track_id)
                ON DELETE CASCADE
        );

        CREATE INDEX reference_pitch_samples_track_time
            ON reference_pitch_samples(track_id, time_seconds);
        """,
    ),
)


def apply_migrations(connection: sqlite3.Connection) -> None:
    """Aplica todas as migrações ainda não registradas."""
    connection.execute(
        """
        CREATE TABLE IF NOT EXISTS schema_migrations (
            version INTEGER PRIMARY KEY,
            description TEXT NOT NULL,
            applied_at TEXT NOT NULL
        )
        """
    )
    applied = {
        int(row["version"]) for row in connection.execute("SELECT version FROM schema_migrations")
    }

    for migration in MIGRATIONS:
        if migration.version in applied:
            continue
        for statement in migration.sql.split(";"):
            sql = statement.strip()
            if sql:
                connection.execute(sql)
        connection.execute(
            "INSERT INTO schema_migrations (version, description, applied_at) VALUES (?, ?, ?)",
            (
                migration.version,
                migration.description,
                datetime.now(UTC).isoformat(),
            ),
        )
