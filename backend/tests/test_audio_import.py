"""Testes de detecção, decodificação e preparação dos formatos importados."""

from __future__ import annotations

import subprocess
from io import BytesIO

import imageio_ffmpeg
import numpy as np
import pytest
import soundfile as sf
from fastapi.testclient import TestClient

from app.audio_engine.audio import (
    AudioDurationError,
    AudioLoadError,
    detect_audio_format,
    load_audio,
)
from app.audio_engine.pitch import analyze_pitch
from app.schemas.analysis import AnalysisResultModel

ENDPOINT = "/analysis/pitch"
SAMPLE_RATE_HZ = 44100
TARGET_SAMPLE_RATE_HZ = 22050


def tone(*, seconds: float = 0.5, frequency_hz: float = 440.0) -> np.ndarray:
    time = np.arange(int(SAMPLE_RATE_HZ * seconds)) / SAMPLE_RATE_HZ
    return 0.5 * np.sin(2 * np.pi * frequency_hz * time)


def stereo(samples: np.ndarray) -> np.ndarray:
    return np.column_stack((samples, samples))


def encode(
    samples: np.ndarray,
    *,
    audio_format: str,
    subtype: str,
) -> bytes:
    buffer = BytesIO()
    sf.write(buffer, samples, SAMPLE_RATE_HZ, format=audio_format, subtype=subtype)
    return buffer.getvalue()


def encode_with_ffmpeg(samples: np.ndarray, *arguments: str) -> bytes:
    wav = encode(samples, audio_format="WAV", subtype="PCM_16")
    completed = subprocess.run(
        [
            imageio_ffmpeg.get_ffmpeg_exe(),
            "-hide_banner",
            "-loglevel",
            "error",
            "-f",
            "wav",
            "-i",
            "pipe:0",
            "-vn",
            "-c:a",
            "aac",
            "-b:a",
            "128k",
            *arguments,
            "pipe:1",
        ],
        input=wav,
        capture_output=True,
        check=False,
    )
    assert completed.returncode == 0, completed.stderr.decode(errors="replace")
    return completed.stdout


def encode_m4a(samples: np.ndarray) -> bytes:
    return encode_with_ffmpeg(
        samples,
        "-f",
        "mp4",
        "-movflags",
        "frag_keyframe+empty_moov",
    )


def encode_adts_aac(samples: np.ndarray) -> bytes:
    return encode_with_ffmpeg(samples, "-f", "adts")


@pytest.mark.parametrize(
    ("data", "expected"),
    [
        (b"RIFF\x00\x00\x00\x00WAVEfmt ", "WAV"),
        (b"RF64\x00\x00\x00\x00WAVEfmt ", "WAV"),
        (b"fLaC\x00\x00\x00\x22", "FLAC"),
        (b"OggS\x00\x02\x00\x00\x00\x00\x00\x00", "OGG"),
        (b"ID3\x04\x00\x00\x00\x00\x00\x00", "MP3"),
        (b"\xff\xf3\x80\xc4\x00\x00\x00\x00\x00\x00\x00\x00", "MP3"),
        (b"\x00\x00\x00\x1cftypM4A \x00\x00\x00\x00", "M4A"),
        (b"\xff\xf1P@;\xdf\xfc\xdc\x00Lav", "AAC"),
        (b"FORM\x00\x00\x00\x00AIFF", None),
    ],
)
def test_detects_format_from_content(data: bytes, expected: str | None) -> None:
    assert detect_audio_format(data) == expected


@pytest.mark.parametrize(
    ("audio_format", "subtype", "expected_label"),
    [
        ("WAV", "PCM_16", "WAV"),
        ("FLAC", "PCM_16", "FLAC"),
        ("OGG", "VORBIS", "OGG"),
        ("MP3", "MPEG_LAYER_III", "MP3"),
    ],
)
def test_loads_soundfile_formats(
    audio_format: str,
    subtype: str,
    expected_label: str,
) -> None:
    data = encode(stereo(tone()), audio_format=audio_format, subtype=subtype)

    loaded = load_audio(BytesIO(data), TARGET_SAMPLE_RATE_HZ)

    assert loaded.format == expected_label
    assert loaded.channels == 2
    assert loaded.sample_rate_hz == TARGET_SAMPLE_RATE_HZ
    assert loaded.original_sample_rate_hz == SAMPLE_RATE_HZ
    assert loaded.samples.shape[1] == 2
    assert np.all(np.isfinite(loaded.samples))
    assert loaded.duration_seconds == pytest.approx(0.5, abs=0.08)


