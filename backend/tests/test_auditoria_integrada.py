"""Testes integrados e de regressão da auditoria do Marco 2.14."""

from __future__ import annotations

import sqlite3
import threading
from datetime import UTC, datetime
from io import BytesIO
from pathlib import Path

import numpy as np
import pytest
import soundfile as sf
from fastapi.testclient import TestClient

from app.core.config import Settings
from app.main import create_app
from app.persistence import migrations as migrations_module
from app.persistence.database import connect_database, initialize_database
from app.persistence.migrations import MIGRATIONS, Migration
from app.persistence.reference_repository import SqliteReferenceRepository
from app.persistence.take_repository import SqliteTakeRepository
from app.reference.models import (
    DataSource,
    PitchSample,
    PitchTrajectory,
    ReferenceAudio,
    ReferenceNote,
    ReferenceNoteSequence,
    ReferenceTrack,
)
from app.services.vocal_takes import VocalTakeService
from app.takes.models import TakeGap, TakeObservation, TakePass, TakeState

ENDPOINT = "/references"
SAMPLE_RATE_HZ = 8000


def wav_bytes(*, seconds: float = 0.8, frequency_hz: float = 440.0) -> bytes:
    time = np.arange(int(SAMPLE_RATE_HZ * seconds)) / SAMPLE_RATE_HZ
    mono = 0.4 * np.sin(2 * np.pi * frequency_hz * time)
    buffer = BytesIO()
    sf.write(buffer, mono, SAMPLE_RATE_HZ, format="WAV", subtype="PCM_16")
    return buffer.getvalue()


def tracking(time_seconds: float, hz: float, raw_hz: float | None = None) -> dict[str, object]:
    return {
        "type": "observation",
        "time_seconds": time_seconds,
        "raw_hz": raw_hz if raw_hz is not None else hz,
        "smoothed_hz": hz,
        "confidence": 0.9,
        "voiced": True,
        "state": "tracking",
    }


def quiet(time_seconds: float) -> dict[str, object]:
    return {
        "type": "observation",
        "time_seconds": time_seconds,
        "raw_hz": None,
        "smoothed_hz": None,
        "confidence": 0.2,
        "voiced": False,
        "state": "quiet",
    }


def take_payload(*, token: str, name: str, practice: bool = False) -> dict[str, object]:
    payload: dict[str, object] = {
        "name": name,
        "client_token": token,
        "passes": [
            {
                "events": [
                    tracking(0.1, 441.5, 440.0),
                    quiet(0.15),
                    {"type": "gap", "start_seconds": 0.25, "end_seconds": 0.35},
                    tracking(0.4, 493.1, 493.883),
                ]
            },
            {"events": [tracking(0.55, 330.0)]},
        ],
    }
    if practice:
        payload["practice_start_seconds"] = 0.05
        payload["practice_end_seconds"] = 0.6
    return payload


def make_repository_track(track_id: str = "track-1") -> ReferenceTrack:
    moment = datetime(2026, 12, 1, 12, 0, tzinfo=UTC)
    return ReferenceTrack(
        id=track_id,
        title="Canção antiga",
        artist="Voz",
        bpm=90.0,
        key_signature="C",
        time_signature="4/4",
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
        note_sequence=ReferenceNoteSequence(
            notes=(
                ReferenceNote(
                    midi_note=60,
                    start_seconds=0.0,
                    end_seconds=1.0,
                    id="nota-antiga",
                ),
            ),
            source=DataSource.AUDIO_EXTRACTION,
            extraction_method="fixture",
        ),
        created_at=moment,
        updated_at=moment,
    )


