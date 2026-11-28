"""Execução da avaliação: compara as estimativas com as referências do manifesto.

Regras de cálculo:

- Métricas de erro em cents consideram apenas frames vozeados com referência
  definida; frames sem pitch entram nas taxas de vozeamento.
- A janela de cada nota é aparada em ``margin_seconds`` nas duas pontas para
  reduzir o vazamento da janela de análise (93 ms por padrão).
- Erro de oitava usa a métrica do motor (``octave_error_rate``) com tolerância
  de 50 cents.
- Gravações sem notas são avaliadas qualitativamente: taxa de vozeamento,
  saltos de oitava, confiança e faixa de F0. Confiança **não** é tratada como
  garantia de precisão.
"""

from __future__ import annotations

from collections.abc import Sequence
from dataclasses import dataclass
from itertools import pairwise
from pathlib import Path

import numpy as np

from app.audio_engine.contracts import PitchFrame
from app.audio_engine.metrics import cents_error, octave_error_rate
from app.audio_engine.pitch import ANALYZER_NAME, ANALYZER_VERSION, PitchConfig, estimate_pitch
from evaluation.audio import LoadedAudio, load_audio
from evaluation.manifest import EvaluationManifest, ReferenceNote, ReferenceRecording

ONSET_TOLERANCE_CENTS = 50.0
OCTAVE_TOLERANCE_CENTS = 50.0
HIGH_CONFIDENCE_THRESHOLD = 0.5
DEFAULT_BOUNDARY_MARGIN_SECONDS = 0.05

_CENTS_PER_OCTAVE = 1200.0


def _mean(values: list[float]) -> float | None:
    return sum(values) / len(values) if values else None


def _median(values: list[float]) -> float | None:
    return float(np.median(values)) if values else None


def _percentile(values: list[float], quantile: float) -> float | None:
    return float(np.percentile(values, quantile)) if values else None


@dataclass(frozen=True, slots=True)
class NoteEvaluation:
    """Métricas de uma nota com referência conhecida."""

    label: str
    kind: str
    start_seconds: float
    end_seconds: float
    reference_hz: float
    frame_count: int
    voiced_count: int
    unvoiced_count: int
    voiced_rate: float
    mean_abs_cents_error: float | None
    median_cents_error: float | None
    p95_abs_cents_error: float | None
    octave_error_rate: float | None
    onset_settle_seconds: float | None
    vibrato_depth_cents: float | None
    vibrato_extent_cents: float | None
    vibrato_center_error_cents: float | None


@dataclass(frozen=True, slots=True)
class GapEvaluation:
    """Comportamento do estimador em um trecho entre duas notas."""

    start_seconds: float
    end_seconds: float
    frame_count: int
    voiced_count: int
    voiced_rate: float
    octave_jumps: int


@dataclass(frozen=True, slots=True)
class RecordingEvaluation:
    """Resultado da avaliação de uma gravação."""

    id: str
    path: str
    description: str
    duration_seconds: float
    sample_rate_hz: int
    original_sample_rate_hz: int
    channels: int
    total_frames: int
    notes: tuple[NoteEvaluation, ...]
    gaps: tuple[GapEvaluation, ...]
    voiced_rate: float
    octave_jumps: int
    median_f0_hz: float | None
    p5_f0_hz: float | None
    p95_f0_hz: float | None
    mean_confidence: float
    median_confidence: float
    high_confidence_voiced_rate: float


@dataclass(frozen=True, slots=True)
class AggregateEvaluation:
    """Consolidação de todas as notas avaliadas."""

    recordings_evaluated: int
    notes_evaluated: int
    note_frames: int
    voiced_frames: int
    unvoiced_frames: int
    voiced_rate: float
    mean_abs_cents_error: float | None
    octave_error_rate: float | None
    octave_error_frames: int
    worst_note_label: str | None


@dataclass(frozen=True, slots=True)
class EvaluationReport:
    """Relatório completo de uma rodada de avaliação."""

    manifest_path: str
    analysis_sample_rate_hz: int
    analyzer: str
    analyzer_version: str
    config: dict[str, float | int | bool]
    recordings: tuple[RecordingEvaluation, ...]
    aggregate: AggregateEvaluation


def _window_frames(
    frames: tuple[PitchFrame, ...], start: float, end: float, margin: float
) -> list[PitchFrame]:
    return [frame for frame in frames if start + margin <= frame.time_seconds <= end - margin]


def _deviations(voiced: list[PitchFrame], reference_hz: float) -> list[float]:
    return [
        cents_error(frame.frequency_hz, reference_hz)
        for frame in voiced
        if frame.frequency_hz is not None
    ]


