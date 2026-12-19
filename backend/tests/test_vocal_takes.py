"""Testes das execuções vocais persistidas (Marco 2.10)."""

from __future__ import annotations

from datetime import UTC, datetime
from io import BytesIO
from pathlib import Path

import numpy as np
import pytest
import soundfile as sf
from fastapi.testclient import TestClient

from app.persistence.database import connect_database, initialize_database
from app.persistence.migrations import MIGRATIONS
from app.persistence.reference_repository import SqliteReferenceRepository
from app.persistence.take_repository import SqliteTakeRepository
from app.reference.models import (
    ReferenceAudio,
    ReferenceTrack,
)
from app.schemas.take import TakePassModel
from app.services.vocal_takes import VocalTakeService, default_take_name
from app.takes.errors import TakeValidationError
from app.takes.models import (
    TakeGap,
    TakeObservation,
    TakePass,
    TakeState,
    VocalTake,
)

ENDPOINT = "/references"
SAMPLE_RATE_HZ = 8000


def make_reference(track_id: str = "track-1") -> ReferenceTrack:
    moment = datetime(2026, 12, 1, 12, 0, tzinfo=UTC)
    return ReferenceTrack(
        id=track_id,
        title="Canção de teste",
        audio=ReferenceAudio(
            original_name="musica.wav",
            format="WAV",
            size_bytes=2048,
            duration_seconds=30.0,
            sample_rate_hz=44100,
            channels=2,
            storage_key=f"{track_id}/audio.wav",
            checksum_sha256="b" * 64,
        ),
        created_at=moment,
        updated_at=moment,
    )


def make_passes() -> tuple[TakePass, ...]:
    return (
        TakePass(
            events=(
                TakeObservation(
                    time_seconds=0.1,
                    raw_hz=440.0,
                    smoothed_hz=441.5,
                    confidence=0.91,
                    voiced=True,
                    state=TakeState.TRACKING,
                ),
                TakeObservation(
                    time_seconds=0.15,
                    raw_hz=None,
                    smoothed_hz=None,
                    confidence=0.2,
                    voiced=False,
                    state=TakeState.QUIET,
                ),
                TakeGap(start_seconds=0.3, end_seconds=0.5),
            )
        ),
        TakePass(
            events=(
                TakeObservation(
                    time_seconds=1.25,
                    raw_hz=493.883,
                    smoothed_hz=493.1,
                    confidence=0.82,
                    voiced=True,
                    state=TakeState.TRACKING,
                ),
            )
        ),
    )


def make_take_payload(**overrides: object) -> dict[str, object]:
    payload: dict[str, object] = {
        "name": "Primeira tentativa",
        "client_token": "token-1",
        "passes": [
            {
                "events": [
                    {
                        "type": "observation",
                        "time_seconds": 0.1,
                        "raw_hz": 440.0,
                        "smoothed_hz": 441.5,
                        "confidence": 0.91,
                        "voiced": True,
                        "state": "tracking",
                    },
                    {
                        "type": "observation",
                        "time_seconds": 0.15,
                        "raw_hz": None,
                        "smoothed_hz": None,
                        "confidence": 0.2,
                        "voiced": False,
                        "state": "quiet",
                    },
                    {"type": "gap", "start_seconds": 0.3, "end_seconds": 0.5},
                ]
            },
            {
                "events": [
                    {
                        "type": "observation",
                        "time_seconds": 1.25,
                        "raw_hz": 493.883,
                        "smoothed_hz": 493.1,
                        "confidence": 0.82,
                        "voiced": True,
                        "state": "tracking",
                    }
                ]
            },
        ],
    }
    payload.update(overrides)
    return payload


def wav_bytes(*, seconds: float = 0.3, frequency_hz: float = 440.0) -> bytes:
    time = np.arange(int(SAMPLE_RATE_HZ * seconds)) / SAMPLE_RATE_HZ
    mono = 0.4 * np.sin(2 * np.pi * frequency_hz * time)
    buffer = BytesIO()
    sf.write(
        buffer,
        np.column_stack((mono, mono)),
        SAMPLE_RATE_HZ,
        format="WAV",
        subtype="PCM_16",
    )
    return buffer.getvalue()


