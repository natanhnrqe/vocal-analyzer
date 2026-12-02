"""Adaptador para aubio (C, bindings Python).

A API de pitch do aubio é stateful: recebe hops de ``hop_size`` amostras e
devolve uma frequência a cada chamada, com a confiança disponível em
``get_confidence()``. Ela não tem faixa de busca configurável (fmin/fmax) no
binding Python; a validação de faixa é feita nas métricas.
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
    import aubio
except ImportError as error:  # pragma: no cover - depende do ambiente
    aubio = None
    _IMPORT_ERROR = error
else:
    _IMPORT_ERROR = None


METHODS = ("yin", "yinfft", "yinfast", "mcomb", "specacf")
FFT_METHODS = frozenset({"yinfft", "yinfast", "mcomb", "specacf", "fcomb"})


def _nearest_power_of_two(value: int) -> int:
    lower = 1 << (value.bit_length() - 1)
    upper = lower * 2
    return lower if value - lower <= upper - value else upper


class AubioDetector:
    """Pitch do aubio com o método informado."""

    def __init__(self, method: str = "yin", *, silence_dbfs: float = -70.0) -> None:
        if aubio is None:
            raise DetectorUnavailable(f"aubio não está instalado: {_IMPORT_ERROR}")
        if method not in METHODS:
            raise ValueError(f"Método aubio desconhecido: {method}")
        self.method = method
        self.silence_dbfs = silence_dbfs

    def _window_samples(self, framing: Framing) -> int:
        if self.method in FFT_METHODS:
            return _nearest_power_of_two(framing.window_samples)
        return framing.window_samples

    @property
    def info(self) -> DetectorInfo:
        fft_note = (
            " Exige buffer potência de 2; usa 1024 amostras (42,7 ms a 24 kHz) "
            "em vez de 1152 (48 ms)."
            if self.method in FFT_METHODS
            else ""
        )
        return DetectorInfo(
            name=f"aubio-{self.method}",
            engine="aubio (C)",
            method=f"aubio.pitch('{self.method}')",
            license="GPL-3.0-or-later",
            causal=True,
            requires="aubio>=0.4.9 (compila da fonte no Windows)",
            notes=(
                "Sem faixa fmin/fmax no binding; silêncio nativo em "
                f"{self.silence_dbfs:.0f} dBFS. A decisão voz/não voz é "
                "apenas 'frequência > 0'; a confiança é registrada, mas não "
                "aplicada como limiar." + fft_note
            ),
            source="https://aubio.org/manual/latest/python_module.html",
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
        del fmin_hz, fmax_hz
        if aubio is None:
            raise DetectorUnavailable(f"aubio não está instalado: {_IMPORT_ERROR}")

        window_size = self._window_samples(framing)
        try:
            pitch = aubio.pitch(
                self.method,
                window_size,
                framing.hop_samples,
                sample_rate_hz,
            )
        except RuntimeError as error:
            raise DetectorUnavailable(
                f"aubio não criou o método {self.method} com janela {window_size}: {error}"
            ) from error
        pitch.set_unit("Hz")
        pitch.set_silence(self.silence_dbfs)

        values = np.ascontiguousarray(signal, dtype=np.float32)
        hop_size = framing.hop_samples
        frames: list[FrameEstimate] = []
        index = 0

        for start in range(0, values.size - hop_size + 1, hop_size):
            began = time.perf_counter()
            try:
                raw = float(pitch(values[start : start + hop_size])[0])
            except RuntimeError as error:
                raise DetectorUnavailable(
                    f"aubio falhou em {self.method} (janela {window_size}): {error}"
                ) from error
            confidence = float(pitch.get_confidence())
            elapsed_ms = (time.perf_counter() - began) * 1000.0

            end = start + hop_size
            if end < window_size:
                continue  # buffer interno ainda incompleto
            center = (end - window_size / 2.0) / sample_rate_hz
            frequency_hz = finite_frequency(raw)
            state: State = "tracking" if frequency_hz is not None else "quiet"
            frames.append(
                frame(
                    index,
                    center,
                    frequency_hz,
                    confidence,
                    state,
                    elapsed_ms,
                    extra={"raw_hz": 0.0 if raw <= 0 else raw},
                )
            )
            index += 1
        return frames
