"""Execução do benchmark: mesmos sinais e mesmo enquadramento para todos."""

from __future__ import annotations

import platform
from dataclasses import asdict, dataclass
from typing import Any

import numpy as np

from research.pitch_benchmark.detectors import DEFAULT_ORDER, create_detector
from research.pitch_benchmark.metrics import DetectorMetrics, evaluate_detector
from research.pitch_benchmark.models import (
    DetectorInfo,
    DetectorUnavailable,
    FrameEstimate,
    Framing,
    TestCase,
)
from research.pitch_benchmark.signals import DEFAULT_SAMPLE_RATE_HZ, build_cases


@dataclass(frozen=True, slots=True)
class BenchmarkConfig:
    sample_rate_hz: int = DEFAULT_SAMPLE_RATE_HZ
    window_seconds: float = 0.048
    hop_seconds: float = 0.012
    fmin_hz: float = 65.0
    fmax_hz: float = 1000.0
    detectors: tuple[str, ...] | None = None

    def __post_init__(self) -> None:
        if self.fmin_hz <= 0 or self.fmax_hz <= self.fmin_hz:
            raise ValueError("Faixa de F0 inválida.")
        if self.fmax_hz >= self.sample_rate_hz / 2:
            raise ValueError("fmax_hz precisa ficar abaixo de Nyquist.")
        if self.detectors is not None and not self.detectors:
            raise ValueError("Selecione pelo menos um detector.")

    def framing(self) -> Framing:
        return Framing(
            sample_rate_hz=self.sample_rate_hz,
            window_seconds=self.window_seconds,
            hop_seconds=self.hop_seconds,
        )


@dataclass(frozen=True, slots=True)
class DetectorRun:
    info: DetectorInfo
    metrics: DetectorMetrics
    frames: dict[str, tuple[FrameEstimate, ...]]


@dataclass(frozen=True, slots=True)
class BenchmarkReport:
    config: BenchmarkConfig
    framing: Framing
    environment: dict[str, str]
    cases: tuple[TestCase, ...]
    detectors: tuple[DetectorRun, ...]
    unavailable: dict[str, str]

    def to_dict(self, *, include_frames: bool = True) -> dict[str, Any]:
        payload: dict[str, Any] = {
            "config": asdict(self.config),
            "framing": {
                "sample_rate_hz": self.framing.sample_rate_hz,
                "window_seconds": self.framing.window_seconds,
                "hop_seconds": self.framing.hop_seconds,
                "window_samples": self.framing.window_samples,
                "hop_samples": self.framing.hop_samples,
                "window_ms": self.framing.window_ms,
                "hop_ms": self.framing.hop_ms,
            },
            "environment": self.environment,
            "cases": [
                {
                    "name": case.name,
                    "description": case.description,
                    "category": case.category,
                    "duration_seconds": case.duration_seconds,
                    "sample_rate_hz": case.sample_rate_hz,
                    "segments": [asdict(segment) for segment in case.segments],
                }
                for case in self.cases
            ],
            "detectors": [
                {
                    "info": asdict(run.info),
                    "metrics": run.metrics.to_dict(),
                    "frames": (
                        {
                            case_name: [asdict(frame) for frame in frames]
                            for case_name, frames in run.frames.items()
                        }
                        if include_frames
                        else None
                    ),
                }
                for run in self.detectors
            ],
            "unavailable": self.unavailable,
        }
        return payload


def _environment() -> dict[str, str]:
    environment = {
        "python": platform.python_version(),
        "platform": platform.platform(),
        "numpy": np.__version__,
    }
    try:
        import scipy

        environment["scipy"] = scipy.__version__
    except ImportError:  # pragma: no cover
        pass
    try:
        import librosa

        environment["librosa"] = librosa.__version__
    except ImportError:  # pragma: no cover
        environment["librosa"] = "ausente"
    try:
        import aubio

        environment["aubio"] = aubio.version
    except ImportError:  # pragma: no cover
        environment["aubio"] = "ausente"
    try:
        import parselmouth

        environment["parselmouth"] = (
            f"{parselmouth.__version__} (Praat {parselmouth.PRAAT_VERSION})"
        )
    except ImportError:  # pragma: no cover
        environment["parselmouth"] = "ausente"
    return environment


def run_benchmark(config: BenchmarkConfig) -> BenchmarkReport:
    """Executa todos os detectores disponíveis sobre a mesma lista de casos."""
    cases = build_cases(config.sample_rate_hz)
    framing = config.framing()
    names = config.detectors if config.detectors is not None else DEFAULT_ORDER

    runs: list[DetectorRun] = []
    unavailable: dict[str, str] = {}

    for name in names:
        try:
            detector = create_detector(name)
        except DetectorUnavailable as error:
            unavailable[name] = str(error)
            continue

        frames_by_case: dict[str, tuple[FrameEstimate, ...]] = {}
        try:
            for case in cases:
                frames = detector.analyze(
                    case.samples,
                    case.sample_rate_hz,
                    framing,
                    fmin_hz=config.fmin_hz,
                    fmax_hz=config.fmax_hz,
                )
                frames_by_case[case.name] = tuple(frames)
        except DetectorUnavailable as error:
            unavailable[name] = str(error)
            continue

        metrics = evaluate_detector(
            detector.info,
            cases,
            frames_by_case,
            framing,
            fmin_hz=config.fmin_hz,
            fmax_hz=config.fmax_hz,
        )
        runs.append(DetectorRun(info=detector.info, metrics=metrics, frames=frames_by_case))

    return BenchmarkReport(
        config=config,
        framing=framing,
        environment=_environment(),
        cases=tuple(cases),
        detectors=tuple(runs),
        unavailable=unavailable,
    )