def _onset_settle_seconds(frames: tuple[PitchFrame, ...], note: ReferenceNote) -> float | None:
    for frame in frames:
        if frame.time_seconds < note.start_seconds:
            continue
        if frame.time_seconds > note.end_seconds:
            break
        if frame.frequency_hz is None:
            continue
        deviation = abs(cents_error(frame.frequency_hz, note.frequency_hz))
        if deviation <= ONSET_TOLERANCE_CENTS:
            return frame.time_seconds - note.start_seconds
    return None


def _count_octave_jumps(frames: Sequence[PitchFrame]) -> int:
    """Conta dobramentos/halvings de F0 entre janelas de análise **adjacentes**.

    Pares separados por frames não vozeados (silêncio, consoante) não contam:
    uma mudança real de nota através de uma pausa não é erro de oitava.
    """
    jumps = 0
    for previous, current in pairwise(frames):
        if previous.frequency_hz is None or current.frequency_hz is None:
            continue
        deviation = abs(cents_error(current.frequency_hz, previous.frequency_hz))
        if abs(deviation - _CENTS_PER_OCTAVE) <= OCTAVE_TOLERANCE_CENTS:
            jumps += 1
    return jumps


def evaluate_note(
    note: ReferenceNote,
    frames: tuple[PitchFrame, ...],
    *,
    margin_seconds: float,
    recording_id: str,
) -> NoteEvaluation:
    """Avalia uma nota com referência contra os frames estimados."""
    window = note.end_seconds - note.start_seconds
    margin = min(margin_seconds, window / 4.0)
    selected = _window_frames(frames, note.start_seconds, note.end_seconds, margin)
    if not selected:
        raise ValueError(
            f"gravação {recording_id!r}, nota {note.label!r}: janela sem frames "
            f"({window:.3f}s, margem {margin:.3f}s)."
        )

    voiced = [frame for frame in selected if frame.voiced and frame.frequency_hz is not None]
    deviations = _deviations(voiced, note.frequency_hz)
    absolute = [abs(value) for value in deviations]

    onset = None
    if note.kind == "sustained":
        onset = _onset_settle_seconds(frames, note)

    vibrato_center = None
    vibrato_extent = None
    if note.kind == "vibrato" and deviations:
        vibrato_center = _median(deviations)
        low = _percentile(deviations, 5.0)
        high = _percentile(deviations, 95.0)
        if low is not None and high is not None:
            vibrato_extent = (high - low) / 2.0

    return NoteEvaluation(
        label=note.label,
        kind=note.kind,
        start_seconds=note.start_seconds,
        end_seconds=note.end_seconds,
        reference_hz=note.frequency_hz,
        frame_count=len(selected),
        voiced_count=len(voiced),
        unvoiced_count=len(selected) - len(voiced),
        voiced_rate=len(voiced) / len(selected),
        mean_abs_cents_error=_mean(absolute),
        median_cents_error=_median(deviations),
        p95_abs_cents_error=_percentile(absolute, 95.0),
        octave_error_rate=(
            octave_error_rate(
                [frame.frequency_hz for frame in voiced],
                [note.frequency_hz] * len(voiced),
                tolerance_cents=OCTAVE_TOLERANCE_CENTS,
            )
            if voiced
            else None
        ),
        onset_settle_seconds=onset,
        vibrato_depth_cents=note.vibrato_depth_cents,
        vibrato_extent_cents=vibrato_extent,
        vibrato_center_error_cents=vibrato_center,
    )


def evaluate_gap(
    previous: ReferenceNote,
    following: ReferenceNote,
    frames: tuple[PitchFrame, ...],
) -> GapEvaluation:
    """Avalia o trecho entre duas notas (transição, silêncio ou glissando)."""
    selected = [
        frame
        for frame in frames
        if previous.end_seconds <= frame.time_seconds <= following.start_seconds
    ]
    voiced = [frame for frame in selected if frame.voiced and frame.frequency_hz is not None]
    return GapEvaluation(
        start_seconds=previous.end_seconds,
        end_seconds=following.start_seconds,
        frame_count=len(selected),
        voiced_count=len(voiced),
        voiced_rate=len(voiced) / len(selected) if selected else 0.0,
        octave_jumps=_count_octave_jumps(selected),
    )


def _whole_recording_stats(frames: tuple[PitchFrame, ...]) -> dict[str, float | None]:
    total = len(frames)
    voiced = [frame for frame in frames if frame.voiced and frame.frequency_hz is not None]
    frequencies = [frame.frequency_hz for frame in voiced]
    confidences = [frame.confidence for frame in frames]

    high_confidence = sum(
        1 for frame in frames if frame.voiced and frame.confidence >= HIGH_CONFIDENCE_THRESHOLD
    )
    return {
        "voiced_rate": len(voiced) / total if total else 0.0,
        "octave_jumps": _count_octave_jumps(frames),
        "median_f0_hz": _median(frequencies),
        "p5_f0_hz": _percentile(frequencies, 5.0),
        "p95_f0_hz": _percentile(frequencies, 95.0),
        "mean_confidence": _mean(confidences) or 0.0,
        "median_confidence": _median(confidences) or 0.0,
        "high_confidence_voiced_rate": high_confidence / total if total else 0.0,
    }


