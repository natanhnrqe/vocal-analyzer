"""Decodificação de WAV e reamostragem usadas pelo laboratório e pela avaliação."""

from dataclasses import dataclass
from pathlib import Path
from typing import BinaryIO

import librosa
import numpy as np
import soundfile as sf

DEFAULT_ANALYSIS_SAMPLE_RATE_HZ = 22050


class AudioLoadError(ValueError):
    """Áudio ilegível ou incompatível com a análise."""


class AudioDurationError(AudioLoadError):
    """Áudio acima do limite de duração solicitado."""


@dataclass(frozen=True, slots=True)
class LoadedAudio:
    """Amostras float64, com eixo 0 representando o tempo."""

    samples: np.ndarray
    sample_rate_hz: int
    original_sample_rate_hz: int
    channels: int

    @property
    def duration_seconds(self) -> float:
        return self.samples.shape[0] / self.sample_rate_hz


def load_wav(
    source: Path | BinaryIO,
    target_sample_rate_hz: int,
    *,
    max_duration_seconds: float | None = None,
) -> LoadedAudio:
    """Lê WAV mono ou estéreo e preserva os canais para o downmix do estimador."""
    if target_sample_rate_hz <= 0:
        raise AudioLoadError("target_sample_rate_hz deve ser positivo.")

    try:
        with sf.SoundFile(source) as wav:
            if wav.format not in {"WAV", "WAVEX"} or wav.channels not in {1, 2}:
                raise AudioLoadError("Envie um arquivo WAV mono ou estéreo.")
            if wav.frames == 0:
                raise AudioLoadError("O WAV não contém amostras.")
            sample_rate_hz = wav.samplerate
            channels = wav.channels
            if (
                max_duration_seconds is not None
                and wav.frames / sample_rate_hz > max_duration_seconds
            ):
                raise AudioDurationError(f"O áudio deve ter até {max_duration_seconds:g} segundos.")
            data = wav.read(dtype="float64")
    except (sf.SoundFileError, OSError) as error:
        raise AudioLoadError("Não foi possível decodificar o WAV.") from error

    if data.size == 0 or not np.all(np.isfinite(data)):
        raise AudioLoadError("O WAV está vazio ou contém amostras inválidas.")
    if sample_rate_hz != target_sample_rate_hz:
        data = librosa.resample(
            data,
            orig_sr=sample_rate_hz,
            target_sr=target_sample_rate_hz,
            res_type="soxr_hq",
            axis=0,
        )

    return LoadedAudio(
        samples=np.ascontiguousarray(data, dtype=np.float64),
        sample_rate_hz=target_sample_rate_hz,
        original_sample_rate_hz=sample_rate_hz,
        channels=channels,
    )
