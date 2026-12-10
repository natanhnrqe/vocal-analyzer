"""Testes HTTP da biblioteca de referências."""

from __future__ import annotations

from io import BytesIO

import numpy as np
import pytest
import soundfile as sf
from fastapi.testclient import TestClient

from app.reference.models import (
    DataSource,
    ReferenceNote,
    ReferenceNoteSequence,
    ValidationState,
)

ENDPOINT = "/references"
SAMPLE_RATE_HZ = 8000


def wav_bytes(*, seconds: float = 0.5, frequency_hz: float = 440.0) -> bytes:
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


def create_reference(
    client: TestClient,
    *,
    data: bytes | None = None,
    filename: str = "musica.wav",
    content_type: str = "audio/wav",
    metadata: dict[str, str] | None = None,
):
    form = {"title": "Minha música", "artist": "Artista"}
    form.update(metadata or {})
    return client.post(
        ENDPOINT,
        data=form,
        files={"audio": (filename, data if data is not None else wav_bytes(), content_type)},
    )


def test_create_list_get_update_and_delete(client: TestClient) -> None:
    response = create_reference(
        client,
        metadata={
            "artist": "Compositor",
            "bpm": "120",
            "key_signature": "C",
            "time_signature": "4/4",
        },
    )

    assert response.status_code == 201
    created = response.json()
    assert created["title"] == "Minha música"
    assert created["artist"] == "Compositor"
    assert created["bpm"] == pytest.approx(120.0)
    assert created["key_signature"] == "C"
    assert created["time_signature"] == "4/4"
    assert created["processing_status"] == "pending"
    assert created["data_source"] == "manual"
    assert created["schema_version"] == 1
    assert created["duration_seconds"] == pytest.approx(0.5)
    assert created["audio"]["format"] == "WAV"
    assert created["audio"]["sample_rate_hz"] == SAMPLE_RATE_HZ
    assert created["audio"]["channels"] == 2
    assert created["audio"]["original_name"] == "musica.wav"
    assert len(created["audio"]["checksum_sha256"]) == 64
    assert created["note_sequence"] is None

    listing = client.get(ENDPOINT)
    assert listing.status_code == 200
    assert listing.json()["total"] == 1
    assert listing.json()["items"][0]["id"] == created["id"]
    assert "note_sequence" not in listing.json()["items"][0]

    detail = client.get(f"{ENDPOINT}/{created['id']}")
    assert detail.status_code == 200
    assert detail.json()["id"] == created["id"]

    patched = client.patch(
        f"{ENDPOINT}/{created['id']}",
        json={"title": "Outro título", "artist": None, "bpm": 90},
    )
    assert patched.status_code == 200
    assert patched.json()["title"] == "Outro título"
    assert patched.json()["artist"] is None
    assert patched.json()["bpm"] == pytest.approx(90.0)

    deleted = client.delete(f"{ENDPOINT}/{created['id']}")
    assert deleted.status_code == 204
    assert deleted.content == b""
    assert client.get(f"{ENDPOINT}/{created['id']}").status_code == 404


def test_list_returns_newest_first(client: TestClient) -> None:
    first = create_reference(client, metadata={"title": "Primeira"}).json()
    second = create_reference(client, metadata={"title": "Segunda"}).json()

    listing = client.get(ENDPOINT).json()

    assert listing["total"] == 2
    assert [item["id"] for item in listing["items"]] == [second["id"], first["id"]]


def test_audio_is_stored_in_managed_directory_and_removed_on_delete(
    client: TestClient,
) -> None:
    audio_dir = client.app.state.settings.reference_audio_dir  # type: ignore[attr-defined]
    created = create_reference(client).json()
    track_id = created["id"]

    stored = [path for path in audio_dir.rglob("*") if path.is_file()]
    assert len(stored) == 1
    assert stored[0].name == "audio.wav"
    assert stored[0].parent.name == track_id

    assert client.delete(f"{ENDPOINT}/{track_id}").status_code == 204
    assert not [path for path in audio_dir.rglob("*") if path.is_file()]


def test_original_filename_is_only_a_label(client: TestClient) -> None:
    response = create_reference(client, filename="../../voz.wav")

    assert response.status_code == 201
    original_name = response.json()["audio"]["original_name"]
    assert ".." not in original_name
    assert "/" not in original_name
    assert original_name == "voz.wav"


def test_content_type_is_ignored_in_favor_of_content(client: TestClient) -> None:
    response = create_reference(client, content_type="audio/mpeg")

    assert response.status_code == 201
    assert response.json()["audio"]["format"] == "WAV"


def test_notes_endpoint_returns_404_until_a_sequence_exists(client: TestClient) -> None:
    created = create_reference(client).json()

    response = client.get(f"{ENDPOINT}/{created['id']}/notes")

    assert response.status_code == 404
    assert response.json()["error"]["code"] == "reference_notes_not_found"


