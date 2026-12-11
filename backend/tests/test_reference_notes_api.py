"""Testes HTTP de importação de MIDI, extração, reprodução e edição de notas."""

from __future__ import annotations

from io import BytesIO

import mido
import numpy as np
import pytest
import soundfile as sf
from fastapi.testclient import TestClient

ENDPOINT = "/references"
SAMPLE_RATE_HZ = 8000


def wav_bytes(*, seconds: float = 0.8, frequency_hz: float = 440.0) -> bytes:
    time = np.arange(int(SAMPLE_RATE_HZ * seconds)) / SAMPLE_RATE_HZ
    mono = 0.4 * np.sin(2 * np.pi * frequency_hz * time)
    buffer = BytesIO()
    sf.write(buffer, mono, SAMPLE_RATE_HZ, format="WAV", subtype="PCM_16")
    return buffer.getvalue()


def build_midi(*, bpm: float = 120.0, notes: tuple[int, ...] = (60, 64)) -> bytes:
    midi = mido.MidiFile(type=0, ticks_per_beat=480)
    track = mido.MidiTrack()
    midi.tracks.append(track)
    track.append(mido.MetaMessage("set_tempo", tempo=mido.bpm2tempo(bpm), time=0))
    track.append(mido.MetaMessage("time_signature", numerator=4, denominator=4, time=0))
    track.append(mido.MetaMessage("key_signature", key="C", time=0))
    for note in notes:
        track.append(mido.Message("note_on", note=note, velocity=90, time=0))
        track.append(mido.Message("note_off", note=note, velocity=0, time=480))
    buffer = BytesIO()
    midi.save(file=buffer)
    return buffer.getvalue()


def create_reference(client: TestClient, *, data: bytes | None = None):
    return client.post(
        ENDPOINT,
        data={"title": "Música de teste"},
        files={"audio": ("musica.wav", data if data is not None else wav_bytes(), "audio/wav")},
    )


def import_midi(client: TestClient, track_id: str, data: bytes | None = None):
    return client.post(
        f"{ENDPOINT}/{track_id}/notes/midi",
        files={"midi": ("notas.mid", data if data is not None else build_midi(), "audio/midi")},
    )


def test_midi_import_replaces_notes_and_fills_metadata(client: TestClient) -> None:
    created = create_reference(client).json()

    response = import_midi(client, created["id"])

    assert response.status_code == 200
    body = response.json()
    assert body["processing_status"] == "needs_review"
    assert body["data_source"] == "midi_import"
    assert body["bpm"] == pytest.approx(120.0)
    assert body["time_signature"] == "4/4"
    assert body["key_signature"] == "C"
    sequence = body["note_sequence"]
    assert sequence["source"] == "midi_import"
    assert sequence["extraction_method"] == "midi"
    assert sequence["validation_state"] == "unvalidated"
    assert [note["midi"] for note in sequence["notes"]] == [60, 64]
    assert all(note["source"] == "midi_import" for note in sequence["notes"])
    assert sequence["notes"][0]["end_seconds"] == pytest.approx(0.5)

    detail = client.get(f"{ENDPOINT}/{created['id']}").json()
    assert detail["note_sequence"]["notes"][1]["name"] == "E"
    assert detail["note_sequence"]["notes"][1]["octave"] == 4


@pytest.mark.parametrize(
    ("data", "code"),
    [
        (b"", "empty_midi"),
        (b"not a midi file", "invalid_midi"),
    ],
)
def test_midi_import_rejects_invalid_content(client: TestClient, data: bytes, code: str) -> None:
    created = create_reference(client).json()

    response = import_midi(client, created["id"], data)

    assert response.status_code == 400
    assert response.json()["error"]["code"] == code


def test_extract_notes_from_stored_audio(client: TestClient) -> None:
    created = create_reference(client).json()

    response = client.post(f"{ENDPOINT}/{created['id']}/notes/extract")

    assert response.status_code == 200
    body = response.json()
    assert body["processing_status"] == "needs_review"
    assert body["data_source"] == "audio_extraction"
    sequence = body["note_sequence"]
    assert sequence["source"] == "audio_extraction"
    assert sequence["validation_state"] == "needs_review"
    assert sequence["extraction_method"]
    assert sequence["notes"]
    assert sequence["notes"][0]["midi"] == 69
    assert sequence["notes"][0]["source"] == "audio_extraction"
    assert 0.0 <= sequence["notes"][0]["confidence"] <= 1.0


