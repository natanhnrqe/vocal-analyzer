"""Registro de adaptadores disponíveis na PoC."""

from __future__ import annotations

from collections.abc import Callable

from research.pitch_benchmark.detectors.aubio_detector import AubioDetector
from research.pitch_benchmark.detectors.frontend_yin import FrontendYinDetector
from research.pitch_benchmark.detectors.praat import PraatDetector
from research.pitch_benchmark.detectors.pyin_detector import PyinDetector
from research.pitch_benchmark.models import Detector, DetectorUnavailable

Factory = Callable[[], Detector]

FACTORIES: dict[str, Factory] = {
    "frontend-yin": lambda: FrontendYinDetector(tracker=False),
    "frontend-live": lambda: FrontendYinDetector(tracker=True),
    "aubio-yin": lambda: AubioDetector("yin"),
    "aubio-yinfft": lambda: AubioDetector("yinfft"),
    "aubio-yinfast": lambda: AubioDetector("yinfast"),
    "praat-ac": PraatDetector,
    "librosa-pyin": PyinDetector,
}

DEFAULT_ORDER: tuple[str, ...] = (
    "frontend-live",
    "frontend-yin",
    "aubio-yin",
    "aubio-yinfft",
    "aubio-yinfast",
    "praat-ac",
    "librosa-pyin",
)


def create_detector(name: str) -> Detector:
    try:
        factory = FACTORIES[name]
    except KeyError as error:
        raise DetectorUnavailable(f"Detector desconhecido: {name}") from error
    return factory()


def detector_status() -> list[tuple[str, bool, str | None]]:
    """Lista ``(nome, disponível, erro)`` sem propagar falhas de importação."""
    status: list[tuple[str, bool, str | None]] = []
    for name in DEFAULT_ORDER:
        try:
            create_detector(name)
        except DetectorUnavailable as error:
            status.append((name, False, str(error)))
        else:
            status.append((name, True, None))
    return status


__all__ = [
    "DEFAULT_ORDER",
    "FACTORIES",
    "create_detector",
    "detector_status",
]
