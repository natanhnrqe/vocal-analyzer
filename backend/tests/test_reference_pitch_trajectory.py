"""Testes da trajetória vocal contínua persistida nas referências."""

from __future__ import annotations

import sqlite3
from datetime import UTC, datetime
from io import BytesIO
from pathlib import Path

import numpy as np
import pytest
import soundfile as sf
from fastapi.testclient import TestClient
from pydantic import ValidationError

from app.persistence.database import connect_database
from app.persistence.migrations import MIGRATIONS
from app.persistence.reference_repository import SqliteReferenceRepository
from app.reference.errors import ReferenceValidationError
from app.reference.models import (
    DataSource,
    PitchSample,
    PitchTrajectory,
    ReferenceAudio,
    ReferenceNote,
    ReferenceNoteSequence,
    ReferenceTrack,
)
from app.schemas.reference import ReferencePitchSampleModel

ENDPOINT = "/references"
SAMPLE_RATE_HZ = 8000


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
        ),
        source=DataSource.AUDIO_EXTRACTION,
        extraction_method="fixture",
    )


def make_track(track_id: str = "track-1") -> ReferenceTrack:
    now = datetime(2026, 12, 3, 12, 0, tzinfo=UTC)
    return ReferenceTrack(
        id=track_id,
        title="Canção de teste",
        audio=make_audio(track_id),
        note_sequence=make_sequence(track_id),
        created_at=now,
        updated_at=now,
    )


def make_trajectory() -> PitchTrajectory:
    return PitchTrajectory(
        samples=(
            PitchSample(time_seconds=0.0, frequency_hz=440.0, confidence=0.91),
            PitchSample(time_seconds=0.0116, frequency_hz=None, confidence=0.08),
            PitchSample(time_seconds=0.0232, frequency_hz=441.4375, confidence=0.77),
            PitchSample(time_seconds=0.0348, frequency_hz=442.0, confidence=0.21),
        ),
        extraction_method="librosa.pyin fixture",
        created_at=datetime(2026, 12, 3, 12, 5, tzinfo=UTC),
    )


@pytest.fixture
def repository(tmp_path: Path) -> SqliteReferenceRepository:
    return SqliteReferenceRepository(tmp_path / "references.sqlite3")


def persist_trajectory(
    repository: SqliteReferenceRepository,
    track: ReferenceTrack,
    trajectory: PitchTrajectory,
) -> None:
    assert repository.replace_note_sequence(
        track.id,
        make_sequence(track.id),
        updated_at=datetime(2026, 12, 3, 12, 10, tzinfo=UTC),
        pitch_trajectory=trajectory,
        replace_pitch_trajectory=True,
    )


def test_pitch_sample_keeps_raw_frequency_and_validates_confidence() -> None:
    sample = PitchSample(time_seconds=1.25, frequency_hz=440.5, confidence=0.33)

    assert sample.voiced
    assert sample.time_seconds == 1.25
    assert sample.frequency_hz == 440.5

    silence = PitchSample(time_seconds=1.26, frequency_hz=None, confidence=0.0)
    assert not silence.voiced


@pytest.mark.parametrize(
    "kwargs",
    [
        {"time_seconds": -0.1, "frequency_hz": 440.0, "confidence": 0.5},
        {"time_seconds": 0.0, "frequency_hz": 0.0, "confidence": 0.5},
        {"time_seconds": 0.0, "frequency_hz": 440.0, "confidence": 1.5},
        {"time_seconds": float("nan"), "frequency_hz": 440.0, "confidence": 0.5},
    ],
)
def test_pitch_sample_rejects_invalid_values(kwargs: dict[str, object]) -> None:
    with pytest.raises(ReferenceValidationError):
        PitchSample(**kwargs)  # type: ignore[arg-type]


def test_trajectory_rejects_out_of_order_samples() -> None:
    with pytest.raises(ReferenceValidationError):
        PitchTrajectory(
            samples=(
                PitchSample(time_seconds=0.2, frequency_hz=440.0, confidence=0.9),
                PitchSample(time_seconds=0.1, frequency_hz=441.0, confidence=0.9),
            )
        )


def test_repository_round_trips_trajectory_without_rounding(
    repository: SqliteReferenceRepository,
) -> None:
    track = make_track()
    repository.create(track)
    trajectory = make_trajectory()

    persist_trajectory(repository, track, trajectory)
    loaded = repository.get_pitch_trajectory(track.id)

    assert loaded is not None
    assert loaded.source is DataSource.AUDIO_EXTRACTION
    assert loaded.extraction_method == "librosa.pyin fixture"
    assert loaded.created_at == trajectory.created_at
    assert loaded.duration_seconds == pytest.approx(0.0348)
    assert [sample.time_seconds for sample in loaded.samples] == [
        0.0,
        0.0116,
        0.0232,
        0.0348,
    ]
    assert loaded.samples[0].frequency_hz == 440.0
    assert loaded.samples[1].frequency_hz is None
    assert loaded.samples[2].frequency_hz == 441.4375
    assert [sample.confidence for sample in loaded.samples] == pytest.approx(
        [0.91, 0.08, 0.77, 0.21]
    )
    assert len(loaded.voiced_samples) == 3