def evaluate_recording(
    recording: ReferenceRecording,
    base_dir: Path,
    *,
    config: PitchConfig,
    sample_rate_hz: int,
    margin_seconds: float = DEFAULT_BOUNDARY_MARGIN_SECONDS,
) -> RecordingEvaluation:
    """Carrega, estima e compara uma gravação do manifesto."""
    audio: LoadedAudio = load_audio(base_dir / recording.path, sample_rate_hz)
    frames = estimate_pitch(audio.samples, audio.sample_rate_hz, config)

    notes = tuple(
        evaluate_note(note, frames, margin_seconds=margin_seconds, recording_id=recording.id)
        for note in recording.notes
    )
    gaps = tuple(
        evaluate_gap(previous, following, frames)
        for previous, following in pairwise(recording.notes)
        if following.start_seconds > previous.end_seconds
    )

    stats = _whole_recording_stats(frames)
    return RecordingEvaluation(
        id=recording.id,
        path=recording.path,
        description=recording.description,
        duration_seconds=audio.duration_seconds,
        sample_rate_hz=audio.sample_rate_hz,
        original_sample_rate_hz=audio.original_sample_rate_hz,
        channels=audio.channels,
        total_frames=len(frames),
        notes=notes,
        gaps=gaps,
        voiced_rate=float(stats["voiced_rate"]),
        octave_jumps=int(stats["octave_jumps"]),
        median_f0_hz=stats["median_f0_hz"],
        p5_f0_hz=stats["p5_f0_hz"],
        p95_f0_hz=stats["p95_f0_hz"],
        mean_confidence=float(stats["mean_confidence"]),
        median_confidence=float(stats["median_confidence"]),
        high_confidence_voiced_rate=float(stats["high_confidence_voiced_rate"]),
    )


def _aggregate(recordings: tuple[RecordingEvaluation, ...]) -> AggregateEvaluation:
    notes = [note for recording in recordings for note in recording.notes]
    note_frames = sum(note.frame_count for note in notes)
    voiced_frames = sum(note.voiced_count for note in notes)
    unvoiced_frames = note_frames - voiced_frames

    mean_abs = None
    octave_rate = None
    worst = None
    if voiced_frames:
        weighted = [
            note.mean_abs_cents_error for note in notes if note.mean_abs_cents_error is not None
        ]
        if weighted:
            mean_abs = sum(weighted) / len(weighted)
        octave_frames = sum(
            round(note.octave_error_rate * note.voiced_count)
            for note in notes
            if note.octave_error_rate is not None
        )
        octave_rate = octave_frames / voiced_frames
        comparable = [note for note in notes if note.mean_abs_cents_error is not None]
        if comparable:
            worst = max(comparable, key=lambda note: note.mean_abs_cents_error).label

    return AggregateEvaluation(
        recordings_evaluated=len(recordings),
        notes_evaluated=len(notes),
        note_frames=note_frames,
        voiced_frames=voiced_frames,
        unvoiced_frames=unvoiced_frames,
        voiced_rate=voiced_frames / note_frames if note_frames else 0.0,
        mean_abs_cents_error=mean_abs,
        octave_error_rate=octave_rate,
        octave_error_frames=(round(octave_rate * voiced_frames) if octave_rate is not None else 0),
        worst_note_label=worst,
    )


def _config_to_dict(config: PitchConfig) -> dict[str, float | int | bool]:
    return {
        "fmin_hz": config.fmin_hz,
        "fmax_hz": config.fmax_hz,
        "frame_length": config.frame_length,
        "hop_length": config.hop_length,
        "resolution_semitones": config.resolution_semitones,
        "center": config.center,
    }


def evaluate_manifest(
    manifest: EvaluationManifest,
    manifest_path: Path,
    *,
    config: PitchConfig | None = None,
    sample_rate_hz: int | None = None,
    margin_seconds: float = DEFAULT_BOUNDARY_MARGIN_SECONDS,
) -> EvaluationReport:
    """Avalia todas as gravações do manifesto e consolida as métricas."""
    effective_config = config or PitchConfig()
    effective_rate = sample_rate_hz or manifest.analysis_sample_rate_hz
    base_dir = Path(manifest_path).resolve().parent

    recordings = tuple(
        evaluate_recording(
            recording,
            base_dir,
            config=effective_config,
            sample_rate_hz=effective_rate,
            margin_seconds=margin_seconds,
        )
        for recording in manifest.recordings
    )

    return EvaluationReport(
        manifest_path=str(Path(manifest_path)),
        analysis_sample_rate_hz=effective_rate,
        analyzer=ANALYZER_NAME,
        analyzer_version=ANALYZER_VERSION,
        config=_config_to_dict(effective_config),
        recordings=recordings,
        aggregate=_aggregate(recordings),
    )
