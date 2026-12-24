"""Estimativa de F0 com pYIN (Librosa).

O módulo é independente de HTTP: recebe um sinal e a taxa de amostragem,
devolve frames de pitch ou um :class:`AnalysisResult`. A implementação usa
``librosa.pyin`` como baseline e pode ser substituída sem alterar os contratos.

Decisões:

- Entrada 1-D é mono; entrada 2-D segue a convenção ``(amostras, canais)`` e é
  reduzida a mono pela média dos canais. Isso evita que a Librosa interprete
  canais como amostras.
- Frames sem pitch são preservados com ``frequency_hz=None`` e ``voiced=False``.
- A confiança é a probabilidade de vozeamento do pYIN; ela **não** é uma
  probabilidade calibrada de acerto e não deve ser usada sozinha como prova de
  precisão.
"""

from __future__ import annotations

import math
from dataclasses import dataclass
from numbers import Integral
from typing import Final

import librosa
import numpy as np

from app.audio_engine.contracts import (
    AlgorithmInfo,
    AnalysisResult,
    AudioMetadata,
    PitchFrame,
)
from app.audio_engine.pyin import CancelCheck, ProgressCallback, pyin
from app.audio_engine.segmentation import SegmentationConfig, segment_notes

ANALYZER_NAME: Final = "librosa.pyin"
ANALYZER_VERSION: Final = librosa.__version__

# Abaixo deste número de períodos da menor F0, a janela é curta demais para
# uma estimativa estável. É uma heurística documentada, não um teorema.
_MIN_PERIODS_PER_WINDOW: Final = 2.5


@dataclass(frozen=True, slots=True)
class PitchConfig:
    """Parâmetros do estimador de F0.

    Os valores padrão cobrem uma faixa vocal ampla (C2 a B5) com janela de
    ~93 ms e passo de ~11,6 ms a 22.050 Hz. Em taxas de amostragem maiores, a
    janela em segundos diminui; o estimador valida se ela ainda é suficiente
    para ``fmin_hz``.

    Limite superior: o YIN procura o primeiro mínimo a partir de
    ``sr / fmax``. Quando a F0 real fica muito próxima desse limite, o mínimo
    cai na borda da busca e o estimador escolhe o dobro do período (uma oitava
    abaixo). Com ``fmax_hz=1000`` isso acontece em 987,77 Hz (B5). Para cobrir
    C6 (1046,5 Hz) com margem, use ``fmax_hz=1200`` explicitamente; o valor
    maior também aumenta a chance de frames de ruído serem classificados como
    vozeados, então não é o padrão.
    """

    fmin_hz: float = 65.0
    fmax_hz: float = 1000.0
    frame_length: int = 2048
    hop_length: int = 256
    resolution_semitones: float = 0.1
    center: bool = True

    def __post_init__(self) -> None:
        if not math.isfinite(self.fmin_hz) or self.fmin_hz <= 0:
            raise ValueError("fmin_hz deve ser uma frequência finita e positiva.")
        if not math.isfinite(self.fmax_hz) or self.fmax_hz <= 0:
            raise ValueError("fmax_hz deve ser uma frequência finita e positiva.")
        if self.fmin_hz >= self.fmax_hz:
            raise ValueError("fmin_hz deve ser menor que fmax_hz.")

        if self.frame_length < 2:
            raise ValueError("frame_length deve ser pelo menos 2 amostras.")
        if self.hop_length < 1:
            raise ValueError("hop_length deve ser positivo.")
        if self.hop_length > self.frame_length:
            raise ValueError("hop_length não pode ser maior que frame_length.")

        if not math.isfinite(self.resolution_semitones) or not (
            0 < self.resolution_semitones <= 1.0
        ):
            raise ValueError("resolution_semitones deve estar em (0, 1].")