def create_reference(client: TestClient, title: str = "Minha música") -> str:
    response = client.post(
        ENDPOINT,
        data={"title": title},
        files={"audio": ("musica.wav", wav_bytes(), "audio/wav")},
    )
    assert response.status_code == 201
    return response.json()["id"]


def take_url(reference_id: str, take_id: str = "") -> str:
    base = f"{ENDPOINT}/{reference_id}/takes"
    return f"{base}/{take_id}" if take_id else base


def test_observation_rejects_inconsistent_voiced_frames() -> None:
    with pytest.raises(TakeValidationError):
        TakeObservation(
            time_seconds=0.1,
            raw_hz=440.0,
            smoothed_hz=None,
            confidence=0.9,
            voiced=True,
            state=TakeState.TRACKING,
        )
    with pytest.raises(TakeValidationError):
        TakeObservation(
            time_seconds=0.1,
            raw_hz=440.0,
            smoothed_hz=440.0,
            confidence=0.9,
            voiced=False,
            state=TakeState.QUIET,
        )


def test_take_rejects_out_of_order_events_and_invalid_gaps() -> None:
    with pytest.raises(TakeValidationError):
        TakePass(
            events=(
                TakeGap(start_seconds=0.5, end_seconds=0.6),
                TakeObservation(
                    time_seconds=0.4,
                    raw_hz=440.0,
                    smoothed_hz=440.0,
                    confidence=0.9,
                    voiced=True,
                    state=TakeState.TRACKING,
                ),
            )
        )
    with pytest.raises(TakeValidationError):
        TakeGap(start_seconds=0.5, end_seconds=0.5)
    with pytest.raises(TakeValidationError):
        TakePass(
            events=(
                TakeGap(start_seconds=0.2, end_seconds=0.5),
                TakeObservation(
                    time_seconds=0.3,
                    raw_hz=440.0,
                    smoothed_hz=440.0,
                    confidence=0.9,
                    voiced=True,
                    state=TakeState.TRACKING,
                ),
            )
        )
    with pytest.raises(TakeValidationError):
        TakePass(
            events=(
                TakeGap(start_seconds=0.2, end_seconds=0.5),
                TakeGap(start_seconds=0.4, end_seconds=0.6),
            )
        )


def test_analysis_hz_requires_the_smoothed_frame() -> None:
    observation = TakeObservation(
        time_seconds=0.1,
        raw_hz=440.0,
        smoothed_hz=441.5,
        confidence=0.9,
        voiced=True,
        state=TakeState.TRACKING,
    )
    assert observation.display_hz == 440.0
    assert observation.analysis_hz == 441.5


def test_take_practice_range_must_be_complete_and_ordered() -> None:
    with pytest.raises(TakeValidationError):
        VocalTake(
            reference_id="track-1",
            passes=make_passes(),
            name="Só início",
            practice_start_seconds=1.0,
        )
    with pytest.raises(TakeValidationError):
        VocalTake(
            reference_id="track-1",
            passes=make_passes(),
            name="Só fim",
            practice_end_seconds=2.0,
        )
    with pytest.raises(TakeValidationError):
        VocalTake(
            reference_id="track-1",
            passes=make_passes(),
            name="Invertido",
            practice_start_seconds=2.0,
            practice_end_seconds=1.0,
        )
    valid = VocalTake(
        reference_id="track-1",
        passes=make_passes(),
        name="Trecho",
        practice_start_seconds=1.0,
        practice_end_seconds=2.0,
    )
    assert (valid.practice_start_seconds, valid.practice_end_seconds) == (1.0, 2.0)


def test_default_name_uses_utc_timestamp() -> None:
    moment = datetime(2026, 12, 14, 15, 4, tzinfo=UTC)
    assert default_take_name(moment) == "Execução 2026-12-14 15:04 UTC"


