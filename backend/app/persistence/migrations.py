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
    Migration(
        version=3,
        description="execuções vocais persistidas da biblioteca",
        sql="""
        CREATE TABLE vocal_takes (
            id TEXT PRIMARY KEY,
            reference_id TEXT NOT NULL,
            name TEXT NOT NULL,
            schema_version INTEGER NOT NULL CHECK (schema_version >= 1),
            client_token TEXT,
            duration_seconds REAL NOT NULL CHECK (duration_seconds >= 0),
            pass_count INTEGER NOT NULL CHECK (pass_count >= 1),
            sample_count INTEGER NOT NULL CHECK (sample_count >= 0),
            voiced_sample_count INTEGER NOT NULL CHECK (voiced_sample_count >= 0),
            gap_count INTEGER NOT NULL CHECK (gap_count >= 0),
            created_at TEXT NOT NULL,
            UNIQUE (reference_id, client_token),
            FOREIGN KEY (reference_id) REFERENCES reference_tracks(id) ON DELETE CASCADE
        );

        CREATE INDEX vocal_takes_reference_created
            ON vocal_takes(reference_id, created_at DESC, id DESC);

        CREATE TABLE vocal_take_passes (
            take_id TEXT NOT NULL,
            position INTEGER NOT NULL CHECK (position >= 0),
            PRIMARY KEY (take_id, position),
            FOREIGN KEY (take_id) REFERENCES vocal_takes(id) ON DELETE CASCADE
        );

        CREATE TABLE vocal_take_events (
            take_id TEXT NOT NULL,
            pass_position INTEGER NOT NULL CHECK (pass_position >= 0),
            position INTEGER NOT NULL CHECK (position >= 0),
            kind TEXT NOT NULL CHECK (kind IN ('observation', 'gap')),
            time_seconds REAL CHECK (time_seconds IS NULL OR time_seconds >= 0),
            start_seconds REAL CHECK (start_seconds IS NULL OR start_seconds >= 0),
            end_seconds REAL,
            raw_hz REAL CHECK (raw_hz IS NULL OR raw_hz > 0),
            smoothed_hz REAL CHECK (smoothed_hz IS NULL OR smoothed_hz > 0),
            confidence REAL CHECK (confidence IS NULL OR confidence BETWEEN 0 AND 1),
            voiced INTEGER CHECK (voiced IS NULL OR voiced IN (0, 1)),
            state TEXT CHECK (state IS NULL OR state IN ('tracking', 'quiet', 'uncertain')),
            PRIMARY KEY (take_id, pass_position, position),
            CHECK (
                (kind = 'observation'
                    AND time_seconds IS NOT NULL
                    AND start_seconds IS NULL
                    AND end_seconds IS NULL
                    AND confidence IS NOT NULL
                    AND voiced IS NOT NULL
                    AND state IS NOT NULL)
                OR
                (kind = 'gap'
                    AND start_seconds IS NOT NULL
                    AND end_seconds IS NOT NULL
                    AND end_seconds > start_seconds
                    AND time_seconds IS NULL
                    AND raw_hz IS NULL
                    AND smoothed_hz IS NULL
                    AND confidence IS NULL
                    AND voiced IS NULL
                    AND state IS NULL)
            ),
            FOREIGN KEY (take_id, pass_position)
                REFERENCES vocal_take_passes(take_id, position) ON DELETE CASCADE
        );

        CREATE INDEX vocal_take_events_pass_time
            ON vocal_take_events(take_id, pass_position, position);
        """,
    ),
    Migration(
        version=4,
        description="trecho praticado associado às execuções vocais",
        sql="""
        ALTER TABLE vocal_takes
            ADD COLUMN practice_start_seconds REAL
            CHECK (practice_start_seconds IS NULL OR practice_start_seconds >= 0);

        ALTER TABLE vocal_takes
            ADD COLUMN practice_end_seconds REAL
            CHECK (
                practice_end_seconds IS NULL
                OR (
                    practice_start_seconds IS NOT NULL
                    AND practice_end_seconds > practice_start_seconds
                )
            );
        """,
    ),
)


def apply_migrations(connection: sqlite3.Connection) -> None:
    """Aplica todas as migrações ainda não registradas em uma única transação.

    ``BEGIN IMMEDIATE`` serializa inicializações concorrentes (inclusive entre
    processos): a lista de versões é relida já dentro do bloqueio de escrita e
    qualquer falha no meio de uma migração desfaz apenas o que ainda não foi
    confirmado, sem deixar schema ou registro parciais.
    """
    if connection.in_transaction:
        connection.commit()
    connection.execute("BEGIN IMMEDIATE")
    try:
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
            int(row["version"])
            for row in connection.execute("SELECT version FROM schema_migrations")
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
        connection.commit()
    except Exception:
        connection.rollback()
        raise