def test_fluxo_integrado_importar_extrair_salvar_reabrir_e_excluir_em_cascata(
    tmp_path: Path,
) -> None:
    settings = Settings(
        environment="test",
        cors_origins=["http://localhost:5173"],
        database_path=tmp_path / "integrado.sqlite3",
        reference_audio_dir=tmp_path / "reference_audio",
    )
    original_bytes = wav_bytes()

    with TestClient(create_app(settings)) as first:
        created = first.post(
            ENDPOINT,
            data={"title": "Música integrada", "artist": "Auditoria"},
            files={"audio": ("../../creep.wav", original_bytes, "audio/wav")},
        )
        assert created.status_code == 201
        track = created.json()
        reference_id = track["id"]
        assert track["audio"]["original_name"] == "creep.wav"
        stored_audio = list(settings.reference_audio_dir.rglob("*"))
        stored_files = [path for path in stored_audio if path.is_file()]
        assert len(stored_files) == 1
        assert stored_files[0].read_bytes() == original_bytes

        extracted = first.post(f"{ENDPOINT}/{reference_id}/notes/extract")
        assert extracted.status_code == 200
        body = extracted.json()
        assert body["processing_status"] == "needs_review"
        assert body["note_sequence"]["notes"]
        assert body["note_sequence"]["source"] == "audio_extraction"

        trajectory = first.get(f"{ENDPOINT}/{reference_id}/pitch-trajectory")
        assert trajectory.status_code == 200
        trajectory_body = trajectory.json()
        assert trajectory_body is not None
        assert trajectory_body["samples"]
        times = [sample["time_seconds"] for sample in trajectory_body["samples"]]
        assert times == sorted(times)
        assert len(set(times)) == len(times)
        assert trajectory_body["source"] == "audio_extraction"
        assert trajectory_body["extraction_method"].startswith("librosa.")
        assert first.get(f"{ENDPOINT}/{reference_id}/audio").content == original_bytes

        saved_one = first.post(
            f"{ENDPOINT}/{reference_id}/takes",
            json=take_payload(token="token-a", name="Primeira", practice=True),
        )
        assert saved_one.status_code == 201
        detail_one = saved_one.json()
        assert detail_one["practice_start_seconds"] == pytest.approx(0.05)
        assert detail_one["practice_end_seconds"] == pytest.approx(0.6)
        assert detail_one["passes"][0]["events"][0]["raw_hz"] == 440.0
        assert detail_one["passes"][0]["events"][0]["smoothed_hz"] == 441.5

        duplicate = first.post(
            f"{ENDPOINT}/{reference_id}/takes",
            json=take_payload(token="token-a", name="Reenvio", practice=True),
        )
        assert duplicate.status_code == 201
        assert duplicate.json()["id"] == detail_one["id"]

        saved_two = first.post(
            f"{ENDPOINT}/{reference_id}/takes",
            json=take_payload(token="token-b", name="Segunda"),
        )
        assert saved_two.status_code == 201
        detail_two = saved_two.json()
        listing = first.get(f"{ENDPOINT}/{reference_id}/takes").json()
        assert listing["total"] == 2
        assert {item["id"] for item in listing["items"]} == {
            detail_one["id"],
            detail_two["id"],
        }

    with TestClient(create_app(settings)) as restarted:
        reopened = restarted.get(f"{ENDPOINT}/{reference_id}")
        assert reopened.status_code == 200
        assert reopened.json()["title"] == "Música integrada"

        reopened_trajectory = restarted.get(f"{ENDPOINT}/{reference_id}/pitch-trajectory")
        assert reopened_trajectory.status_code == 200
        assert reopened_trajectory.json() == trajectory_body

        reopened_take = restarted.get(f"{ENDPOINT}/{reference_id}/takes/{detail_one['id']}")
        assert reopened_take.status_code == 200
        assert reopened_take.json()["passes"] == detail_one["passes"]
        assert reopened_take.json()["practice_start_seconds"] == pytest.approx(0.05)

        deleted_take = restarted.delete(f"{ENDPOINT}/{reference_id}/takes/{detail_one['id']}")
        assert deleted_take.status_code == 204
        remaining = restarted.get(f"{ENDPOINT}/{reference_id}/takes").json()
        assert [item["id"] for item in remaining["items"]] == [detail_two["id"]]

        deleted_reference = restarted.delete(f"{ENDPOINT}/{reference_id}")
        assert deleted_reference.status_code == 204

        missing = restarted.get(f"{ENDPOINT}/{reference_id}")
        assert missing.status_code == 404
        assert missing.json()["error"]["code"] == "reference_not_found"
        assert str(tmp_path) not in missing.text
        assert "Traceback" not in missing.text
        assert restarted.get(f"{ENDPOINT}/{reference_id}/audio").status_code == 404
        assert restarted.get(f"{ENDPOINT}/{reference_id}/pitch-trajectory").status_code == 404
        assert restarted.get(f"{ENDPOINT}/{reference_id}/takes").status_code == 404

    connection = connect_database(settings.database_path)
    try:
        for table in (
            "reference_tracks",
            "reference_audio",
            "reference_note_sequences",
            "reference_notes",
            "reference_pitch_trajectories",
            "reference_pitch_samples",
            "vocal_takes",
            "vocal_take_passes",
            "vocal_take_events",
        ):
            assert connection.execute(f"SELECT COUNT(*) FROM {table}").fetchone()[0] == 0
    finally:
        connection.close()
    assert [path for path in settings.reference_audio_dir.rglob("*") if path.is_file()] == []