def test_note_edits_preserve_the_existing_trajectory(
    repository: SqliteReferenceRepository,
) -> None:
    track = make_track()
    repository.create(track)
    persist_trajectory(repository, track, make_trajectory())

    updated_sequence = ReferenceNoteSequence(
        notes=(ReferenceNote(midi_note=62, start_seconds=0.0, end_seconds=0.5, id="edited"),),
        source=DataSource.AUDIO_EXTRACTION,
        extraction_method="fixture",
    )
    assert repository.replace_note_sequence(
        track.id, updated_sequence, updated_at=datetime(2026, 12, 3, 13, 0, tzinfo=UTC)
    )

    loaded = repository.get_pitch_trajectory(track.id)
    assert loaded is not None
    assert len(loaded.samples) == 4


def test_replacing_trajectory_discards_previous_samples(
    repository: SqliteReferenceRepository,
) -> None:
    track = make_track()
    repository.create(track)
    persist_trajectory(repository, track, make_trajectory())

    replacement = PitchTrajectory(
        samples=(PitchSample(time_seconds=0.0, frequency_hz=220.0, confidence=0.9),)
    )
    assert repository.replace_note_sequence(
        track.id,
        make_sequence(track.id),
        updated_at=datetime(2026, 12, 3, 13, 0, tzinfo=UTC),
        pitch_trajectory=replacement,
        replace_pitch_trajectory=True,
    )

    loaded = repository.get_pitch_trajectory(track.id)
    assert loaded is not None
    assert len(loaded.samples) == 1
    assert loaded.samples[0].frequency_hz == 220.0


def test_reference_without_trajectory_returns_none(
    repository: SqliteReferenceRepository,
) -> None:
    track = make_track()
    repository.create(track)

    assert repository.get_pitch_trajectory(track.id) is None
    assert repository.get_pitch_trajectory("missing") is None


def test_delete_cascades_trajectory_and_samples(
    repository: SqliteReferenceRepository,
) -> None:
    track = make_track()
    repository.create(track)
    persist_trajectory(repository, track, make_trajectory())

    assert repository.delete(track.id)

    connection = connect_database(repository.database_path)
    try:
        for table in (
            "reference_pitch_trajectories",
            "reference_pitch_samples",
        ):
            row = connection.execute(f"SELECT COUNT(*) FROM {table}").fetchone()
            assert row[0] == 0
    finally:
        connection.close()


def test_migration_upgrades_a_version_one_database(tmp_path: Path) -> None:
    path = tmp_path / "legacy.sqlite3"
    connection = sqlite3.connect(path)
    try:
        connection.execute(
            """
            CREATE TABLE schema_migrations (
                version INTEGER PRIMARY KEY,
                description TEXT NOT NULL,
                applied_at TEXT NOT NULL
            )
            """
        )
        for statement in MIGRATIONS[0].sql.split(";"):
            sql = statement.strip()
            if sql:
                connection.execute(sql)
        connection.execute(
            "INSERT INTO schema_migrations (version, description, applied_at) VALUES (?, ?, ?)",
            (1, MIGRATIONS[0].description, datetime(2026, 12, 1, tzinfo=UTC).isoformat()),
        )
        connection.execute(
            """
            INSERT INTO reference_tracks (
                id, title, artist, bpm, key_signature, time_signature,
                processing_status, data_source, schema_version, created_at, updated_at
            ) VALUES ('legacy', 'Antiga', NULL, NULL, NULL, NULL, 'pending', 'manual', 1, ?, ?)
            """,
            (
                datetime(2026, 12, 1, tzinfo=UTC).isoformat(),
                datetime(2026, 12, 1, tzinfo=UTC).isoformat(),
            ),
        )
        connection.execute(
            """
            INSERT INTO reference_audio (
                track_id, original_name, format, size_bytes, duration_seconds,
                sample_rate_hz, channels, storage_key, checksum_sha256
            ) VALUES ('legacy', 'antiga.wav', 'WAV', 1024, 10.0, 44100, 2,
                      'legacy/audio.wav', ?)
            """,
            ("c" * 64,),
        )
        connection.commit()
    finally:
        connection.close()

    repository = SqliteReferenceRepository(path)
    legacy = repository.get("legacy")

    assert legacy is not None
    assert legacy.title == "Antiga"
    assert repository.get_pitch_trajectory("legacy") is None

    connection = connect_database(path)
    try:
        versions = {
            row["version"]
            for row in connection.execute("SELECT version FROM schema_migrations").fetchall()
        }
        tables = {
            row["name"]
            for row in connection.execute(
                "SELECT name FROM sqlite_master WHERE type = 'table'"
            ).fetchall()
        }
    finally:
        connection.close()

    assert versions == {migration.version for migration in MIGRATIONS}
    assert {"reference_pitch_trajectories", "reference_pitch_samples"} <= tables
    assert {"vocal_takes", "vocal_take_passes", "vocal_take_events"} <= tables


