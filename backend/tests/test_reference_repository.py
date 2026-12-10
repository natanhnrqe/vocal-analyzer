"""Testes de persistência SQLite das referências musicais."""

from __future__ import annotations

import sqlite3
from dataclasses import replace
from datetime import UTC, datetime, timedelta
from pathlib import Path

import pytest

from app.persistence.database import connect_database
from app.persistence.reference_repository import SqliteReferenceRepository
from app.reference.models import (
    DataSource,
    ProcessingStatus,
    ReferenceAudio,
    ReferenceNote,
    ReferenceNoteSequence,
    ReferenceTrack,
    ValidationState,
)


def make_audio(track_id: str) -> ReferenceAudio:
    return ReferenceAudio(
        original_name="musica.wav",
        format="WAV",
        size_bytes=2048,
        duration_seconds=30.0,
        sample_rate_hz=44100,
        channels=2,
        storage_key=f"{track_id}/audio.wav",
        checksum_sha256="b" * 64,
    )


def make_sequence(track_id: str = "track-1") -> ReferenceNoteSequence:
    return ReferenceNoteSequence(
        notes=(
            ReferenceNote(midi_note=60, start_seconds=0.0, end_seconds=1.0, id=f"{track_id}-n1"),
            ReferenceNote(
                midi_note=60,
                start_seconds=1.0,
                end_seconds=2.0,
                id=f"{track_id}-n2",
                source=DataSource.MIDI_IMPORT,
            ),
            ReferenceNote(
                midi_note=64,
                start_seconds=0.5,
                end_seconds=1.5,
                id=f"{track_id}-n3",
                voice=1,
            ),
        ),
        source=DataSource.MIDI_IMPORT,
        extraction_method="fixture",
        validation_state=ValidationState.NEEDS_REVIEW,
        created_at=datetime(2026, 12, 1, tzinfo=UTC),
    )


def make_track(track_id: str = "track-1", *, created_at: datetime | None = None) -> ReferenceTrack:
    moment = created_at or datetime(2026, 12, 1, 12, 0, tzinfo=UTC)
    return ReferenceTrack(
        id=track_id,
        title="Canção de teste",
        artist="Artista",
        bpm=120.0,
        key_signature="C",
        time_signature="4/4",
        audio=make_audio(track_id),
        note_sequence=make_sequence(track_id),
        created_at=moment,
        updated_at=moment,
    )


@pytest.fixture
def repository(tmp_path: Path) -> SqliteReferenceRepository:
    return SqliteReferenceRepository(tmp_path / "references.sqlite3")


def test_create_and_get_preserve_track_audio_and_notes(
    repository: SqliteReferenceRepository,
) -> None:
    track = make_track()

    repository.create(track)
    loaded = repository.get(track.id)

    assert loaded is not None
    assert loaded.id == track.id
    assert loaded.title == track.title
    assert loaded.artist == track.artist
    assert loaded.bpm == pytest.approx(120.0)
    assert loaded.key_signature == "C"
    assert loaded.time_signature == "4/4"
    assert loaded.audio == track.audio
    assert loaded.note_sequence is not None
    assert [note.id for note in loaded.note_sequence.notes] == [
        "track-1-n1",
        "track-1-n3",
        "track-1-n2",
    ]
    assert loaded.note_sequence.notes[2].source is DataSource.MIDI_IMPORT
    assert loaded.note_sequence.validation_state is ValidationState.NEEDS_REVIEW
    assert loaded.note_sequence.duration_seconds == pytest.approx(2.0)


def test_data_survives_a_new_repository_instance(tmp_path: Path) -> None:
    path = tmp_path / "references.sqlite3"
    SqliteReferenceRepository(path).create(make_track())

    reopened = SqliteReferenceRepository(path)

    assert reopened.get("track-1") is not None
    assert reopened.get("track-1").note_sequence is not None  # type: ignore[union-attr]


def test_list_is_ordered_from_newest_to_oldest(repository: SqliteReferenceRepository) -> None:
    first = datetime(2026, 12, 1, tzinfo=UTC)
    repository.create(make_track("old", created_at=first))
    repository.create(make_track("new", created_at=first + timedelta(hours=1)))

    tracks = repository.list()
    assert [track.id for track in tracks] == ["new", "old"]
    assert all(track.note_sequence is None for track in tracks)


def test_update_metadata_persists_changes(repository: SqliteReferenceRepository) -> None:
    track = make_track()
    repository.create(track)

    updated = replace(
        track,
        title="Novo título",
        artist=None,
        bpm=90.0,
        processing_status=ProcessingStatus.NEEDS_REVIEW,
        updated_at=track.updated_at + timedelta(minutes=1),
    )

    assert repository.update_metadata(updated)
    loaded = repository.get(track.id)

    assert loaded is not None
    assert loaded.title == "Novo título"
    assert loaded.artist is None
    assert loaded.bpm == pytest.approx(90.0)
    assert loaded.processing_status is ProcessingStatus.NEEDS_REVIEW


def test_delete_cascades_audio_notes_and_sequence(
    repository: SqliteReferenceRepository,
) -> None:
    track = make_track()
    repository.create(track)

    assert repository.delete(track.id)
    assert repository.get(track.id) is None

    connection = connect_database(repository.database_path)
    try:
        for table in (
            "reference_audio",
            "reference_note_sequences",
            "reference_notes",
        ):
            row = connection.execute(f"SELECT COUNT(*) FROM {table}").fetchone()
            assert row[0] == 0
    finally:
        connection.close()

    assert not repository.delete(track.id)


def test_replace_note_sequence_discards_previous_notes(
    repository: SqliteReferenceRepository,
) -> None:
    track = make_track()
    repository.create(track)

    replacement = ReferenceNoteSequence(
        notes=(ReferenceNote(midi_note=67, start_seconds=0.0, end_seconds=0.5, id="new"),),
        source=DataSource.AUDIO_EXTRACTION,
    )

    assert repository.replace_note_sequence(
        track.id, replacement, updated_at=datetime(2026, 12, 2, tzinfo=UTC)
    )
    loaded = repository.get(track.id)

    assert loaded is not None
    assert loaded.note_sequence is not None
    assert [note.id for note in loaded.note_sequence.notes] == ["new"]
    assert loaded.note_sequence.source is DataSource.AUDIO_EXTRACTION


def test_foreign_keys_are_enforced(repository: SqliteReferenceRepository) -> None:
    repository.ensure_initialized()
    connection = connect_database(repository.database_path)
    try:
        with pytest.raises(sqlite3.IntegrityError):
            connection.execute(
                """
                INSERT INTO reference_notes (
                    id, track_id, position, midi_note, start_seconds, end_seconds,
                    confidence, source, voice
                ) VALUES ('x', 'missing', 0, 60, 0, 1, 1, 'manual', 0)
                """
            )
    finally:
        connection.rollback()
        connection.close()