def test_api_rejeita_lacuna_sobreposta_e_eventos_invalidos_sem_persistir(
    client: TestClient,
) -> None:
    created = client.post(
        ENDPOINT,
        data={"title": "Validação"},
        files={"audio": ("musica.wav", wav_bytes(seconds=0.4), "audio/wav")},
    )
    reference_id = created.json()["id"]

    overlapping = take_payload(token="token-x", name="Sobreposta")
    overlapping["passes"] = [
        {
            "events": [
                tracking(0.2, 440.0),
                {"type": "gap", "start_seconds": 0.3, "end_seconds": 0.5},
                tracking(0.4, 442.0),
            ]
        }
    ]
    response = client.post(f"{ENDPOINT}/{reference_id}/takes", json=overlapping)
    assert response.status_code == 400
    assert response.json()["error"]["code"] == "invalid_take"

    out_of_order = take_payload(token="token-y", name="Fora de ordem")
    out_of_order["passes"] = [{"events": [tracking(0.4, 440.0), tracking(0.2, 442.0)]}]
    response = client.post(f"{ENDPOINT}/{reference_id}/takes", json=out_of_order)
    assert response.status_code == 400
    assert response.json()["error"]["code"] == "invalid_take"

    invalid_time = take_payload(token="token-z", name="Tempo inválido")
    invalid_time["passes"] = [{"events": [tracking(-0.1, 440.0)]}]
    response = client.post(f"{ENDPOINT}/{reference_id}/takes", json=invalid_time)
    assert response.status_code in {400, 422}
    assert client.get(f"{ENDPOINT}/{reference_id}/takes").json()["total"] == 0


