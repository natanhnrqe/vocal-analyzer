"""Testes do fluxo HTTP até o estimador pYIN."""

from io import BytesIO

import numpy as np
import pytest
import soundfile as sf
from fastapi.testclient import TestClient

from app.api.routes import analysis
from app.audio_engine.pitch import PitchConfig
from app.schemas.analysis import AnalysisResultModel

ENDPOINT = "/analysis/pitch"


def wav_bytes(samples: np.ndarray, sample_rate_hz: int = 48000) -> bytes:
    buffer = BytesIO()
    sf.write(buffer, samples, sample_rate_hz, format="WAV", subtype="PCM_16")
    return buffer.getvalue()


@pytest.fixture(scope="module")
def tone_wav() -> bytes:
    time = np.arange(24000) / 48000
    mono = 0.5 * np.sin(2 * np.pi * 440 * time)
    return wav_bytes(np.column_stack((mono, mono)))


def test_config_uses_engine_defaults(client: TestClient) -> None:
    response = client.get(f"{ENDPOINT}/config")

    assert response.status_code == 200
    config = response.json()
    defaults = PitchConfig()
    assert config["fmin_hz"] == defaults.fmin_hz
    assert config["fmax_hz"] == defaults.fmax_hz
    assert config["fmax_options_hz"] == [1000, 1200]
    assert config["max_duration_seconds"] > 0
    assert config["max_audio_bytes"] > 0


def test_analyzes_original_stereo_wav(client: TestClient, tone_wav: bytes) -> None:
    response = client.post(
        ENDPOINT,
        params={"fmin_hz": 80, "fmax_hz": 1200},
        headers={"Content-Type": "audio/wav"},
        content=tone_wav,
    )

    assert response.status_code == 200
    result = AnalysisResultModel.model_validate(response.json())
    assert result.audio.sample_rate_hz == 22050
    assert result.audio.channels == 2
    assert result.audio.duration_seconds == pytest.approx(0.5)
    assert result.algorithm.name == "librosa.pyin"
    assert result.algorithm.parameters["fmin_hz"] == 80
    assert result.algorithm.parameters["fmax_hz"] == 1200
    assert result.algorithm.parameters["hop_length"] == PitchConfig().hop_length
    assert len(result.notes) == 1
    assert result.notes[0].name == "A"
    assert result.notes[0].octave == 4
    assert result.notes[0].midi == 69
    assert result.notes[0].duration_seconds > 0.2
    frequencies = [frame.frequency_hz for frame in result.pitch_frames if frame.voiced]
    assert frequencies
    assert np.median(frequencies) == pytest.approx(440, rel=0.01)


def test_retains_unvoiced_frames(client: TestClient) -> None:
    response = client.post(ENDPOINT, content=wav_bytes(np.zeros(8192), 22050))

    assert response.status_code == 200
    result = AnalysisResultModel.model_validate(response.json())
    assert result.algorithm.parameters["fmax_hz"] == PitchConfig().fmax_hz
    assert result.pitch_frames
    assert all(not frame.voiced and frame.frequency_hz is None for frame in result.pitch_frames)


def test_rejects_invalid_file(client: TestClient) -> None:
    response = client.post(ENDPOINT, content=b"not a wav", headers={"Content-Type": "audio/wav"})

    assert response.status_code == 400
    assert response.json()["error"]["code"] == "invalid_wav"


def test_rejects_empty_upload(client: TestClient) -> None:
    response = client.post(ENDPOINT, content=b"")

    assert response.status_code == 400
    assert response.json()["error"]["code"] == "empty_audio"


def test_rejects_wav_without_samples(client: TestClient) -> None:
    response = client.post(ENDPOINT, content=wav_bytes(np.zeros(0)))

    assert response.status_code == 400
    assert response.json()["error"]["code"] == "invalid_wav"


@pytest.mark.parametrize(
    ("params", "code"),
    [
        ({"fmin_hz": "-1"}, "validation_error"),
        ({"fmax_hz": "inf"}, "validation_error"),
        ({"fmin_hz": "1000"}, "invalid_pitch_parameters"),
        ({"fmin_hz": "20"}, "invalid_pitch_parameters"),
        ({"fmin_hz": "5e-324"}, "invalid_pitch_parameters"),
        ({"fmax_hz": "1500"}, "invalid_pitch_parameters"),
    ],
)
def test_rejects_invalid_parameters(
    client: TestClient, tone_wav: bytes, params: dict[str, str], code: str
) -> None:
    response = client.post(ENDPOINT, params=params, content=tone_wav)

    assert response.status_code == 422
    assert response.json()["error"]["code"] == code


def test_rejects_upload_above_size_limit(
    client: TestClient, tone_wav: bytes, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(analysis, "MAX_AUDIO_BYTES", 32)

    response = client.post(ENDPOINT, content=tone_wav)

    assert response.status_code == 413
    assert response.json()["error"]["code"] == "audio_too_large"


def test_rejects_audio_above_duration_limit(client: TestClient) -> None:
    wav = wav_bytes(np.zeros(8000 * (analysis.MAX_DURATION_SECONDS + 1)), 8000)
    response = client.post(ENDPOINT, content=wav)

    assert response.status_code == 413
    assert response.json()["error"]["code"] == "audio_too_long"
