"""Repositório SQLite da biblioteca de referências.

O repositório é a única camada que conhece tabelas e colunas. Ele converte
linhas em objetos de domínio e nunca devolve ``sqlite3.Row`` para fora.
"""

from __future__ import annotations

import sqlite3
import threading
from collections.abc import Callable, Iterable, Iterator, Mapping
from contextlib import contextmanager
from datetime import datetime
from pathlib import Path

from app.persistence.database import connect_database, initialize_database
from app.reference.models import (
    DataSource,
    PitchSample,
    PitchTrajectory,
    ProcessingStatus,
    ReferenceAudio,
    ReferenceNote,
    ReferenceNoteSequence,
    ReferenceTrack,
    ValidationState,
)

_TRACK_SELECT = """
    SELECT
        t.id, t.title, t.artist, t.bpm, t.key_signature, t.time_signature,
        t.processing_status, t.data_source, t.schema_version,
        t.created_at, t.updated_at,
        a.original_name, a.format, a.size_bytes, a.duration_seconds,
        a.sample_rate_hz, a.channels, a.storage_key, a.checksum_sha256
    FROM reference_tracks AS t
    JOIN reference_audio AS a ON a.track_id = t.id
"""

_METADATA_COLUMNS = {
    "title": "title",
    "artist": "artist",
    "bpm": "bpm",
    "key_signature": "key_signature",
    "time_signature": "time_signature",
}