def test_migracoes_sao_atomicas_e_sobrevivem_a_inicializacao_concorrente(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    database = tmp_path / "migracoes.sqlite3"
    initialize_database(database)

    failing = Migration(
        version=5,
        description="migração com falha",
        sql="CREATE TABLE parcial_auditoria (id TEXT); INSERT INTO tabela_inexistente VALUES (1);",
    )
    monkeypatch.setattr(
        migrations_module,
        "MIGRATIONS",
        (*MIGRATIONS, failing),
    )
    with pytest.raises(sqlite3.OperationalError):
        initialize_database(database)

    connection = connect_database(database)
    try:
        versions = [
            int(row["version"])
            for row in connection.execute(
                "SELECT version FROM schema_migrations ORDER BY version"
            ).fetchall()
        ]
        assert versions == [1, 2, 3, 4]
        partial_table = connection.execute(
            "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'parcial_auditoria'"
        ).fetchone()
        assert partial_table is None
    finally:
        connection.close()

    monkeypatch.setattr(migrations_module, "MIGRATIONS", MIGRATIONS)
    concurrent_database = tmp_path / "concorrente.sqlite3"
    barrier = threading.Barrier(8)
    errors: list[str] = []

    def initialize() -> None:
        try:
            barrier.wait(timeout=10)
            initialize_database(concurrent_database)
        except Exception as error:  # pragma: no cover - diagnosticado na asserção
            errors.append(repr(error))

    threads = [threading.Thread(target=initialize) for _ in range(8)]
    for thread in threads:
        thread.start()
    for thread in threads:
        thread.join(timeout=30)
    assert errors == []

    connection = connect_database(concurrent_database)
    try:
        versions = [
            int(row["version"])
            for row in connection.execute(
                "SELECT version FROM schema_migrations ORDER BY version"
            ).fetchall()
        ]
        assert versions == [1, 2, 3, 4]
    finally:
        connection.close()


def test_replace_note_sequence_reverte_notas_trajetoria_e_metadados_em_falha(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    repository = SqliteReferenceRepository(tmp_path / "atomicidade.sqlite3")
    track = make_repository_track()
    repository.create(track)
    old_trajectory = PitchTrajectory(
        samples=(PitchSample(time_seconds=0.0, frequency_hz=440.0, confidence=0.9),),
        extraction_method="antiga",
    )
    assert repository.replace_pitch_trajectory(track.id, old_trajectory)

    def fail_trajectory(*_args: object, **_kwargs: object) -> None:
        raise RuntimeError("falha simulada no meio da transação")

    monkeypatch.setattr(repository, "_replace_pitch_trajectory", fail_trajectory)
    new_sequence = ReferenceNoteSequence(
        notes=(ReferenceNote(midi_note=67, start_seconds=0.0, end_seconds=0.5, id="nota-nova"),),
        source=DataSource.MIDI_IMPORT,
        extraction_method="midi",
    )
    new_trajectory = PitchTrajectory(
        samples=(PitchSample(time_seconds=0.0, frequency_hz=220.0, confidence=0.9),),
        extraction_method="nova",
    )

    with pytest.raises(RuntimeError):
        repository.replace_note_sequence(
            track.id,
            new_sequence,
            updated_at=datetime(2026, 12, 2, tzinfo=UTC),
            pitch_trajectory=new_trajectory,
            replace_pitch_trajectory=True,
            processing_status=track.processing_status,
            data_source=DataSource.MIDI_IMPORT,
            metadata={"title": "Título novo", "bpm": 120.0},
        )

    loaded = repository.get(track.id)
    assert loaded is not None
    assert loaded.title == "Canção antiga"
    assert loaded.bpm == pytest.approx(90.0)
    assert loaded.artist == "Voz"
    assert loaded.note_sequence is not None
    assert [note.id for note in loaded.note_sequence.notes] == ["nota-antiga"]
    reloaded_trajectory = repository.get_pitch_trajectory(track.id)
    assert reloaded_trajectory is not None
    assert reloaded_trajectory.extraction_method == "antiga"
    assert reloaded_trajectory.samples[0].frequency_hz == 440.0


def test_salvamento_concorrente_com_mesmo_client_token_nao_duplica(tmp_path: Path) -> None:
    database = tmp_path / "takes-concorrentes.sqlite3"
    references = SqliteReferenceRepository(database)
    references.create(make_repository_track())
    service = VocalTakeService(SqliteTakeRepository(database))
    pass_one = TakePass(
        events=(
            TakeObservation(
                time_seconds=0.1,
                raw_hz=440.0,
                smoothed_hz=441.5,
                confidence=0.9,
                voiced=True,
                state=TakeState.TRACKING,
            ),
            TakeGap(start_seconds=0.2, end_seconds=0.3),
        )
    )
    barrier = threading.Barrier(8)
    results: list[str] = []
    errors: list[str] = []
    lock = threading.Lock()

    def save() -> None:
        try:
            barrier.wait(timeout=10)
            take = service.save_take(
                "track-1",
                passes=(pass_one,),
                name="Concorrente",
                client_token="mesmo-token",
            )
            with lock:
                results.append(take.id)
        except Exception as error:  # pragma: no cover - diagnosticado na asserção
            with lock:
                errors.append(repr(error))

    threads = [threading.Thread(target=save) for _ in range(8)]
    for thread in threads:
        thread.start()
    for thread in threads:
        thread.join(timeout=30)
    assert errors == []
    assert len(set(results)) == 1
    assert len(service.list_takes("track-1")) == 1
    connection = connect_database(database)
    try:
        assert connection.execute("SELECT COUNT(*) FROM vocal_take_events").fetchone()[0] == 2
    finally:
        connection.close()


def test_referencia_anterior_as_migrations_recentes_abre_com_notas_e_sem_trajetoria(
    tmp_path: Path,
) -> None:
    database = tmp_path / "legado-v2.sqlite3"
    settings = Settings(
        environment="test",
        cors_origins=["http://localhost:5173"],
        database_path=database,
        reference_audio_dir=tmp_path / "reference_audio",
    )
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
                (migration.version, migration.description, "2026-12-01T00:00:00+00:00"),
            )
        created_at = datetime(2026, 12, 1, tzinfo=UTC).isoformat()
        connection.execute(
            """
            INSERT INTO reference_tracks (
                id, title, artist, bpm, key_signature, time_signature,
                processing_status, data_source, schema_version, created_at, updated_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                "legada",
                "Referência legada",
                "Voz",
                90.0,
                "C",
                "4/4",
                "completed",
                "midi_import",
                1,
                created_at,
                created_at,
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
                "legada",
                "legada.wav",
                "WAV",
                2048,
                2.0,
                44100,
                2,
                "legada/audio.wav",
                "d" * 64,
            ),
        )
        connection.execute(
            """
            INSERT INTO reference_note_sequences (
                track_id, source, extraction_method, validation_state, created_at
            ) VALUES (?, ?, ?, ?, ?)
            """,
            ("legada", "midi_import", "legado", "reviewed", created_at),
        )
        connection.execute(
            """
            INSERT INTO reference_notes (
                id, track_id, position, midi_note, start_seconds, end_seconds,
                confidence, source, voice
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            ("nota-legada", "legada", 0, 64, 0.25, 0.75, 1.0, "midi_import", 0),
        )
        connection.commit()
    finally:
        connection.close()

    initialize_database(database)

    with TestClient(create_app(settings)) as client:
        detail = client.get(f"{ENDPOINT}/legada")
        assert detail.status_code == 200
        body = detail.json()
        assert body["title"] == "Referência legada"
        assert [note["id"] for note in body["note_sequence"]["notes"]] == ["nota-legada"]
        assert body["note_sequence"]["validation_state"] == "reviewed"

        trajectory = client.get(f"{ENDPOINT}/legada/pitch-trajectory")
        assert trajectory.status_code == 200
        assert trajectory.json() is None

        updated = client.patch(
            f"{ENDPOINT}/legada/notes/nota-legada",
            json={"midi": 67, "start_seconds": 0.25, "end_seconds": 0.75},
        )
        assert updated.status_code == 200
        notes = updated.json()["note_sequence"]["notes"]
        assert [note["midi"] for note in notes] == [67]
        assert updated.json()["note_sequence"]["validation_state"] == "needs_review"
        assert client.get(f"{ENDPOINT}/legada/pitch-trajectory").json() is None

        takes = client.get(f"{ENDPOINT}/legada/takes")
        assert takes.status_code == 200
        assert takes.json()["items"] == []


def test_trajetoria_longa_e_persistida_sem_perda_de_precisao(tmp_path: Path) -> None:
    repository = SqliteReferenceRepository(tmp_path / "longa.sqlite3")
    track = make_repository_track("longa")
    repository.create(track)
    sample_count = 12_000
    samples = tuple(
        PitchSample(
            time_seconds=index * 0.0116,
            frequency_hz=None if index % 17 == 0 else 110.0 + index * 0.0137,
            confidence=round(0.1 + (index % 89) / 100, 4),
        )
        for index in range(sample_count)
    )
    trajectory = PitchTrajectory(
        samples=samples,
        extraction_method="fixture longa",
        created_at=datetime(2026, 12, 2, tzinfo=UTC),
    )
    sequence = ReferenceNoteSequence(
        notes=tuple(
            ReferenceNote(
                midi_note=48 + (index % 24),
                start_seconds=index * 0.5,
                end_seconds=index * 0.5 + 0.4,
                id=f"nota-{index}",
            )
            for index in range(600)
        ),
        source=DataSource.AUDIO_EXTRACTION,
        extraction_method="fixture longa",
    )

    assert repository.replace_note_sequence(
        "longa",
        sequence,
        updated_at=datetime(2026, 12, 2, tzinfo=UTC),
        pitch_trajectory=trajectory,
        replace_pitch_trajectory=True,
        processing_status=track.processing_status,
        data_source=DataSource.AUDIO_EXTRACTION,
        metadata={"title": "Referência longa", "bpm": 123.45},
    )

    loaded = repository.get("longa")
    assert loaded is not None
    assert loaded.title == "Referência longa"
    assert loaded.bpm == pytest.approx(123.45)
    assert loaded.note_sequence is not None
    assert [note.id for note in loaded.note_sequence.notes] == [
        f"nota-{index}" for index in range(600)
    ]
    loaded_trajectory = repository.get_pitch_trajectory("longa")
    assert loaded_trajectory is not None
    assert len(loaded_trajectory.samples) == sample_count
    assert loaded_trajectory.samples[1].frequency_hz == pytest.approx(110.0 + 0.0137)
    assert loaded_trajectory.samples[-1].time_seconds == pytest.approx((sample_count - 1) * 0.0116)
    assert loaded_trajectory.samples[17].frequency_hz is None
    assert loaded_trajectory.samples[-1].confidence == samples[-1].confidence

    assert repository.delete("longa")
    connection = connect_database(repository.database_path)
    try:
        assert (
            connection.execute(
                "SELECT COUNT(*) FROM reference_pitch_samples WHERE track_id = 'longa'"
            ).fetchone()[0]
            == 0
        )
        assert connection.execute("SELECT COUNT(*) FROM vocal_takes").fetchone()[0] == 0
    finally:
        connection.close()
