"""Caso de uso de análise de pitch de um arquivo de áudio."""

from dataclasses import replace
from typing import BinaryIO

from librosa.util.exceptions import ParameterError

from app.audio_engine.audio import (
    DEFAULT_ANALYSIS_SAMPLE_RATE_HZ,
    AudioDurationError,
    AudioLoadError,
    load_audio,
)
from app.audio_engine.contracts import AnalysisResult
from app.audio_engine.pitch import PitchConfig, analyze_pitch
from app.core.errors import AppError

DEFAULT_PITCH_CONFIG = PitchConfig()
FMAX_OPTIONS_HZ = (DEFAULT_PITCH_CONFIG.fmax_hz, 1200.0)
MAX_AUDIO_BYTES = 16 * 1024 * 1024
MAX_DURATION_SECONDS = 30


def analyze_audio(
    source: BinaryIO,
    *,
    fmin_hz: float | None = None,
    fmax_hz: float | None = None,
) -> AnalysisResult:
    """Prepara o áudio e executa o pYIN com os parâmetros efetivos."""
    try:
        config = replace(
            DEFAULT_PITCH_CONFIG,
            fmin_hz=DEFAULT_PITCH_CONFIG.fmin_hz if fmin_hz is None else fmin_hz,
            fmax_hz=DEFAULT_PITCH_CONFIG.fmax_hz if fmax_hz is None else fmax_hz,
        )
        if config.fmax_hz not in FMAX_OPTIONS_HZ:
            raise ValueError("fmax_hz deve ser 1000 ou 1200 Hz.")
    except ValueError as error:
        raise AppError(str(error), code="invalid_pitch_parameters", status_code=422) from error

    try:
        audio = load_audio(
            source,
            DEFAULT_ANALYSIS_SAMPLE_RATE_HZ,
            max_duration_seconds=MAX_DURATION_SECONDS,
        )
    except AudioDurationError as error:
        raise AppError(str(error), code="audio_too_long", status_code=413) from error
    except AudioLoadError as error:
        raise AppError(str(error), code="invalid_wav") from error

    try:
        return analyze_pitch(audio.samples, audio.sample_rate_hz, config=config)
    except (ValueError, OverflowError, ParameterError) as error:
        raise AppError(str(error), code="invalid_pitch_parameters", status_code=422) from error
