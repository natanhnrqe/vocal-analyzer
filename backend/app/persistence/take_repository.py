"""Repositório SQLite das execuções vocais persistidas.

A listagem lê apenas a linha de metadados de ``vocal_takes``; passagens e
eventos são carregados somente no detalhe. A gravação é transacional e usa
``client_token`` para tornar reenvios do mesmo salvamento idempotentes.
"""

from __future__ import annotations

import sqlite3
import threading
from collections.abc import Iterator
from contextlib import contextmanager
from datetime import datetime
from pathlib import Path

from app.persistence.database import connect_database, initialize_database
from app.takes.models import (
    TakeGap,
    TakeObservation,
    TakePass,
    TakeState,
    VocalTake,
    VocalTakeSummary,
)

_TAKE_SELECT = """
    SELECT
        id, reference_id, name, schema_version, client_token, duration_seconds,
        pass_count, sample_count, voiced_sample_count, gap_count, created_at,
        practice_start_seconds, practice_end_seconds
    FROM vocal_takes
"""


class SqliteTakeRepository:
    """Persistência local das execuções cantadas."""

    def __init__(self, database_path: Path) -> None:
        self._database_path = Path(database_path)
        self._initialization_lock = threading.Lock()
        self._initialized = False

    @property
    def database_path(self) -> Path:
        return self._database_path

    def ensure_initialized(self) -> None:
        if self._initialized:
            return
        with self._initialization_lock:
            if not self._initialized:
                initialize_database(self._database_path)
                self._initialized = True

    @contextmanager
    def _connection(self) -> Iterator[sqlite3.Connection]:
        self.ensure_initialized()
        connection = connect_database(self._database_path)
        try:
            yield connection
            connection.commit()
        except Exception:
            connection.rollback()
            raise
        finally:
            connection.close()

    def reference_exists(self, reference_id: str) -> bool:
        with self._connection() as connection:
            row = connection.execute(
                "SELECT 1 FROM reference_tracks WHERE id = ?", (reference_id,)
            ).fetchone()
        return row is not None

    def list(self, reference_id: str) -> list[VocalTakeSummary]:
        """Metadados ordenados do mais recente para o mais antigo."""
        with self._connection() as connection:
            rows = connection.execute(
                _TAKE_SELECT + " WHERE reference_id = ? ORDER BY created_at DESC, id DESC",
                (reference_id,),
            ).fetchall()
        return [self._row_to_summary(row) for row in rows]

    def get(self, reference_id: str, take_id: str) -> VocalTake | None:
        """Detalhe completo, incluindo passagens e eventos."""
        with self._connection() as connection:
            row = connection.execute(
                _TAKE_SELECT + " WHERE id = ? AND reference_id = ?",
                (take_id, reference_id),
            ).fetchone()
            if row is None:
                return None
            return self._load_take(connection, row)

    def create(self, take: VocalTake) -> VocalTake | None:
        """Grava a execução inteira em uma transação.

        Devolve ``None`` quando a referência não existe. Se ``client_token`` já
        tiver sido salvo para a mesma referência, devolve a execução existente
        sem duplicar passagens ou eventos.
        """
        with self._connection() as connection:
            connection.execute("BEGIN IMMEDIATE")
            if not self._reference_exists(connection, take.reference_id):
                return None

            cursor = connection.execute(
                """
                INSERT INTO vocal_takes (
                    id, reference_id, name, schema_version, client_token,
                    duration_seconds, pass_count, sample_count,
                    voiced_sample_count, gap_count, created_at,
                    practice_start_seconds, practice_end_seconds
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                ON CONFLICT(reference_id, client_token) DO NOTHING
                """,
                (
                    take.id,
                    take.reference_id,
                    take.name,
                    take.schema_version,
                    take.client_token,
                    take.duration_seconds,
                    take.pass_count,
                    take.sample_count,
                    take.voiced_sample_count,
                    take.gap_count,
                    take.created_at.isoformat(),
                    take.practice_start_seconds,
                    take.practice_end_seconds,
                ),
            )
            if cursor.rowcount == 0:
                if take.client_token is None:
                    raise sqlite3.IntegrityError("Execução duplicada sem client_token.")
                existing = connection.execute(
                    _TAKE_SELECT + " WHERE reference_id = ? AND client_token = ?",
                    (take.reference_id, take.client_token),
                ).fetchone()
                if existing is None:
                    raise sqlite3.IntegrityError("client_token duplicado sem execução existente.")
                return self._load_take(connection, existing)

            connection.executemany(
                """
                INSERT INTO vocal_take_passes (take_id, position)
                VALUES (?, ?)
                """,
                [(take.id, position) for position in range(take.pass_count)],
            )
            connection.executemany(
                """
                INSERT INTO vocal_take_events (
                    take_id, pass_position, position, kind,
                    time_seconds, start_seconds, end_seconds,
                    raw_hz, smoothed_hz, confidence, voiced, state
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                self._event_rows(take),
            )
        return take

    def delete(self, reference_id: str, take_id: str) -> bool:
        with self._connection() as connection:
            cursor = connection.execute(
                "DELETE FROM vocal_takes WHERE id = ? AND reference_id = ?",
                (take_id, reference_id),
            )
        return cursor.rowcount > 0

    @staticmethod
    def _reference_exists(connection: sqlite3.Connection, reference_id: str) -> bool:
        row = connection.execute(
            "SELECT 1 FROM reference_tracks WHERE id = ?", (reference_id,)
        ).fetchone()
        return row is not None

    @staticmethod
    def _event_rows(take: VocalTake) -> list[tuple[object, ...]]:
        rows: list[tuple[object, ...]] = []
        for pass_position, passage in enumerate(take.passes):
            for position, event in enumerate(passage.events):
                if isinstance(event, TakeObservation):
                    rows.append(
                        (
                            take.id,
                            pass_position,
                            position,
                            "observation",
                            event.time_seconds,
                            None,
                            None,
                            event.raw_hz,
                            event.smoothed_hz,
                            event.confidence,
                            int(event.voiced),
                            str(event.state),
                        )
                    )
                else:
                    rows.append(
                        (
                            take.id,
                            pass_position,
                            position,
                            "gap",
                            None,
                            event.start_seconds,
                            event.end_seconds,
                            None,
                            None,
                            None,
                            None,
                            None,
                        )
                    )
        return rows

    def _load_take(self, connection: sqlite3.Connection, row: sqlite3.Row) -> VocalTake:
        pass_rows = connection.execute(
            """
            SELECT position FROM vocal_take_passes
            WHERE take_id = ?
            ORDER BY position
            """,
            (row["id"],),
        ).fetchall()
        event_rows = connection.execute(
            """
            SELECT pass_position, kind, time_seconds, start_seconds, end_seconds,
                   raw_hz, smoothed_hz, confidence, voiced, state
            FROM vocal_take_events
            WHERE take_id = ?
            ORDER BY pass_position, position
            """,
            (row["id"],),
        ).fetchall()

        events_by_pass: dict[int, list[TakeObservation | TakeGap]] = {
            int(pass_row["position"]): [] for pass_row in pass_rows
        }
        for event_row in event_rows:
            events_by_pass[int(event_row["pass_position"])].append(self._row_to_event(event_row))

        return VocalTake(
            id=row["id"],
            reference_id=row["reference_id"],
            name=row["name"],
            client_token=row["client_token"],
            schema_version=row["schema_version"],
            created_at=datetime.fromisoformat(row["created_at"]),
            practice_start_seconds=row["practice_start_seconds"],
            practice_end_seconds=row["practice_end_seconds"],
            passes=tuple(
                TakePass(events=tuple(events_by_pass[position]))
                for position in sorted(events_by_pass)
            ),
        )

    @staticmethod
    def _row_to_event(row: sqlite3.Row) -> TakeObservation | TakeGap:
        if row["kind"] == "gap":
            return TakeGap(
                start_seconds=row["start_seconds"],
                end_seconds=row["end_seconds"],
            )
        return TakeObservation(
            time_seconds=row["time_seconds"],
            raw_hz=row["raw_hz"],
            smoothed_hz=row["smoothed_hz"],
            confidence=row["confidence"],
            voiced=bool(row["voiced"]),
            state=TakeState(row["state"]),
        )

    @staticmethod
    def _row_to_summary(row: sqlite3.Row) -> VocalTakeSummary:
        return VocalTakeSummary(
            id=row["id"],
            reference_id=row["reference_id"],
            name=row["name"],
            created_at=datetime.fromisoformat(row["created_at"]),
            duration_seconds=row["duration_seconds"],
            pass_count=row["pass_count"],
            sample_count=row["sample_count"],
            voiced_sample_count=row["voiced_sample_count"],
            gap_count=row["gap_count"],
            schema_version=row["schema_version"],
            practice_start_seconds=row["practice_start_seconds"],
            practice_end_seconds=row["practice_end_seconds"],
        )
