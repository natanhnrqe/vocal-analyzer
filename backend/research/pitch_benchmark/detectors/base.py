"""Contrato interno dos adaptadores."""

from __future__ import annotations

import math

import numpy as np

from research.pitch_benchmark.models import FrameEstimate, State


def finite_frequency(value: float | None) -> float | None:
    """Normaliza saídas numéricas dos detectores (0, NaN e inf viram ``None``)."""
    if value is None:
        return None
    if not math.isfinite(value) or value <= 0:
        return None
    return float(value)


def clamp_confidence(value: float) -> float:
    if not math.isfinite(value):
        return 0.0
    return float(min(1.0, max(0.0, value)))


def frame(
    index: int,
    time_seconds: float,
    frequency_hz: float | None,
    confidence: float,
    state: State,
    compute_ms: float,
    extra: dict[str, float] | None = None,
) -> FrameEstimate:
    return FrameEstimate(
        index=index,
        time_seconds=float(time_seconds),
        frequency_hz=frequency_hz,
        confidence=clamp_confidence(confidence),
        state=state,
        compute_ms=float(compute_ms),
        extra={} if extra is None else extra,
    )


def rms_dbfs(window: np.ndarray, start: int, length: int) -> float:
    """RMS em dBFS após remover a média, como no detector TypeScript."""
    segment = np.asarray(window[start : start + length], dtype=np.float64)
    if segment.size == 0:
        return -240.0
    centered = segment - float(segment.mean())
    rms = float(np.sqrt(np.mean(centered * centered)))
    return 20.0 * math.log10(max(rms, 1e-12))
