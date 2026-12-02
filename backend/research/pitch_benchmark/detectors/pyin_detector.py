"""Adaptador para o pYIN da Librosa (baseline do backend).

O pYIN é um modelo de estados oculto (HMM) com Viterbi: ele precisa do sinal
inteiro para escolher o contorno. Não é causal e o custo por frame reportado é
amortizado (tempo total / número de frames), não uma latência de streaming.
"""

from __future__ import annotations

import time

import numpy as np

from research.pitch_benchmark.detectors.base import finite_frequency, frame
from research.pitch_benchmark.models import (
    DetectorInfo,
    DetectorUnavailable,
    FrameEstimate,
    Framing,
    State,
)

try:  # dependência opcional do ambiente de benchmark
    import librosa
except ImportError as error:  # pragma: no cover - librosa é dependência do app
    librosa = None
    _IMPORT_ERROR = error
else:
    _IMPORT_ERROR = None


class PyinDetector:
    """``librosa.pyin`` com o mesmo enquadramento em segundos."""

    def __init__(self, *, resolution: float = 0.1) -> None:
        if librosa is None:
            raise DetectorUnavailable(f"librosa não está instalada: {_IMPORT_ERROR}")
        self.resolution = resolution

    @property
    def info(self) -> DetectorInfo:
        return DetectorInfo(
            name="librosa-pyin",
            engine="Librosa (Python/NumPy)",
            method=f"librosa.pyin (resolution={self.resolution} semitom)",
            license="ISC",
            causal=False,
            requires="librosa>=0.11 (já instalada no backend)",
            notes=(
                "HMM/Viterbi sobre o sinal inteiro; o custo por frame é "
                "amortizado. Confiança = voiced_prob, que não é probabilidade "
                "calibrada de acerto."
            ),
            source="https://librosa.org/doc/latest/generated/librosa.pyin.html",
        )

    def analyze(
        self,
        signal: np.ndarray,
        sample_rate_hz: int,
        framing: Framing,
        *,
        fmin_hz: float,
        fmax_hz: float,
    ) -> list[FrameEstimate]:
        if librosa is None:
            raise DetectorUnavailable(f"librosa não está instalada: {_IMPORT_ERROR}")

        values = np.asarray(signal, dtype=np.float64)
        hop = framing.hop_samples
        began = time.perf_counter()
        f0, voiced_flag, voiced_prob = librosa.pyin(
            values,
            fmin=fmin_hz,
            fmax=fmax_hz,
            sr=sample_rate_hz,
            frame_length=framing.window_samples,
            hop_length=hop,
            resolution=self.resolution,
            center=True,
            pad_mode="constant",
        )
        total_ms = (time.perf_counter() - began) * 1000.0

        centers = [framing.center_seconds(start) for start in framing.frame_starts(values.size)]
        usable = min(len(centers), len(f0))
        per_frame_ms = total_ms / max(1, usable)
        frames: list[FrameEstimate] = []

        for index, center in enumerate(centers[:usable]):
            source = round(center * sample_rate_hz / hop)
            if source >= len(f0):
                break
            frequency_hz = finite_frequency(float(f0[source]))
            voiced = bool(voiced_flag[source])
            state: State = "tracking" if voiced and frequency_hz is not None else "quiet"
            frames.append(
                frame(
                    index,
                    center,
                    frequency_hz if state == "tracking" else None,
                    float(voiced_prob[source]),
                    state,
                    per_frame_ms,
                    extra={"raw_hz": 0.0 if frequency_hz is None else frequency_hz},
                )
            )
        return frames