def test_repository_round_trips_without_rounding(tmp_path: Path) -> None:
    database = tmp_path / "takes.sqlite3"
    references = SqliteReferenceRepository(database)
    references.create(make_reference())
    takes = SqliteTakeRepository(database)

    take = VocalTake(
        reference_id="track-1",
        passes=make_passes(),
        name="Execução de teste",
        created_at=datetime(2026, 12, 14, 10, 0, tzinfo=UTC),
        id="take-1",
        client_token="token-1",
        practice_start_seconds=1.5,
        practice_end_seconds=2.25,
    )
    assert takes.create(take) is take

    loaded = takes.get("track-1", "take-1")
    assert loaded is not None
    assert loaded.name == "Execução de teste"
    assert loaded.pass_count == 2
    assert loaded.sample_count == 3
    assert loaded.voiced_sample_count == 2
    assert loaded.gap_count == 1
    assert loaded.duration_seconds == pytest.approx(1.25)
    assert loaded.practice_start_seconds == pytest.approx(1.5)
    assert loaded.practice_end_seconds == pytest.approx(2.25)
    assert loaded.summary().practice_end_seconds == pytest.approx(2.25)
    first = loaded.passes[0].events[0]
    assert isinstance(first, TakeObservation)
    assert first.raw_hz == 440.0
    assert first.smoothed_hz == 441.5
    assert first.confidence == 0.91
    gap = loaded.passes[0].events[2]
    assert isinstance(gap, TakeGap)
    assert (gap.start_seconds, gap.end_seconds) == (0.3, 0.5)


def test_list_returns_only_summaries_and_newest_first(tmp_path: Path) -> None:
    database = tmp_path / "takes.sqlite3"
    references = SqliteReferenceRepository(database)
    references.create(make_reference())
    takes = SqliteTakeRepository(database)

    older = VocalTake(
        reference_id="track-1",
        passes=make_passes(),
        name="Antiga",
        created_at=datetime(2026, 12, 14, 9, 0, tzinfo=UTC),
        id="take-old",
    )
    newer = VocalTake(
        reference_id="track-1",
        passes=make_passes(),
        name="Nova",
        created_at=datetime(2026, 12, 14, 10, 0, tzinfo=UTC),
        id="take-new",
    )
    assert takes.create(older) is not None
    assert takes.create(newer) is not None

    summaries = takes.list("track-1")
    assert [summary.id for summary in summaries] == ["take-new", "take-old"]
    assert summaries[0].name == "Nova"
    assert summaries[0].pass_count == 2
    assert summaries[0].sample_count == 3


def test_client_token_makes_save_idempotent(tmp_path: Path) -> None:
    database = tmp_path / "takes.sqlite3"
    references = SqliteReferenceRepository(database)
    references.create(make_reference())
    takes = SqliteTakeRepository(database)
    first = VocalTake(
        reference_id="track-1",
        passes=make_passes(),
        name="Primeira",
        id="take-1",
        client_token="same-token",
    )
    assert takes.create(first) is not None

    second = VocalTake(
        reference_id="track-1",
        passes=make_passes(),
        name="Reenvio",
        id="take-2",
        client_token="same-token",
    )
    saved = takes.create(second)
    assert saved is not None
    assert saved.id == "take-1"
    assert len(takes.list("track-1")) == 1


def test_create_without_reference_returns_none(tmp_path: Path) -> None:
    repository = SqliteTakeRepository(tmp_path / "takes.sqlite3")
    take = VocalTake(reference_id="missing", passes=make_passes(), name="Sem referência")
    assert repository.create(take) is None


