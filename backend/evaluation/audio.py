"""Leitura de WAV para avaliação, com downmix preservado e reamostragem opcional.

A avaliação usa a taxa declarada no manifesto (padrão 22.050 Hz). Arquivos em
outras taxas são reamostrados canal a canal com ``librosa.resample``; a taxa
original é mantida nos metadados para o relatório.
"""

from __future__ import annotations

from dataclasses import dataclass
from pathlib import Path

import librosa
import numpy as np
import soundfile as sf

_DEFAULT_RESAMPLER = "soxr_hq"


class AudioLoadError(ValueError):
    """Erro ao ler ou preparar um arquivo de áudio para avaliação."""


@dataclass(frozen=True, slots=True)
class LoadedAudio:
    """Áudio carregado, pronto para o estimador."""

    samples: np.ndarray
    """Vetor mono ou matriz ``(amostras, canais)`` em float64."""

    sample_rate_hz: int
    """Taxa de amostragem após a preparação."""

    original_sample_rate_hz: int
    """Taxa de amostragem do arquivo original."""

    channels: int
    """Número de canais do arquivo original."""

    @property
    def duration_seconds(self) -> float:
        """Duração do áudio em segundos."""
        return self.samples.shape[0] / self.sample_rate_hz


def _resample(data: np.ndarray, original_rate: int, target_rate: int) -> np.ndarray:
    if data.ndim == 1:
        return librosa.resample(
            data, orig_sr=original_rate, target_sr=target_rate, res_type=_DEFAULT_RESAMPLER
        )

    channels = [
        librosa.resample(
            data[:, index],
            orig_sr=original_rate,
            target_sr=target_rate,
            res_type=_DEFAULT_RESAMPLER,
        )
        for index in range(data.shape[1])
    ]
    return np.stack(channels, axis=1)


def load_audio(path: Path, target_sample_rate_hz: int) -> LoadedAudio:
    """Lê um WAV mono ou estéreo e o prepara para a taxa de análise.

    Estéreo é mantido como matriz ``(amostras, canais)``; o downmix é
    responsabilidade do estimador, não daqui.
    """
    audio_path = Path(path)
    if not audio_path.exists():
        raise AudioLoadError(f"Áudio não encontrado: {audio_path}")

    if target_sample_rate_hz <= 0:
        raise AudioLoadError("target_sample_rate_hz deve ser positivo.")

    try:
        data, sample_rate = sf.read(audio_path, dtype="float64", always_2d=False)
    except Exception as error:  # soundfile lança exceções variadas por formato.
        raise AudioLoadError(f"Falha ao ler {audio_path}: {error}") from error

    if data.ndim not in (1, 2):
        raise AudioLoadError(f"{audio_path}: formato {data.ndim}-D não suportado.")

    channels = 1 if data.ndim == 1 else int(data.shape[1])
    if data.size == 0:
        raise AudioLoadError(f"{audio_path}: arquivo vazio.")
    if not np.all(np.isfinite(data)):
        raise AudioLoadError(f"{audio_path}: contém NaN ou infinito.")

    sample_rate_hz = int(sample_rate)
    if sample_rate_hz != target_sample_rate_hz:
        data = _resample(data, sample_rate_hz, target_sample_rate_hz)

    return LoadedAudio(
        samples=np.ascontiguousarray(data, dtype=np.float64),
        sample_rate_hz=target_sample_rate_hz,
        original_sample_rate_hz=sample_rate_hz,
        channels=channels,
    )
