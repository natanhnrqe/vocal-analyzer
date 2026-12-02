"""Adaptador para Praat via Parselmouth (autocorrelação).

O Praat analisa um ``Sound`` inteiro, não um stream. Para manter o mesmo
enquadramento dos outros detectores, cada janela de 48 ms é convertida em um
``Sound`` e analisada isoladamente. Isso mede o custo real de uma versão
"streaming por janelas", mas não é a API natural do Praat.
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

try:  # dependência opcional
    import parselmouth
except ImportError as error:  # pragma: no cover - depende do ambiente
    parselmouth = None
    _IMPORT_ERROR = error
else:
    _IMPORT_ERROR = None


class PraatDetector:
    """``Sound.to_pitch_ac`` em janelas deslizantes."""

    def __init__(
        self,
        *,
        voicing_threshold: float = 0.45,
        silence_threshold: float = 0.0,
        very_accurate: bool = False,
    ) -> None:
        if parselmouth is None:
            raise DetectorUnavailable(f"praat-parselmouth não está instalado: {_IMPORT_ERROR}")
        self.voicing_threshold = voicing_threshold
        self.silence_threshold = silence_threshold
        self.very_accurate = very_accurate

    @property
    def info(self) -> DetectorInfo:
        return DetectorInfo(
            name="praat-ac",
            engine="Praat (C++) via Parselmouth",
            method="Sound.to_pitch_ac (autocorrelação)",
            license="GPL-3.0-or-later",
            causal=True,
            requires="praat-parselmouth==0.4.7 (wheel cp312 win_amd64)",
            notes=(
                "Analisa cada janela de 48 ms isoladamente. O limiar de silêncio "
                f"do Praat foi desativado ({self.silence_threshold}); a decisão "
                f"usa voicing_threshold={self.voicing_threshold}. A confiança é "
                "a força de periodicidade do frame selecionado."
            ),
            source="https://parselmouth.readthedocs.io/en/stable/api_reference.html",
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
        if parselmouth is None:
            raise DetectorUnavailable(f"praat-parselmouth não está instalado: {_IMPORT_ERROR}")

        values = np.asarray(signal, dtype=np.float64)
        window_size = framing.window_samples
        frames: list[FrameEstimate] = []

        for index, start in enumerate(framing.frame_starts(values.size)):
            window = np.ascontiguousarray(values[start : start + window_size])
            center = framing.center_seconds(start)
            began = time.perf_counter()
            sound = parselmouth.Sound(window, sampling_frequency=sample_rate_hz)
            pitch = sound.to_pitch_ac(
                time_step=framing.hop_samples / sample_rate_hz,
                pitch_floor=fmin_hz,
                pitch_ceiling=fmax_hz,
                silence_threshold=self.silence_threshold,
                voicing_threshold=self.voicing_threshold,
                very_accurate=self.very_accurate,
            )
            count = int(pitch.get_number_of_frames())
            frequency_hz: float | None = None
            confidence = 0.0
            if count > 0:
                number = int(pitch.get_frame_number_from_time(center))
                number = min(count, max(1, number))
                selected = pitch.selected_array[number - 1]
                frequency_hz = finite_frequency(float(selected["frequency"]))
                confidence = float(selected["strength"])
            elapsed_ms = (time.perf_counter() - began) * 1000.0

            state: State = "tracking" if frequency_hz is not None else "quiet"
            frames.append(
                frame(
                    index,
                    center,
                    frequency_hz,
                    confidence,
                    state,
                    elapsed_ms,
                    extra={"strength": confidence},
                )
            )
        return frames