def test_create_rolls_back_when_event_write_fails(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    database = tmp_path / "takes.sqlite3"
    references = SqliteReferenceRepository(database)
    references.create(make_reference())
    takes = SqliteTakeRepository(database)
    take = VocalTake(reference_id="track-1", passes=make_passes(), name="Falha")

    def fail(_take: VocalTake) -> list[tuple[object, ...]]:
        raise RuntimeError("falha simulada")

    monkeypatch.setattr(SqliteTakeRepository, "_event_rows", staticmethod(fail))
    with pytest.raises(RuntimeError):
        takes.create(take)

    with connect_database(database) as connection:
        assert connection.execute("SELECT COUNT(*) FROM vocal_takes").fetchone()[0] == 0
        assert connection.execute("SELECT COUNT(*) FROM vocal_take_passes").fetchone()[0] == 0


def test_delete_take_keeps_reference_and_other_takes(tmp_path: Path) -> None:
    database = tmp_path / "takes.sqlite3"
    references = SqliteReferenceRepository(database)
    references.create(make_reference())
    takes = SqliteTakeRepository(database)
    for take_id in ("take-1", "take-2"):
        assert (
            takes.create(
                VocalTake(
                    reference_id="track-1",
                    passes=make_passes(),
                    name=take_id,
                    id=take_id,
                )
            )
            is not None
        )

    assert takes.delete("track-1", "take-1") is True
    assert takes.get("track-1", "take-1") is None
    assert takes.get("track-1", "take-2") is not None
    assert references.get("track-1") is not None


def test_reference_cascade_removes_takes(tmp_path: Path) -> None:
    database = tmp_path / "takes.sqlite3"
    references = SqliteReferenceRepository(database)
    references.create(make_reference())
    takes = SqliteTakeRepository(database)
    assert takes.create(VocalTake(reference_id="track-1", passes=make_passes(), name="A"))

    assert references.delete("track-1") is True

    with connect_database(database) as connection:
        assert connection.execute("SELECT COUNT(*) FROM vocal_takes").fetchone()[0] == 0
        assert connection.execute("SELECT COUNT(*) FROM vocal_take_passes").fetchone()[0] == 0
        assert connection.execute("SELECT COUNT(*) FROM vocal_take_events").fetchone()[0] == 0


def test_migration_upgrades_existing_database_without_touching_references(
    tmp_path: Path,
) -> None:
    database = tmp_path / "legacy.sqlite3"
    connection = connect_database(database)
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
        for migration in MIGRATIONS[:2]:
            for statement in migration.sql.split(";"):
                sql = statement.strip()
                if sql:
                    connection.execute(sql)
            connection.execute(
                "INSERT INTO schema_migrations (version, description, applied_at) VALUES (?, ?, ?)",
                (
                    migration.version,
                    migration.description,
                    datetime(2026, 12, 1, tzinfo=UTC).isoformat(),
                ),
            )
        connection.execute(
            """
            INSERT INTO reference_tracks (
                id, title, artist, bpm, key_signature, time_signature,
                processing_status, data_source, schema_version, created_at, updated_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                "legacy-track",
                "Antiga",
                None,
                None,
                None,
                None,
                "completed",
                "manual",
                1,
                datetime(2026, 12, 1, tzinfo=UTC).isoformat(),
                datetime(2026, 12, 1, tzinfo=UTC).isoformat(),
            ),
        )
        connection.execute(
            """
            INSERT INTO reference_audio (
                track_id, original_name, format, size_bytes, duration_seconds,
                sample_rate_hz, channels, storage_key, checksum_sha256
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                "legacy-track",
                "antiga.wav",
                "WAV",
                1024,
                10.0,
                44100,
                2,
                "legacy-track/audio.wav",
                "c" * 64,
            ),
        )
        connection.commit()
    finally:
        connection.close()

    initialize_database(database)

    connection = connect_database(database)
    try:
        versions = [
            int(row["version"])
            for row in connection.execute("SELECT version FROM schema_migrations")
        ]
        assert versions == [1, 2, 3, 4]
        columns = {
            row["name"] for row in connection.execute("PRAGMA table_info(vocal_takes)").fetchall()
        }
        assert {"practice_start_seconds", "practice_end_seconds"} <= columns
        assert connection.execute("SELECT COUNT(*) FROM reference_tracks").fetchone()[0] == 1
        assert connection.execute("SELECT COUNT(*) FROM reference_audio").fetchone()[0] == 1
        assert connection.execute("SELECT COUNT(*) FROM vocal_takes").fetchone()[0] == 0
    finally:
        connection.close()


def test_migration_4_keeps_existing_takes_without_practice_range(tmp_path: Path) -> None:
    database = tmp_path / "legacy-takes.sqlite3"
    connection = connect_database(database)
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
        for migration in MIGRATIONS[:3]:
            for statement in migration.sql.split(";"):
                sql = statement.strip()
                if sql:
                    connection.execute(sql)
            connection.execute(
                "INSERT INTO schema_migrations (version, description, applied_at) VALUES (?, ?, ?)",
                (
                    migration.version,
                    migration.description,
                    datetime(2026, 12, 1, tzinfo=UTC).isoformat(),
                ),
            )
        connection.execute(
            """
            INSERT INTO reference_tracks (
                id, title, artist, bpm, key_signature, time_signature,
                processing_status, data_source, schema_version, created_at, updated_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                "legacy-track",
                "Antiga",
                None,
                None,
                None,
                None,
                "completed",
                "manual",
                1,
                datetime(2026, 12, 1, tzinfo=UTC).isoformat(),
                datetime(2026, 12, 1, tzinfo=UTC).isoformat(),
            ),
        )
        connection.execute(
            """
            INSERT INTO vocal_takes (
                id, reference_id, name, schema_version, client_token, duration_seconds,
                pass_count, sample_count, voiced_sample_count, gap_count, created_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                "legacy-take",
                "legacy-track",
                "Sem trecho",
                1,
                None,
                1.0,
                1,
                1,
                1,
                0,
                datetime(2026, 12, 1, tzinfo=UTC).isoformat(),
            ),
        )
        connection.execute(
            "INSERT INTO vocal_take_passes (take_id, position) VALUES (?, ?)",
            ("legacy-take", 0),
        )
        connection.commit()
    finally:
        connection.close()

    initialize_database(database)

    connection = connect_database(database)
    try:
        row = connection.execute(
            """
            SELECT practice_start_seconds, practice_end_seconds
            FROM vocal_takes WHERE id = 'legacy-take'
            """
        ).fetchone()
        assert row is not None
        assert row["practice_start_seconds"] is None
        assert row["practice_end_seconds"] is None
    finally:
        connection.close()


def test_api_saves_lists_opens_and_deletes(client: TestClient) -> None:
    reference_id = create_reference(client)

    saved = client.post(take_url(reference_id), json=make_take_payload())
    assert saved.status_code == 201
    detail = saved.json()
    assert detail["name"] == "Primeira tentativa"
    assert detail["reference_id"] == reference_id
    assert detail["pass_count"] == 2
    assert detail["sample_count"] == 3
    assert detail["voiced_sample_count"] == 2
    assert detail["gap_count"] == 1
    assert detail["schema_version"] == 1
    assert len(detail["passes"]) == 2
    assert detail["passes"][0]["events"][0]["type"] == "observation"
    assert detail["passes"][0]["events"][2]["type"] == "gap"

    listing = client.get(take_url(reference_id))
    assert listing.status_code == 200
    body = listing.json()
    assert body["total"] == 1
    assert body["items"][0]["id"] == detail["id"]
    assert "passes" not in body["items"][0]
    assert "created_at" in body["items"][0]

    opened = client.get(take_url(reference_id, detail["id"]))
    assert opened.status_code == 200
    assert opened.json()["passes"] == detail["passes"]

    assert client.delete(take_url(reference_id, detail["id"])).status_code == 204
    assert client.get(take_url(reference_id, detail["id"])).status_code == 404
    assert client.get(take_url(reference_id)).json()["total"] == 0
    assert client.get(f"{ENDPOINT}/{reference_id}").status_code == 200


def test_api_persists_practiced_excerpt_in_list_and_detail(client: TestClient) -> None:
    reference_id = create_reference(client)
    payload = make_take_payload(practice_start_seconds=12.5, practice_end_seconds=14.75)
    saved = client.post(take_url(reference_id), json=payload)
    assert saved.status_code == 201
    detail = saved.json()
    assert detail["practice_start_seconds"] == pytest.approx(12.5)
    assert detail["practice_end_seconds"] == pytest.approx(14.75)

    listing = client.get(take_url(reference_id)).json()
    item = listing["items"][0]
    assert item["practice_start_seconds"] == pytest.approx(12.5)
    assert item["practice_end_seconds"] == pytest.approx(14.75)

    opened = client.get(take_url(reference_id, detail["id"])).json()
    assert opened["practice_start_seconds"] == pytest.approx(12.5)
    assert opened["practice_end_seconds"] == pytest.approx(14.75)


def test_api_rejects_incomplete_practice_range_without_persisting(client: TestClient) -> None:
    reference_id = create_reference(client)
    response = client.post(
        take_url(reference_id),
        json=make_take_payload(practice_start_seconds=12.5),
    )
    assert response.status_code == 400
    assert response.json()["error"]["code"] == "invalid_take"
    assert client.get(take_url(reference_id)).json()["total"] == 0


def test_api_empty_name_falls_back_to_timestamp(client: TestClient) -> None:
    reference_id = create_reference(client)
    payload = make_take_payload(name="   ")
    response = client.post(take_url(reference_id), json=payload)
    assert response.status_code == 201
    name = response.json()["name"]
    assert name.startswith("Execução ")
    assert name.endswith(" UTC")


def test_api_rejects_invalid_takes_without_persisting(client: TestClient) -> None:
    reference_id = create_reference(client)

    out_of_order = make_take_payload()
    out_of_order["passes"] = [
        {
            "events": [
                {"type": "gap", "start_seconds": 0.8, "end_seconds": 0.9},
                {
                    "type": "observation",
                    "time_seconds": 0.2,
                    "raw_hz": 440.0,
                    "smoothed_hz": 440.0,
                    "confidence": 0.9,
                    "voiced": True,
                    "state": "tracking",
                },
            ]
        }
    ]
    response = client.post(take_url(reference_id), json=out_of_order)
    assert response.status_code == 400
    assert response.json()["error"]["code"] == "invalid_take"

    inconsistent = make_take_payload()
    inconsistent["passes"] = [
        {
            "events": [
                {
                    "type": "observation",
                    "time_seconds": 0.2,
                    "raw_hz": 440.0,
                    "smoothed_hz": None,
                    "confidence": 0.9,
                    "voiced": True,
                    "state": "tracking",
                }
            ]
        }
    ]
    response = client.post(take_url(reference_id), json=inconsistent)
    assert response.status_code == 400
    assert response.json()["error"]["code"] == "invalid_take"

    empty = client.post(take_url(reference_id), json={"passes": []})
    assert empty.status_code == 422
    assert empty.json()["error"]["code"] == "validation_error"

    assert client.get(take_url(reference_id)).json()["total"] == 0


def test_api_handles_missing_reference_and_take(client: TestClient) -> None:
    assert client.get(take_url("missing")).status_code == 404
    assert client.post(take_url("missing"), json=make_take_payload()).status_code == 404
    assert client.get(take_url("missing", "take-1")).status_code == 404
    assert client.delete(take_url("missing", "take-1")).status_code == 404

    reference_id = create_reference(client)
    missing_take = client.get(take_url(reference_id, "missing"))
    assert missing_take.status_code == 404
    assert missing_take.json()["error"]["code"] == "take_not_found"
    assert client.delete(take_url(reference_id, "missing")).status_code == 404


def test_api_take_belongs_to_its_reference(client: TestClient) -> None:
    first = create_reference(client, "Primeira")
    second = create_reference(client, "Segunda")
    take = client.post(take_url(first), json=make_take_payload()).json()

    assert client.get(take_url(second, take["id"])).status_code == 404
    assert client.delete(take_url(second, take["id"])).status_code == 404
    assert client.get(take_url(first, take["id"])).status_code == 200


def test_api_idempotent_token_and_independent_delete(client: TestClient) -> None:
    reference_id = create_reference(client)
    first = client.post(take_url(reference_id), json=make_take_payload()).json()
    duplicate = client.post(
        take_url(reference_id),
        json=make_take_payload(name="Outro nome", client_token="token-1"),
    )
    assert duplicate.status_code == 201
    assert duplicate.json()["id"] == first["id"]
    assert client.get(take_url(reference_id)).json()["total"] == 1

    second = client.post(
        take_url(reference_id),
        json=make_take_payload(name="Segunda", client_token="token-2"),
    ).json()
    assert client.delete(take_url(reference_id, first["id"])).status_code == 204
    listing = client.get(take_url(reference_id)).json()
    assert [item["id"] for item in listing["items"]] == [second["id"]]

    client.delete(f"{ENDPOINT}/{reference_id}")
    assert client.get(take_url(reference_id)).status_code == 404


def test_schema_accepts_discriminated_events() -> None:
    passage = TakePassModel.model_validate(make_take_payload()["passes"][0])
    domain = passage.events[0]
    assert domain.type == "observation"


def test_service_defaults_name_and_lists(tmp_path: Path) -> None:
    database = tmp_path / "takes.sqlite3"
    references = SqliteReferenceRepository(database)
    references.create(make_reference())
    service = VocalTakeService(
        SqliteTakeRepository(database),
        clock=lambda: datetime(2026, 12, 14, 15, 4, tzinfo=UTC),
    )

    take = service.save_take("track-1", passes=make_passes())
    assert take.name == "Execução 2026-12-14 15:04 UTC"
    assert [summary.id for summary in service.list_takes("track-1")] == [take.id]