def _validate_sample_rate(sample_rate_hz: int) -> int:
    if isinstance(sample_rate_hz, bool) or not isinstance(sample_rate_hz, Integral):
        raise ValueError("sample_rate_hz deve ser um inteiro.")
    sample_rate = int(sample_rate_hz)
    if sample_rate <= 0:
        raise ValueError("sample_rate_hz deve ser positivo.")
    return sample_rate


def _validate_config_for_sample_rate(config: PitchConfig, sample_rate_hz: int) -> None:
    if config.fmax_hz >= sample_rate_hz / 2:
        raise ValueError(
            f"fmax_hz deve ser menor que a frequência de Nyquist ({sample_rate_hz / 2:.0f} Hz)."
        )

    minimum_frame_length = math.ceil(_MIN_PERIODS_PER_WINDOW * sample_rate_hz / config.fmin_hz)
    if config.frame_length < minimum_frame_length:
        raise ValueError(
            "frame_length é curto demais para fmin_hz nesta taxa de amostragem: "
            f"use pelo menos {minimum_frame_length} amostras."
        )


def _prepare_signal(signal: np.ndarray, sample_rate_hz: int) -> tuple[np.ndarray, int]:
    """Valida o sinal e o converte para mono float64.

    Retorna ``(mono, channels)``. Entradas 2-D devem estar no formato
    ``(amostras, canais)``; a média dos canais é usada como downmix.
    """
    _validate_sample_rate(sample_rate_hz)

    array = np.asarray(signal, dtype=np.float64)
    if array.ndim == 1:
        channels = 1
        mono = array
    elif array.ndim == 2:
        if array.shape[1] == 0:
            raise ValueError("O sinal não pode ter zero canais.")
        channels = int(array.shape[1])
        mono = array.mean(axis=1)
    else:
        raise ValueError("O sinal deve ser 1-D (mono) ou 2-D (amostras, canais).")

    if mono.size == 0:
        raise ValueError("O sinal não pode estar vazio.")
    if not np.all(np.isfinite(mono)):
        raise ValueError("O sinal não pode conter NaN ou infinito.")

    return mono, channels


def _frame_times(
    frame_count: int,
    sample_rate_hz: int,
    config: PitchConfig,
) -> np.ndarray:
    """Instantes de referência dos frames (centro da janela), em segundos."""
    offset = 0.0 if config.center else config.frame_length / (2.0 * sample_rate_hz)
    return np.arange(frame_count) * config.hop_length / sample_rate_hz + offset


def _estimate_frames(
    mono: np.ndarray,
    sample_rate_hz: int,
    config: PitchConfig,
    *,
    cancel_check: CancelCheck | None = None,
    progress: ProgressCallback | None = None,
) -> tuple[PitchFrame, ...]:
    f0, voiced_flag, voiced_prob = pyin(
        mono,
        fmin=config.fmin_hz,
        fmax=config.fmax_hz,
        sr=sample_rate_hz,
        frame_length=config.frame_length,
        hop_length=config.hop_length,
        resolution=config.resolution_semitones,
        center=config.center,
        fill_na=np.nan,
        cancel_check=cancel_check,
        progress=progress,
    )
    if cancel_check is not None:
        cancel_check()

    times = _frame_times(len(f0), sample_rate_hz, config)
    frames: list[PitchFrame] = []

    for index, time_seconds in enumerate(times):
        frequency = float(f0[index])
        confidence = float(voiced_prob[index])
        if not math.isfinite(confidence):
            confidence = 0.0
        confidence = min(1.0, max(0.0, confidence))

        voiced = bool(voiced_flag[index]) and math.isfinite(frequency)
        frames.append(
            PitchFrame(
                time_seconds=float(time_seconds),
                frequency_hz=frequency if voiced else None,
                confidence=confidence,
                voiced=voiced,
            )
        )

    return tuple(frames)