def test_notes_endpoint_returns_persisted_sequence(client: TestClient) -> None:
    created = create_reference(client).json()
    sequence = ReferenceNoteSequence(
        notes=(
            ReferenceNote(midi_note=60, start_seconds=0.0, end_seconds=0.5),
            ReferenceNote(
                midi_note=60,
                start_seconds=0.5,
                end_seconds=1.0,
                source=DataSource.MIDI_IMPORT,
            ),
        ),
        source=DataSource.MIDI_IMPORT,
        extraction_method="fixture",
        validation_state=ValidationState.REVIEWED,
    )
    client.app.state.reference_service.replace_note_sequence(  # type: ignore[attr-defined]
        created["id"], sequence
    )

    response = client.get(f"{ENDPOINT}/{created['id']}/notes")

    assert response.status_code == 200
    body = response.json()
    assert body["duration_seconds"] == pytest.approx(1.0)
    assert body["source"] == "midi_import"
    assert body["extraction_method"] == "fixture"
    assert body["validation_state"] == "reviewed"
    assert [note["midi"] for note in body["notes"]] == [60, 60]
    assert body["notes"][0]["name"] == "C"
    assert body["notes"][0]["octave"] == 4
    assert body["notes"][0]["frequency_hz"] == pytest.approx(261.6256, rel=1e-4)

    detail = client.get(f"{ENDPOINT}/{created['id']}").json()
    assert detail["note_sequence"]["notes"][0]["midi"] == 60


def test_processing_status_can_be_updated(client: TestClient) -> None:
    created = create_reference(client).json()

    response = client.put(f"{ENDPOINT}/{created['id']}/status", json={"status": "needs_review"})

    assert response.status_code == 200
    assert response.json()["processing_status"] == "needs_review"

    status_response = client.get(f"{ENDPOINT}/{created['id']}/status")
    assert status_response.status_code == 200
    assert status_response.json()["processing_status"] == "needs_review"
    assert status_response.json()["data_source"] == "manual"

    invalid = client.put(f"{ENDPOINT}/{created['id']}/status", json={"status": "unknown"})
    assert invalid.status_code == 422
    assert invalid.json()["error"]["code"] == "validation_error"


def test_missing_reference_returns_404(client: TestClient) -> None:
    for method, path, payload in (
        ("get", f"{ENDPOINT}/missing", None),
        ("delete", f"{ENDPOINT}/missing", None),
        ("patch", f"{ENDPOINT}/missing", {"title": "X"}),
        ("get", f"{ENDPOINT}/missing/notes", None),
        ("get", f"{ENDPOINT}/missing/status", None),
    ):
        response = (
            getattr(client, method)(path, json=payload)
            if payload
            else getattr(client, method)(path)
        )
        assert response.status_code == 404
        assert response.json()["error"]["code"] in {
            "reference_not_found",
            "reference_notes_not_found",
        }


@pytest.mark.parametrize(
    ("data", "code", "status_code"),
    [
        (b"", "empty_audio", 400),
        (b"not an audio", "invalid_reference_audio", 400),
    ],
)
def test_rejects_invalid_audio(
    client: TestClient, data: bytes, code: str, status_code: int
) -> None:
    response = create_reference(client, data=data)

    assert response.status_code == status_code
    assert response.json()["error"]["code"] == code


def test_rejects_audio_above_size_limit(
    client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(
        client.app.state.reference_service,  # type: ignore[attr-defined]
        "max_audio_bytes",
        64,
    )

    response = create_reference(client)

    assert response.status_code == 413
    assert response.json()["error"]["code"] == "audio_too_large"


def test_rejects_audio_above_duration_limit(
    client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(
        client.app.state.reference_service,  # type: ignore[attr-defined]
        "max_duration_seconds",
        0.1,
    )

    response = create_reference(client, data=wav_bytes(seconds=0.5))

    assert response.status_code == 413
    assert response.json()["error"]["code"] == "audio_too_long"


@pytest.mark.parametrize(
    ("metadata", "expected_status"),
    [
        ({"title": "   "}, 400),
        ({"bpm": "0"}, 422),
        ({"bpm": "401"}, 422),
        ({"title": "x" * 201}, 422),
        ({"time_signature": "x" * 17}, 422),
    ],
)
def test_rejects_invalid_metadata_on_create(
    client: TestClient, metadata: dict[str, str], expected_status: int
) -> None:
    response = create_reference(client, metadata=metadata)

    assert response.status_code == expected_status
    assert response.json()["error"]["code"] in {
        "invalid_reference",
        "validation_error",
    }


def test_rejects_invalid_metadata_patch(client: TestClient) -> None:
    created = create_reference(client).json()

    blank_title = client.patch(f"{ENDPOINT}/{created['id']}", json={"title": "   "})
    assert blank_title.status_code == 400
    assert blank_title.json()["error"]["code"] == "invalid_reference"

    null_title = client.patch(f"{ENDPOINT}/{created['id']}", json={"title": None})
    assert null_title.status_code == 400

    unknown_field = client.patch(
        f"{ENDPOINT}/{created['id']}", json={"processing_status": "completed"}
    )
    assert unknown_field.status_code == 422
    assert unknown_field.json()["error"]["code"] == "validation_error"
