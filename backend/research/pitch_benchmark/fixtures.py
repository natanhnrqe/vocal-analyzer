"""Análise qualitativa de gravações reais (sem referência de F0).

Serve para fala (LibriSpeech) e gravações próprias: não há anotação, então o
relatório mostra taxas de estado, faixa de F0, saltos de oitava e confiança —
nunca "acurácia". Os arquivos não são versionados.
"""

from __future__ import annotations

import math
from dataclasses import asdict, dataclass
from pathlib import Path
from typing import Any

import numpy as np
import soundfile as sf

from research.pitch_benchmark.detectors import DEFAULT_ORDER, create_detector
from research.pitch_benchmark.models import (
    DetectorUnavailable,
    FrameEstimate,
    Framing,
)

OCTAVE_TOLERANCE_CENTS = 50.0


@dataclass(frozen=True, slots=True)
class FixtureFile:
    name: str
    path: str
    samples: np.ndarray
    sample_rate_hz: int

    @property
    def duration_seconds(self) -> float:
        return float(self.samples.size) / self.sample_rate_hz


@dataclass(frozen=True, slots=True)
class FixtureDetectorMetrics:
    detector: str
    frame_count: int
    tracking_rate: float
    quiet_rate: float
    uncertain_rate: float
    median_f0_hz: float | None
    p5_f0_hz: float | None
    p95_f0_hz: float | None
    octave_jumps: int
    octave_jumps_per_second: float
    median_confidence: float | None


@dataclass(frozen=True, slots=True)
class FixtureMetrics:
    name: str
    path: str
    sample_rate_hz: int
    duration_seconds: float
    results: tuple[FixtureDetectorMetrics, ...]


@dataclass(frozen=True, slots=True)
class FixtureReport:
    directory: str
    framing: Framing
    fixtures: tuple[FixtureMetrics, ...]
    unavailable: dict[str, str]

    def to_dict(self) -> dict[str, Any]:
        return {
            "directory": self.directory,
            "framing": {
                "window_seconds": self.framing.window_seconds,
                "hop_seconds": self.framing.hop_seconds,
                "window_samples": self.framing.window_samples,
                "hop_samples": self.framing.hop_samples,
            },
            "fixtures": [
                {
                    "name": item.name,
                    "path": item.path,
                    "sample_rate_hz": item.sample_rate_hz,
                    "duration_seconds": item.duration_seconds,
                    "results": [asdict(result) for result in item.results],
                }
                for item in self.fixtures
            ],
            "unavailable": self.unavailable,
        }


def load_fixtures(directory: Path) -> list[FixtureFile]:
    files: list[FixtureFile] = []
    for path in sorted(directory.rglob("*.wav")):
        data, sample_rate_hz = sf.read(path, always_2d=True, dtype="float64")
        if data.size == 0:
            continue
        mono = np.asarray(data.mean(axis=1), dtype=np.float64)
        files.append(
            FixtureFile(
                name=path.relative_to(directory).as_posix(),
                path=str(path),
                samples=mono,
                sample_rate_hz=int(sample_rate_hz),
            )
        )
    return files


def _percentile(values: list[float], percentile: float) -> float | None:
    return float(np.percentile(values, percentile)) if values else None


def _rate(count: int, total: int) -> float:
    return 100.0 * count / total if total else 0.0


def _octave_jumps(frames: list[FrameEstimate]) -> int:
    jumps = 0
    previous: float | None = None
    for frame in frames:
        if frame.state != "tracking" or frame.frequency_hz is None:
            previous = None
            continue
        current = 1200.0 * math.log2(frame.frequency_hz)
        if previous is not None and abs(abs(current - previous) - 1200.0) <= OCTAVE_TOLERANCE_CENTS:
            jumps += 1
        previous = current
    return jumps


def _metrics(
    detector_name: str,
    frames: list[FrameEstimate],
    duration: float,
) -> FixtureDetectorMetrics:
    voiced = [
        frame for frame in frames if frame.state == "tracking" and frame.frequency_hz is not None
    ]
    frequencies = [frame.frequency_hz for frame in voiced if frame.frequency_hz is not None]
    jumps = _octave_jumps(frames)
    return FixtureDetectorMetrics(
        detector=detector_name,
        frame_count=len(frames),
        tracking_rate=_rate(len(voiced), len(frames)),
        quiet_rate=_rate(sum(1 for frame in frames if frame.state == "quiet"), len(frames)),
        uncertain_rate=_rate(sum(1 for frame in frames if frame.state == "uncertain"), len(frames)),
        median_f0_hz=(float(np.median(frequencies)) if frequencies else None),
        p5_f0_hz=_percentile(frequencies, 5.0),
        p95_f0_hz=_percentile(frequencies, 95.0),
        octave_jumps=jumps,
        octave_jumps_per_second=(jumps / duration) if duration else 0.0,
        median_confidence=(
            float(np.median([frame.confidence for frame in voiced])) if voiced else None
        ),
    )


def run_fixtures(
    directory: Path,
    *,
    detectors: tuple[str, ...] | None = None,
    window_seconds: float = 0.048,
    hop_seconds: float = 0.012,
    fmin_hz: float = 65.0,
    fmax_hz: float = 1000.0,
) -> FixtureReport:
    files = load_fixtures(directory)
    names = detectors if detectors is not None else DEFAULT_ORDER
    unavailable: dict[str, str] = {}
    fixtures: list[FixtureMetrics] = []

    for fixture in files:
        framing = Framing(
            sample_rate_hz=fixture.sample_rate_hz,
            window_seconds=window_seconds,
            hop_seconds=hop_seconds,
        )
        results: list[FixtureDetectorMetrics] = []
        for name in names:
            try:
                detector = create_detector(name)
            except DetectorUnavailable as error:
                unavailable[name] = str(error)
                continue
            frames = detector.analyze(
                fixture.samples,
                fixture.sample_rate_hz,
                framing,
                fmin_hz=fmin_hz,
                fmax_hz=fmax_hz,
            )
            results.append(_metrics(detector.info.name, frames, fixture.duration_seconds))
        fixtures.append(
            FixtureMetrics(
                name=fixture.name,
                path=fixture.path,
                sample_rate_hz=fixture.sample_rate_hz,
                duration_seconds=fixture.duration_seconds,
                results=tuple(results),
            )
        )

    first_rate = files[0].sample_rate_hz if files else 22050
    return FixtureReport(
        directory=str(directory),
        framing=Framing(
            sample_rate_hz=first_rate,
            window_seconds=window_seconds,
            hop_seconds=hop_seconds,
        ),
        fixtures=tuple(fixtures),
        unavailable=unavailable,
    )