def estimate_pitch(
    signal: np.ndarray,
    sample_rate_hz: int,
    config: PitchConfig | None = None,
    *,
    cancel_check: CancelCheck | None = None,
    progress: ProgressCallback | None = None,
) -> tuple[PitchFrame, ...]:
    """Estima F0 ao longo do sinal e retorna um frame por janela.

    Não segmenta notas e não descarta frames sem pitch. ``cancel_check`` e
    ``progress`` são opcionais e não alteram o resultado.
    """
    mono, _channels = _prepare_signal(signal, sample_rate_hz)
    sample_rate = _validate_sample_rate(sample_rate_hz)
    effective_config = config or PitchConfig()
    _validate_config_for_sample_rate(effective_config, sample_rate)
    return _estimate_frames(
        mono,
        sample_rate,
        effective_config,
        cancel_check=cancel_check,
        progress=progress,
    )


def analyze_pitch(
    signal: np.ndarray,
    sample_rate_hz: int,
    *,
    config: PitchConfig | None = None,
    segmentation_config: SegmentationConfig | None = None,
    analysis_id: str | None = None,
    cancel_check: CancelCheck | None = None,
    progress: ProgressCallback | None = None,
) -> AnalysisResult:
    """Executa a análise de pitch, segmenta notas e monta um :class:`AnalysisResult`.

    ``notes`` deriva dos frames; o contorno original permanece intacto.
    ``cancel_check`` e ``progress`` são opcionais e não alteram o resultado.
    """
    mono, channels = _prepare_signal(signal, sample_rate_hz)
    sample_rate = _validate_sample_rate(sample_rate_hz)
    effective_config = config or PitchConfig()
    _validate_config_for_sample_rate(effective_config, sample_rate)
    effective_segmentation = segmentation_config or SegmentationConfig()

    frames = _estimate_frames(
        mono,
        sample_rate,
        effective_config,
        cancel_check=cancel_check,
        progress=progress,
    )
    if cancel_check is not None:
        cancel_check()
    if progress is not None:
        progress("segmenting", None, None)
    if cancel_check is not None:
        cancel_check()
    duration_seconds = mono.size / sample_rate
    notes = segment_notes(frames, effective_segmentation)
    if cancel_check is not None:
        cancel_check()

    warnings: list[str] = []
    if duration_seconds < effective_config.frame_length / sample_rate:
        warnings.append(
            "Áudio mais curto que uma janela de análise; o resultado pode ser instável."
        )
    if not any(frame.voiced for frame in frames):
        warnings.append("Nenhum frame com pitch foi detectado.")
    elif not notes:
        warnings.append("Nenhuma nota musical estável foi segmentada.")

    return AnalysisResult(
        analysis_id=analysis_id,
        audio=AudioMetadata(
            sample_rate_hz=sample_rate,
            duration_seconds=duration_seconds,
            channels=channels,
        ),
        pitch_frames=frames,
        notes=notes,
        algorithm=AlgorithmInfo(
            name=ANALYZER_NAME,
            version=ANALYZER_VERSION,
            parameters={
                "fmin_hz": effective_config.fmin_hz,
                "fmax_hz": effective_config.fmax_hz,
                "frame_length": effective_config.frame_length,
                "hop_length": effective_config.hop_length,
                "resolution_semitones": effective_config.resolution_semitones,
                "center": effective_config.center,
                "segmentation_min_note_seconds": effective_segmentation.min_note_seconds,
                "segmentation_smoothing_seconds": effective_segmentation.smoothing_seconds,
                "segmentation_drift_window_seconds": effective_segmentation.drift_window_seconds,
                "segmentation_max_drift_cents_per_second": (
                    effective_segmentation.max_drift_cents_per_second
                ),
                "segmentation_max_spread_cents": effective_segmentation.max_spread_cents,
                "segmentation_note_change_cents": effective_segmentation.note_change_cents,
                "segmentation_max_interruption_seconds": (
                    effective_segmentation.max_interruption_seconds
                ),
            },
        ),
        warnings=tuple(warnings),
    )
