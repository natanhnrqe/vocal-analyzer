"""Testes HTTP da exportação MIDI."""

from __future__ import annotations

from io import BytesIO

import mido
from fastapi.testclient import TestClient

from app.audio_engine.contracts import NoteEvent
from app.audio_engine.notes import midi_to_frequency
from app.schemas.analysis import NoteEventModel

ENDPOINT = "/analysis/midi"


def payload_note(midi: int, start: float = 0.0, end: float = 0.5) -> dict:
    note = NoteEvent.from_frequency(
        start_seconds=start,
        end_seconds=end,
        frequency_hz=midi_to_frequency(midi),
        confidence=0.8,
    )
    return NoteEventModel.from_domain(note).model_dump(mode="json")


def note_events(data: bytes) -> list[tuple[int, str, int]]:
    midi_file = mido.MidiFile(file=BytesIO(data))
    events: list[tuple[int, str, int]] = []
    absolute_tick = 0
    for message in midi_file.merged_track:
        absolute_tick += message.time
        if message.type in {"note_on", "note_off"}:
            events.append((absolute_tick, message.type, message.note))
    return events


def test_exports_a_midi_file_for_download(client: TestClient) -> None:
    response = client.post(
        ENDPOINT,
        json={"notes": [payload_note(60, 0.0, 0.5)], "filename": "voz.mp3"},
    )

    assert response.status_code == 200
    assert response.headers["content-type"].startswith("audio/midi")
    assert response.headers["content-disposition"] == 'attachment; filename="voz.mid"'
    assert response.headers["cache-control"] == "no-store"
    assert note_events(response.content) == [
        (0, "note_on", 60),
        (480, "note_off", 60),
    ]


def test_uses_a_default_filename_without_audio_name(client: TestClient) -> None:
    response = client.post(ENDPOINT, json={"notes": [payload_note(69)]})

    assert response.status_code == 200
    assert response.headers["content-disposition"] == 'attachment; filename="vocal-analyzer.mid"'


def test_sanitizes_the_requested_filename(client: TestClient) -> None:
    response = client.post(
        ENDPOINT,
        json={"notes": [payload_note(69)], "filename": "../../Ação.mp3"},
    )

    assert response.status_code == 200
    assert response.headers["content-disposition"] == 'attachment; filename="Acao.mid"'


def test_rejects_an_empty_note_list(client: TestClient) -> None:
    response = client.post(ENDPOINT, json={"notes": []})

    assert response.status_code == 422
    assert response.json()["error"]["code"] == "validation_error"


def test_rejects_midi_out_of_range(client: TestClient) -> None:
    note = payload_note(60)
    note["midi"] = 200

    response = client.post(ENDPOINT, json={"notes": [note]})

    assert response.status_code == 422
    assert response.json()["error"]["code"] == "validation_error"


def test_rejects_zero_duration(client: TestClient) -> None:
    note = payload_note(60)
    note["end_seconds"] = note["start_seconds"]

    response = client.post(ENDPOINT, json={"notes": [note]})

    assert response.status_code == 422
    assert response.json()["error"]["code"] == "validation_error"


def test_rejects_unknown_fields(client: TestClient) -> None:
    note = payload_note(60)
    note["velocity"] = 100

    response = client.post(ENDPOINT, json={"notes": [note]})

    assert response.status_code == 422
    assert response.json()["error"]["code"] == "validation_error"