class SqliteReferenceRepository:
    """Persistência local das referências musicais."""

    def __init__(self, database_path: Path) -> None:
        self._database_path = Path(database_path)
        self._initialization_lock = threading.Lock()
        self._initialized = False

    @property
    def database_path(self) -> Path:
        return self._database_path

    def ensure_initialized(self) -> None:
        """Aplica as migrações uma única vez por instância."""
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

    def create(self, track: ReferenceTrack) -> ReferenceTrack:
        with self._connection() as connection:
            connection.execute(
                """
                INSERT INTO reference_tracks (
                    id, title, artist, bpm, key_signature, time_signature,
                    processing_status, data_source, schema_version, created_at, updated_at
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    track.id,
                    track.title,
                    track.artist,
                    track.bpm,
                    track.key_signature,
                    track.time_signature,
                    str(track.processing_status),
                    str(track.data_source),
                    track.schema_version,
                    track.created_at.isoformat(),
                    track.updated_at.isoformat(),
                ),
            )
            self._insert_audio(connection, track.id, track.audio)
            if track.note_sequence is not None:
                self._insert_note_sequence(connection, track.id, track.note_sequence)
        return track

    def list(self) -> list[ReferenceTrack]:
        with self._connection() as connection:
            rows = connection.execute(
                _TRACK_SELECT + " ORDER BY t.created_at DESC, t.id DESC"
            ).fetchall()
        return [self._row_to_track(row, note_sequence=None) for row in rows]

    def get(self, track_id: str) -> ReferenceTrack | None:
        with self._connection() as connection:
            row = connection.execute(_TRACK_SELECT + " WHERE t.id = ?", (track_id,)).fetchone()
            if row is None:
                return None
            sequence = self._load_note_sequence(connection, track_id)
        return self._row_to_track(row, note_sequence=sequence)

    def exists(self, track_id: str) -> bool:
        with self._connection() as connection:
            row = connection.execute(
                "SELECT 1 FROM reference_tracks WHERE id = ?", (track_id,)
            ).fetchone()
        return row is not None

    def list_ids_by_status(self, statuses: Iterable[ProcessingStatus]) -> list[str]:
        """Lista apenas IDs com os estados informados, sem materializar tracks."""
        values = sorted({str(status) for status in statuses})
        if not values:
            return []
        placeholders = ", ".join("?" for _ in values)
        with self._connection() as connection:
            rows = connection.execute(
                f"SELECT id FROM reference_tracks WHERE processing_status IN ({placeholders})",
                values,
            ).fetchall()
        return [str(row["id"]) for row in rows]

    def get_note_sequence(self, track_id: str) -> ReferenceNoteSequence | None:
        with self._connection() as connection:
            return self._load_note_sequence(connection, track_id)

    def update_metadata(self, track: ReferenceTrack) -> bool:
        """Atualiza metadados editáveis, origem e estado de processamento."""
        with self._connection() as connection:
            cursor = connection.execute(
                """
                UPDATE reference_tracks
                SET title = ?, artist = ?, bpm = ?, key_signature = ?,
                    time_signature = ?, processing_status = ?, data_source = ?, updated_at = ?
                WHERE id = ?
                """,
                (
                    track.title,
                    track.artist,
                    track.bpm,
                    track.key_signature,
                    track.time_signature,
                    str(track.processing_status),
                    str(track.data_source),
                    track.updated_at.isoformat(),
                    track.id,
                ),
            )
        return cursor.rowcount > 0

    def update_processing_status(
        self, track_id: str, status: ProcessingStatus, updated_at: datetime
    ) -> bool:
        with self._connection() as connection:
            cursor = connection.execute(
                "UPDATE reference_tracks SET processing_status = ?, updated_at = ? WHERE id = ?",
                (str(status), updated_at.isoformat(), track_id),
            )
        return cursor.rowcount > 0

    def delete(self, track_id: str) -> bool:
        with self._connection() as connection:
            cursor = connection.execute("DELETE FROM reference_tracks WHERE id = ?", (track_id,))
        return cursor.rowcount > 0

    def replace_note_sequence(
        self,
        track_id: str,
        sequence: ReferenceNoteSequence,
        *,
        updated_at: datetime,
        pitch_trajectory: PitchTrajectory | None = None,
        replace_pitch_trajectory: bool = False,
        processing_status: ProcessingStatus | None = None,
        data_source: DataSource | None = None,
        metadata: Mapping[str, object] | None = None,
        cancel_check: Callable[[], None] | None = None,
    ) -> bool:
        """Substitui a sequência de notas (usado pela extração futura).

        Quando ``replace_pitch_trajectory`` é verdadeiro, a trajetória vocal é
        substituída na mesma transação: isso mantém notas e trajetória
        consistentes e evita que uma edição de nota apague o contorno.
        ``metadata`` atualiza os campos editáveis da referência na mesma
        transação, evitando notas novas com metadados antigos (ou o contrário).
        ``cancel_check`` é opcional; se levantar, a transação é desfeita sem
        gravação parcial.
        """
        assignments = [
            "updated_at = ?",
            "processing_status = COALESCE(?, processing_status)",
            "data_source = COALESCE(?, data_source)",
        ]
        parameters: list[object] = [updated_at.isoformat(), processing_status, data_source]
        for field, value in (metadata or {}).items():
            column = _METADATA_COLUMNS.get(field)
            if column is None:
                raise ValueError(f"Campo de metadado não suportado: {field}")
            assignments.append(f"{column} = ?")
            parameters.append(value)
        parameters.append(track_id)

        with self._connection() as connection:
            connection.execute("BEGIN IMMEDIATE")
            if cancel_check is not None:
                cancel_check()
            exists = connection.execute(
                "SELECT 1 FROM reference_tracks WHERE id = ?", (track_id,)
            ).fetchone()
            if exists is None:
                return False
            connection.execute(
                "DELETE FROM reference_note_sequences WHERE track_id = ?", (track_id,)
            )
            self._insert_note_sequence(connection, track_id, sequence)
            if replace_pitch_trajectory:
                self._replace_pitch_trajectory(connection, track_id, pitch_trajectory)
            connection.execute(
                f"UPDATE reference_tracks SET {', '.join(assignments)} WHERE id = ?",
                parameters,
            )
            if cancel_check is not None:
                cancel_check()
        return True

    def replace_pitch_trajectory(
        self,
        track_id: str,
        trajectory: PitchTrajectory,
        *,
        cancel_check: Callable[[], None] | None = None,
    ) -> bool:
        """Grava a análise de F0 sem alterar a sequência nem o estado da referência."""
        with self._connection() as connection:
            connection.execute("BEGIN IMMEDIATE")
            if cancel_check is not None:
                cancel_check()
            if (
                connection.execute(
                    "SELECT 1 FROM reference_tracks WHERE id = ?", (track_id,)
                ).fetchone()
                is None
            ):
                return False
            self._replace_pitch_trajectory(connection, track_id, trajectory)
            if cancel_check is not None:
                cancel_check()
        return True

    def _replace_pitch_trajectory(
        self,
        connection: sqlite3.Connection,
        track_id: str,
        trajectory: PitchTrajectory | None,
    ) -> None:
        connection.execute(
            "DELETE FROM reference_pitch_trajectories WHERE track_id = ?", (track_id,)
        )
        if trajectory is not None:
            self._insert_pitch_trajectory(connection, track_id, trajectory)

    def get_pitch_trajectory(self, track_id: str) -> PitchTrajectory | None:
        """Carrega o contorno de F0 persistido, se existir."""
        with self._connection() as connection:
            return self._load_pitch_trajectory(connection, track_id)

    def _insert_audio(
        self, connection: sqlite3.Connection, track_id: str, audio: ReferenceAudio
    ) -> None:
        connection.execute(
            """
            INSERT INTO reference_audio (
                track_id, original_name, format, size_bytes, duration_seconds,
                sample_rate_hz, channels, storage_key, checksum_sha256
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                track_id,
                audio.original_name,
                audio.format,
                audio.size_bytes,
                audio.duration_seconds,
                audio.sample_rate_hz,
                audio.channels,
                audio.storage_key,
                audio.checksum_sha256,
            ),
        )

    def _insert_note_sequence(
        self,
        connection: sqlite3.Connection,
        track_id: str,
        sequence: ReferenceNoteSequence,
    ) -> None:
        connection.execute(
            """
            INSERT INTO reference_note_sequences (
                track_id, source, extraction_method, validation_state, created_at
            ) VALUES (?, ?, ?, ?, ?)
            """,
            (
                track_id,
                str(sequence.source),
                sequence.extraction_method,
                str(sequence.validation_state),
                sequence.created_at.isoformat(),
            ),
        )
        connection.executemany(
            """
            INSERT INTO reference_notes (
                id, track_id, position, midi_note, start_seconds, end_seconds,
                confidence, source, voice
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            [
                (
                    note.id,
                    track_id,
                    position,
                    note.midi_note,
                    note.start_seconds,
                    note.end_seconds,
                    note.confidence,
                    str(note.source),
                    note.voice,
                )
                for position, note in enumerate(sequence.notes)
            ],
        )

    def _insert_pitch_trajectory(
        self,
        connection: sqlite3.Connection,
        track_id: str,
        trajectory: PitchTrajectory,
    ) -> None:
        connection.execute(
            """
            INSERT INTO reference_pitch_trajectories (
                track_id, source, extraction_method, created_at
            ) VALUES (?, ?, ?, ?)
            """,
            (
                track_id,
                str(trajectory.source),
                trajectory.extraction_method,
                trajectory.created_at.isoformat(),
            ),
        )
        connection.executemany(
            """
            INSERT INTO reference_pitch_samples (
                track_id, position, time_seconds, frequency_hz, confidence
            ) VALUES (?, ?, ?, ?, ?)
            """,
            [
                (
                    track_id,
                    position,
                    sample.time_seconds,
                    sample.frequency_hz,
                    sample.confidence,
                )
                for position, sample in enumerate(trajectory.samples)
            ],
        )

    def _load_pitch_trajectory(
        self, connection: sqlite3.Connection, track_id: str
    ) -> PitchTrajectory | None:
        row = connection.execute(
            """
            SELECT source, extraction_method, created_at
            FROM reference_pitch_trajectories
            WHERE track_id = ?
            """,
            (track_id,),
        ).fetchone()
        if row is None:
            return None

        sample_rows = connection.execute(
            """
            SELECT time_seconds, frequency_hz, confidence
            FROM reference_pitch_samples
            WHERE track_id = ?
            ORDER BY position
            """,
            (track_id,),
        ).fetchall()
        return PitchTrajectory(
            samples=tuple(
                PitchSample(
                    time_seconds=sample["time_seconds"],
                    frequency_hz=sample["frequency_hz"],
                    confidence=sample["confidence"],
                )
                for sample in sample_rows
            ),
            source=DataSource(row["source"]),
            extraction_method=row["extraction_method"],
            created_at=datetime.fromisoformat(row["created_at"]),
        )

    def _load_note_sequence(
        self, connection: sqlite3.Connection, track_id: str
    ) -> ReferenceNoteSequence | None:
        row = connection.execute(
            """
            SELECT source, extraction_method, validation_state, created_at
            FROM reference_note_sequences
            WHERE track_id = ?
            """,
            (track_id,),
        ).fetchone()
        if row is None:
            return None

        note_rows = connection.execute(
            """
            SELECT id, midi_note, start_seconds, end_seconds, confidence, source, voice
            FROM reference_notes
            WHERE track_id = ?
            ORDER BY position
            """,
            (track_id,),
        ).fetchall()
        notes = tuple(
            ReferenceNote(
                id=note["id"],
                midi_note=note["midi_note"],
                start_seconds=note["start_seconds"],
                end_seconds=note["end_seconds"],
                confidence=note["confidence"],
                source=DataSource(note["source"]),
                voice=note["voice"],
            )
            for note in note_rows
        )
        return ReferenceNoteSequence(
            notes=notes,
            source=DataSource(row["source"]),
            extraction_method=row["extraction_method"],
            validation_state=ValidationState(row["validation_state"]),
            created_at=datetime.fromisoformat(row["created_at"]),
        )

    @staticmethod
    def _row_to_track(
        row: sqlite3.Row, *, note_sequence: ReferenceNoteSequence | None
    ) -> ReferenceTrack:
        audio = ReferenceAudio(
            original_name=row["original_name"],
            format=row["format"],
            size_bytes=row["size_bytes"],
            duration_seconds=row["duration_seconds"],
            sample_rate_hz=row["sample_rate_hz"],
            channels=row["channels"],
            storage_key=row["storage_key"],
            checksum_sha256=row["checksum_sha256"],
        )
        return ReferenceTrack(
            id=row["id"],
            title=row["title"],
            artist=row["artist"],
            bpm=row["bpm"],
            key_signature=row["key_signature"],
            time_signature=row["time_signature"],
            processing_status=ProcessingStatus(row["processing_status"]),
            data_source=DataSource(row["data_source"]),
            note_sequence=note_sequence,
            schema_version=row["schema_version"],
            created_at=datetime.fromisoformat(row["created_at"]),
            updated_at=datetime.fromisoformat(row["updated_at"]),
            audio=audio,
        )