def test_schema_rejects_invalid_sample_values() -> None:
    with pytest.raises(ValidationError):
        ReferencePitchSampleModel(time_seconds=-1.0, frequency_hz=440.0, confidence=0.5)
    with pytest.raises(ValidationError):
        ReferencePitchSampleModel(time_seconds=1.0, frequency_hz=0.0, confidence=0.5)
    with pytest.raises(ValidationError):
        ReferencePitchSampleModel(time_seconds=1.0, frequency_hz=440.0, confidence=2.0)


def wav_bytes(*, seconds: float = 0.8, frequency_hz: float = 440.0) -> bytes:
    time = np.arange(int(SAMPLE_RATE_HZ * seconds)) / SAMPLE_RATE_HZ
    mono = 0.4 * np.sin(2 * np.pi * frequency_hz * time)
    buffer = BytesIO()
    sf.write(buffer, mono, SAMPLE_RATE_HZ, format="WAV", subtype="PCM_16")
    return buffer.getvalue()


def create_reference(client: TestClient) -> dict[str, object]:
    response = client.post(
        ENDPOINT,
        data={"title": "Música de teste"},
        files={"audio": ("musica.wav", wav_bytes(), "audio/wav")},
    )
    assert response.status_code == 201
    return response.json()


def test_trajectory_endpoint_returns_null_before_extraction(client: TestClient) -> None:
    created = create_reference(client)

    response = client.get(f"{ENDPOINT}/{created['id']}/pitch-trajectory")

    assert response.status_code == 200
    assert response.json() is None


def test_trajectory_endpoint_returns_persisted_samples(client: TestClient) -> None:
    created = create_reference(client)
    settings = client.app.state.settings  # type: ignore[attr-defined]
    repository = SqliteReferenceRepository(settings.database_path)
    persist_trajectory(repository, make_track(str(created["id"])), make_trajectory())

    response = client.get(f"{ENDPOINT}/{created['id']}/pitch-trajectory")

    assert response.status_code == 200
    body = response.json()
    assert body["source"] == "audio_extraction"
    assert body["extraction_method"] == "librosa.pyin fixture"
    assert body["duration_seconds"] == pytest.approx(0.0348)
    assert body["voiced_sample_count"] == 3
    assert body["samples"][1]["frequency_hz"] is None
    assert body["samples"][2]["frequency_hz"] == 441.4375
    assert body["samples"][3]["confidence"] == pytest.approx(0.21)


def test_trajectory_endpoint_returns_404_for_missing_reference(client: TestClient) -> None:
    response = client.get(f"{ENDPOINT}/missing/pitch-trajectory")

    assert response.status_code == 404
    assert response.json()["error"]["code"] == "reference_not_found"


def test_extraction_persists_the_analyzed_trajectory(client: TestClient) -> None:
    created = create_reference(client)

    extraction = client.post(f"{ENDPOINT}/{created['id']}/notes/extract")
    assert extraction.status_code == 200

    response = client.get(f"{ENDPOINT}/{created['id']}/pitch-trajectory")
    assert response.status_code == 200
    body = response.json()

    assert body["source"] == "audio_extraction"
    assert body["extraction_method"]
    assert body["voiced_sample_count"] > 0
    samples = body["samples"]
    assert len(samples) >= body["voiced_sample_count"]
    times = [sample["time_seconds"] for sample in samples]
    assert times == sorted(times)
    assert len(set(times)) == len(times)
    voiced = [sample["frequency_hz"] for sample in samples if sample["frequency_hz"] is not None]
    assert all(frequency > 0 for frequency in voiced)
    assert body["duration_seconds"] == pytest.approx(times[-1])


def test_extract_only_pitch_preserves_reviewed_notes_and_previous_pitch_on_failure(
    client: TestClient,
) -> None:
    created = create_reference(client)
    base = f"{ENDPOINT}/{created['id']}"
    assert client.post(f"{base}/notes/extract").status_code == 200
    reviewed = client.post(f"{base}/notes/review").json()
    assert reviewed["note_sequence"]["validation_state"] == "reviewed"

    # Simulate a reference reviewed before pitch trajectories were persisted.
    settings = client.app.state.settings  # type: ignore[attr-defined]
    with sqlite3.connect(settings.database_path) as connection:
        connection.execute("PRAGMA foreign_keys = ON")
        connection.execute(
            "DELETE FROM reference_pitch_trajectories WHERE track_id = ?", (created["id"],)
        )
    assert client.get(f"{base}/pitch-trajectory").json() is None

    response = client.post(f"{base}/pitch-trajectory")
    assert response.status_code == 200
    trajectory = response.json()
    assert trajectory["voiced_sample_count"] > 0
    assert client.get(base).json() == reviewed
    assert client.get(f"{base}/pitch-trajectory").json() == trajectory

    failed = client.post(
        f"{base}/pitch-trajectory?source=stem",
        files={"vocal": ("curto.wav", wav_bytes(seconds=0.4), "audio/wav")},
    )
    assert failed.status_code == 422
    assert client.get(f"{base}/pitch-trajectory").json() == trajectory
    assert client.get(base).json() == reviewed