@pytest.mark.parametrize(
    ("encoder", "expected_label"),
    [
        (encode_m4a, "M4A"),
        (encode_adts_aac, "AAC"),
    ],
)
def test_loads_ffmpeg_formats(encoder, expected_label: str) -> None:
    data = encoder(stereo(tone()))

    loaded = load_audio(BytesIO(data), TARGET_SAMPLE_RATE_HZ)

    assert loaded.format == expected_label
    assert loaded.channels == 2
    assert loaded.sample_rate_hz == TARGET_SAMPLE_RATE_HZ
    assert loaded.original_sample_rate_hz == SAMPLE_RATE_HZ
    assert loaded.samples.shape[1] == 2
    assert np.all(np.isfinite(loaded.samples))
    assert loaded.duration_seconds == pytest.approx(0.5, abs=0.1)


def test_keeps_mono_audio_mono() -> None:
    data = encode(tone(), audio_format="WAV", subtype="PCM_16")

    loaded = load_audio(BytesIO(data), TARGET_SAMPLE_RATE_HZ)

    assert loaded.channels == 1
    assert loaded.samples.ndim == 1
    assert loaded.duration_seconds == pytest.approx(0.5, abs=0.01)


def test_prepared_audio_remains_compatible_with_pitch_analysis() -> None:
    data = encode(stereo(tone()), audio_format="FLAC", subtype="PCM_16")
    loaded = load_audio(BytesIO(data), TARGET_SAMPLE_RATE_HZ)

    result = analyze_pitch(loaded.samples, loaded.sample_rate_hz)

    assert result.audio.channels == 2
    assert result.notes
    assert result.notes[0].name == "A"
    assert result.notes[0].octave == 4


@pytest.mark.parametrize(
    ("data", "message"),
    [
        (b"", "vazio"),
        (b"not an audio file", "não suportado"),
        (b"FORM\x00\x00\x00\x00AIFF", "não suportado"),
    ],
)
def test_rejects_invalid_or_unsupported_content(data: bytes, message: str) -> None:
    with pytest.raises(AudioLoadError, match=message):
        load_audio(BytesIO(data), TARGET_SAMPLE_RATE_HZ)


def test_rejects_corrupt_wav() -> None:
    data = b"RIFF\x10\x00\x00\x00WAVEfmt " + b"\x00" * 8

    with pytest.raises(AudioLoadError, match="decodificar"):
        load_audio(BytesIO(data), TARGET_SAMPLE_RATE_HZ)


def test_rejects_more_than_two_channels() -> None:
    data = encode(np.zeros((2000, 3)), audio_format="WAV", subtype="PCM_16")

    with pytest.raises(AudioLoadError, match="mono ou estéreo"):
        load_audio(BytesIO(data), TARGET_SAMPLE_RATE_HZ)


def test_rejects_unusual_sample_rate() -> None:
    buffer = BytesIO()
    sf.write(buffer, tone(), 4000, format="WAV", subtype="PCM_16")

    with pytest.raises(AudioLoadError, match="Taxa de amostragem"):
        load_audio(BytesIO(buffer.getvalue()), TARGET_SAMPLE_RATE_HZ)


def test_rejects_audio_above_duration_limit() -> None:
    data = encode(tone(seconds=0.5), audio_format="WAV", subtype="PCM_16")

    with pytest.raises(AudioDurationError, match=r"até 0\.1 segundos"):
        load_audio(BytesIO(data), TARGET_SAMPLE_RATE_HZ, max_duration_seconds=0.1)


def test_does_not_overwrite_the_source_file(tmp_path) -> None:
    data = encode(tone(), audio_format="MP3", subtype="MPEG_LAYER_III")
    source = tmp_path / "voz.mp3"
    source.write_bytes(data)

    load_audio(source, TARGET_SAMPLE_RATE_HZ)

    assert source.read_bytes() == data


def test_api_ignores_a_misleading_content_type(client: TestClient) -> None:
    data = encode(stereo(tone()), audio_format="WAV", subtype="PCM_16")

    response = client.post(
        ENDPOINT,
        content=data,
        headers={"Content-Type": "audio/mpeg"},
    )

    assert response.status_code == 200


@pytest.mark.parametrize(
    ("encoder", "content_type"),
    [
        (encode_m4a, "audio/mp4"),
        (encode_adts_aac, "audio/aac"),
        (
            lambda samples: encode(samples, audio_format="MP3", subtype="MPEG_LAYER_III"),
            "audio/mpeg",
        ),
    ],
)
def test_api_analyzes_imported_formats(
    client: TestClient,
    encoder,
    content_type: str,
) -> None:
    response = client.post(
        ENDPOINT,
        content=encoder(stereo(tone())),
        headers={"Content-Type": content_type},
    )

    assert response.status_code == 200
    result = AnalysisResultModel.model_validate(response.json())
    assert result.audio.sample_rate_hz == TARGET_SAMPLE_RATE_HZ
    assert result.audio.channels == 2
    assert result.notes
    assert result.notes[0].name == "A"
    assert result.notes[0].octave == 4
