"""Testes do modelo de domínio das músicas de referência."""

from __future__ import annotations

from datetime import UTC, datetime, timedelta

import pytest

from app.reference.errors import ReferenceValidationError
from app.reference.models import (
    SCHEMA_VERSION,
    DataSource,
    ProcessingStatus,
    ReferenceAudio,
    ReferenceNote,
    ReferenceNoteSequence,
    ReferenceTrack,
    ValidationState,
)

CHECKSUM = "a" * 64


def make_audio(**overrides: object) -> ReferenceAudio:
    values: dict[str, object] = {
        "original_name": "musica.wav",
        "format": "wav",
        "size_bytes": 1024,
        "duration_seconds": 12.5,
        "sample_rate_hz": 44100,
        "channels": 2,
        "storage_key": "track-1/audio.wav",
        "checksum_sha256": CHECKSUM,
    }
    values.update(overrides)
    return ReferenceAudio(**values)  # type: ignore[arg-type]


def make_track(**overrides: object) -> ReferenceTrack:
    now = datetime(2026, 12, 1, 12, 0, tzinfo=UTC)
    values: dict[str, object] = {
        "id": "track-1",
        "title": "Canção de teste",
        "artist": "Artista",
        "audio": make_audio(),
        "created_at": now,
        "updated_at": now,
    }
    values.update(overrides)
    return ReferenceTrack(**values)  # type: ignore[arg-type]


def test_audio_normalizes_format_and_keeps_original_name() -> None:
    audio = make_audio(format=" wav ")

    assert audio.format == "WAV"
    assert audio.original_name == "musica.wav"


@pytest.mark.parametrize(
    "overrides",
    [
        {"original_name": "   "},
        {"size_bytes": 0},
        {"duration_seconds": 0},
        {"duration_seconds": float("nan")},
        {"sample_rate_hz": 0},
        {"channels": 3},
        {"checksum_sha256": "abc"},
        {"storage_key": "../escape.wav"},
        {"storage_key": "/absolute.wav"},
        {"storage_key": r"folder\audio.wav"},
    ],
)
def test_audio_rejects_invalid_metadata(overrides: dict[str, object]) -> None:
    with pytest.raises(ReferenceValidationError):
        make_audio(**overrides)


def test_note_derives_name_octave_frequency_and_duration() -> None:
    note = ReferenceNote(midi_note=69, start_seconds=1.0, end_seconds=2.25)

    assert note.name == "A"
    assert note.octave == 4
    assert note.label == "A4"
    assert note.frequency_hz == pytest.approx(440.0)
    assert note.duration_seconds == pytest.approx(1.25)
    assert note.source is DataSource.MANUAL
    assert note.voice == 0


@pytest.mark.parametrize(
    "kwargs",
    [
        {"midi_note": -1, "start_seconds": 0.0, "end_seconds": 1.0},
        {"midi_note": 128, "start_seconds": 0.0, "end_seconds": 1.0},
        {"midi_note": 60, "start_seconds": -0.1, "end_seconds": 1.0},
        {"midi_note": 60, "start_seconds": 1.0, "end_seconds": 1.0},
        {"midi_note": 60, "start_seconds": 1.0, "end_seconds": 0.9},
        {"midi_note": 60, "start_seconds": 0.0, "end_seconds": 1.0, "confidence": 1.1},
        {"midi_note": 60, "start_seconds": 0.0, "end_seconds": 1.0, "voice": -1},
    ],
)
def test_note_rejects_invalid_values(kwargs: dict[str, object]) -> None:
    with pytest.raises(ReferenceValidationError):
        ReferenceNote(**kwargs)  # type: ignore[arg-type]


def test_sequence_preserves_repeated_notes_and_orders_by_time() -> None:
    later = ReferenceNote(midi_note=60, start_seconds=2.0, end_seconds=3.0, id="later")
    first_a = ReferenceNote(midi_note=69, start_seconds=0.0, end_seconds=1.0, id="a1")
    second_a = ReferenceNote(
        midi_note=69,
        start_seconds=1.0,
        end_seconds=2.0,
        id="a2",
        source=DataSource.MIDI_IMPORT,
    )

    sequence = ReferenceNoteSequence(
        notes=(later, second_a, first_a),
        source=DataSource.MIDI_IMPORT,
        extraction_method="midi",
        validation_state=ValidationState.REVIEWED,
    )

    assert [note.id for note in sequence.notes] == ["a1", "a2", "later"]
    assert sequence.notes[0].midi_note == sequence.notes[1].midi_note == 69
    assert sequence.notes[1].source is DataSource.MIDI_IMPORT
    assert sequence.duration_seconds == pytest.approx(3.0)
    assert sequence.source is DataSource.MIDI_IMPORT
    assert sequence.extraction_method == "midi"
    assert sequence.validation_state is ValidationState.REVIEWED


def test_sequence_allows_simultaneous_notes_from_different_voices() -> None:
    sequence = ReferenceNoteSequence(
        notes=(
            ReferenceNote(midi_note=60, start_seconds=0.0, end_seconds=2.0, voice=0),
            ReferenceNote(midi_note=64, start_seconds=0.0, end_seconds=2.0, voice=1),
        )
    )

    assert len(sequence.notes) == 2
    assert sequence.duration_seconds == pytest.approx(2.0)


def test_empty_sequence_has_zero_duration() -> None:
    sequence = ReferenceNoteSequence()

    assert sequence.notes == ()
    assert sequence.is_empty
    assert sequence.duration_seconds == 0.0


def test_track_exposes_audio_duration_and_defaults() -> None:
    track = make_track()

    assert track.duration_seconds == pytest.approx(12.5)
    assert track.schema_version == SCHEMA_VERSION
    assert track.processing_status is ProcessingStatus.PENDING
    assert track.data_source is DataSource.MANUAL
    assert track.note_sequence is None
    assert not track.has_notes


def test_track_has_notes_when_sequence_is_not_empty() -> None:
    sequence = ReferenceNoteSequence(
        notes=(ReferenceNote(midi_note=60, start_seconds=0.0, end_seconds=1.0),),
        source=DataSource.AUDIO_EXTRACTION,
    )

    track = make_track(note_sequence=sequence)

    assert track.has_notes
    assert track.note_sequence is sequence


@pytest.mark.parametrize(
    "overrides",
    [
        {"title": "   "},
        {"bpm": 0},
        {"bpm": 401},
        {"bpm": float("inf")},
        {"audio": object()},
        {"schema_version": 0},
        {"updated_at": datetime(2026, 11, 1, tzinfo=UTC)},
        {"created_at": datetime(2026, 12, 1)},
        {"note_sequence": object()},
        {"processing_status": "pending"},
    ],
)
def test_track_rejects_invalid_values(overrides: dict[str, object]) -> None:
    with pytest.raises(ReferenceValidationError):
        make_track(**overrides)


def test_track_accepts_unknown_metadata_as_none() -> None:
    track = make_track(artist=None, bpm=None, key_signature=None, time_signature=None)

    assert track.artist is None
    assert track.bpm is None
    assert track.key_signature is None
    assert track.time_signature is None


def test_track_updates_cannot_move_time_backwards() -> None:
    track = make_track()
    with pytest.raises(ReferenceValidationError):
        make_track(updated_at=track.created_at - timedelta(seconds=1))
