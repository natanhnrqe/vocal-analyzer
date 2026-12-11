"""Testes HTTP da comparação entre execução e referência."""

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


def silence_bytes(*, seconds: float = 0.8) -> bytes:
    buffer = BytesIO()
    sf.write(buffer, np.zeros(int(SAMPLE_RATE_HZ * seconds)), SAMPLE_RATE_HZ, format="WAV")
    return buffer.getvalue()


def build_midi(*, bpm: float = 120.0, notes: tuple[int, ...] = (69,)) -> bytes:
    midi = mido.MidiFile(type=0, ticks_per_beat=480)
    track = mido.MidiTrack()
    midi.tracks.append(track)
    track.append(mido.MetaMessage("set_tempo", tempo=mido.bpm2tempo(bpm), time=0))
    for note in notes:
        track.append(mido.Message("note_on", note=note, velocity=90, time=0))
        track.append(mido.Message("note_off", note=note, velocity=0, time=480))
    buffer = BytesIO()
    midi.save(file=buffer)
    return buffer.getvalue()


def create_reference(client: TestClient) -> dict:
    response = client.post(
        ENDPOINT,
        data={"title": "Música de teste"},
        files={"audio": ("musica.wav", wav_bytes(), "audio/wav")},
    )
    assert response.status_code == 201
    return response.json()


def reference_with_notes(client: TestClient, *, notes: tuple[int, ...] = (69,)) -> dict:
    created = create_reference(client)
    response = client.post(
        f"{ENDPOINT}/{created['id']}/notes/midi",
        files={"midi": ("notas.mid", build_midi(notes=notes), "audio/midi")},
    )
    assert response.status_code == 200
    return response.json()


def compare(client: TestClient, track_id: str, data: bytes, **params):
    query = "&".join(f"{key}={value}" for key, value in params.items())
    url = f"{ENDPOINT}/{track_id}/compare"
    if query:
        url += "?" + query
    return client.post(url, files={"audio": ("execucao.wav", data, "audio/wav")})


def test_compare_matching_performance(client: TestClient) -> None:
    track = reference_with_notes(client)

    response = compare(client, track["id"], wav_bytes())

    assert response.status_code == 200
    body = response.json()
    summary = body["summary"]
    assert summary["evaluated_reference_notes"] >= 1
    assert summary["correct"] >= 1
    assert summary["missed"] == 0
    assert summary["overall_score"] > 60.0
    assert body["reference_notes"][0]["midi"] == 69
    assert body["user_notes"][0]["midi"] == 69
    assert body["assessments"][0]["verdict"] == "correct"
    assert body["config"]["pitch_tolerance_cents"] == 50.0
    assert body["algorithm"] is not None
    assert body["warnings"] == []
    assert "alignment_offset_seconds" in body

    # A execução carrega o contorno contínuo já na linha do tempo da referência,
    # para o piano roll mostrar a camada "o que foi cantado" sem recalcular nada.
    trajectory = body["user_pitch_trajectory"]
    assert trajectory
    assert {"time_seconds", "frequency_hz", "confidence"} <= set(trajectory[0])
    voiced = [sample for sample in trajectory if sample["frequency_hz"] is not None]
    assert voiced
    assert any(abs(sample["frequency_hz"] - 440.0) < 20.0 for sample in voiced)
    assert all(sample["confidence"] >= 0.0 for sample in trajectory)
    assert trajectory[0]["time_seconds"] == pytest.approx(
        -body["alignment_offset_seconds"], abs=0.1
    )


def test_compare_requires_reference_notes(client: TestClient) -> None:
    track = create_reference(client)

    response = compare(client, track["id"], wav_bytes())

    assert response.status_code == 404
    assert response.json()["error"]["code"] == "reference_notes_not_found"


def test_compare_rejects_empty_audio(client: TestClient) -> None:
    track = reference_with_notes(client)

    response = compare(client, track["id"], b"")

    assert response.status_code == 400
    assert response.json()["error"]["code"] == "empty_audio"


def test_compare_reports_silence(client: TestClient) -> None:
    track = reference_with_notes(client)

    response = compare(client, track["id"], silence_bytes())

    assert response.status_code == 422
    assert response.json()["error"]["code"] == "comparison_no_notes"


def test_compare_rejects_invalid_voice(client: TestClient) -> None:
    track = reference_with_notes(client)

    response = compare(client, track["id"], wav_bytes(), voice=5)

    assert response.status_code == 422
    assert response.json()["error"]["code"] == "comparison_no_notes"


def test_compare_accepts_start_seconds(client: TestClient) -> None:
    track = reference_with_notes(client)

    response = compare(client, track["id"], wav_bytes(), start_seconds=0)

    assert response.status_code == 200
    assert response.json()["alignment_offset_seconds"] == 0.0