def test_extracts_aligned_vocal_stem_and_preserves_the_backing_audio(client: TestClient) -> None:
    backing = wav_bytes(frequency_hz=220)
    track_id = create_reference(client, data=backing).json()["id"]
    base = f"{ENDPOINT}/{track_id}"

    extracted = client.post(
        f"{base}/notes/extract?source=stem",
        files={"vocal": ("vocal.wav", wav_bytes(frequency_hz=523.25), "audio/wav")},
    )
    assert extracted.status_code == 200
    assert extracted.json()["note_sequence"]["notes"][0]["midi"] == 72
    contour = client.get(f"{base}/pitch-trajectory").json()
    assert contour["extraction_method"].startswith("Faixa vocal")
    assert contour["voiced_sample_count"] > 0
    assert client.get(f"{base}/audio").content == backing

    rejected = client.post(
        f"{base}/notes/extract?source=stem",
        files={"vocal": ("curto.wav", wav_bytes(seconds=0.4), "audio/wav")},
    )
    assert rejected.status_code == 422
    assert rejected.json()["error"]["code"] == "reference_vocal_duration_mismatch"
    assert client.get(base).json()["processing_status"] == "needs_review"
    assert client.get(f"{base}/pitch-trajectory").json() == contour


def test_audio_endpoint_streams_original_bytes(client: TestClient) -> None:
    data = wav_bytes()
    created = create_reference(client, data=data).json()

    response = client.get(f"{ENDPOINT}/{created['id']}/audio")

    assert response.status_code == 200
    assert response.content == data
    assert response.headers["content-type"].startswith("audio/wav")
    assert "inline" in response.headers["content-disposition"]
    assert "musica.wav" in response.headers["content-disposition"]


def test_audio_endpoint_returns_404_when_file_is_missing(client: TestClient) -> None:
    created = create_reference(client).json()
    audio_dir = client.app.state.settings.reference_audio_dir  # type: ignore[attr-defined]
    stored = next(path for path in audio_dir.rglob("*") if path.is_file())
    stored.unlink()

    response = client.get(f"{ENDPOINT}/{created['id']}/audio")
    assert response.status_code == 404
    assert response.json()["error"]["code"] == "reference_audio_not_found"

    extraction = client.post(f"{ENDPOINT}/{created['id']}/notes/extract")
    assert extraction.status_code == 404
    assert extraction.json()["error"]["code"] == "reference_audio_not_found"


def test_note_update_delete_review_and_errors(client: TestClient) -> None:
    created = create_reference(client).json()
    imported = import_midi(client, created["id"]).json()
    note = imported["note_sequence"]["notes"][0]

    updated = client.patch(
        f"{ENDPOINT}/{created['id']}/notes/{note['id']}",
        json={"midi": 62, "start_seconds": 0.1, "end_seconds": 0.4, "confidence": 0.8},
    )
    assert updated.status_code == 200
    body = updated.json()
    assert body["processing_status"] == "needs_review"
    assert body["note_sequence"]["validation_state"] == "needs_review"
    edited = next(item for item in body["note_sequence"]["notes"] if item["id"] == note["id"])
    assert edited["midi"] == 62
    assert edited["start_seconds"] == pytest.approx(0.1)
    assert edited["end_seconds"] == pytest.approx(0.4)
    assert edited["confidence"] == pytest.approx(0.8)

    reviewed = client.post(f"{ENDPOINT}/{created['id']}/notes/review")
    assert reviewed.status_code == 200
    assert reviewed.json()["processing_status"] == "completed"
    assert reviewed.json()["note_sequence"]["validation_state"] == "reviewed"

    after_review = client.patch(
        f"{ENDPOINT}/{created['id']}/notes/{note['id']}",
        json={"midi": 61},
    )
    assert after_review.json()["note_sequence"]["validation_state"] == "needs_review"

    invalid = client.patch(
        f"{ENDPOINT}/{created['id']}/notes/{note['id']}",
        json={"start_seconds": 1.0, "end_seconds": 0.5},
    )
    assert invalid.status_code == 400
    assert invalid.json()["error"]["code"] == "invalid_reference"

    removed = client.delete(f"{ENDPOINT}/{created['id']}/notes/{note['id']}")
    assert removed.status_code == 200
    remaining = removed.json()["note_sequence"]["notes"]
    assert all(item["id"] != note["id"] for item in remaining)

    missing = client.delete(f"{ENDPOINT}/{created['id']}/notes/unknown")
    assert missing.status_code == 404
    assert missing.json()["error"]["code"] == "reference_note_not_found"


def test_note_endpoints_require_a_sequence(client: TestClient) -> None:
    created = create_reference(client).json()

    update = client.patch(
        f"{ENDPOINT}/{created['id']}/notes/unknown",
        json={"midi": 60},
    )
    assert update.status_code == 404
    assert update.json()["error"]["code"] == "reference_notes_not_found"

    review = client.post(f"{ENDPOINT}/{created['id']}/notes/review")
    assert review.status_code == 404
    assert review.json()["error"]["code"] == "reference_notes_not_found"
