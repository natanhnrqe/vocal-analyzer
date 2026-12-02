"""Métricas do benchmark, calculadas por quadro e por segmento.

Regras deliberadas:

- ``tracking`` significa que o detector **apresentou uma nota**. Em trechos de
  silêncio, ruído ou fora da faixa, qualquer ``tracking`` é falso positivo.
- ``uncertain`` e ``quiet`` não são tratados como equivalentes a acerto: a
  taxa de acerto é sempre ``correct / frames``; reduzir incerteza sem acertar
  não melhora o número.
- Erro de oitava é um desvio próximo de ±1200 cents (tolerância de 50 cents),
  separado do erro mediano.
- Latência é o tempo de CPU por quadro; o atraso de algoritmo é
  ``janela / 2 + CPU`` para detectores causais.

Todas as taxas são percentuais (0 a 100).
"""

from __future__ import annotations

import math
from collections.abc import Sequence
from dataclasses import asdict, dataclass, field
from typing import Any

import numpy as np

from research.pitch_benchmark.models import (
    TUNING_TOLERANCE_CENTS,
    DetectorInfo,
    FrameEstimate,
    Framing,
    Segment,
    SegmentKind,
    TestCase,
)

OCTAVE_CENTS = 1200.0


def cents_error(frequency_hz: float, reference_hz: float) -> float:
    return 1200.0 * math.log2(frequency_hz / reference_hz)


def is_octave_error(cents: float) -> bool:
    multiple = round(cents / OCTAVE_CENTS)
    return multiple != 0 and abs(cents - OCTAVE_CENTS * multiple) <= TUNING_TOLERANCE_CENTS


def _rate(count: int, total: int) -> float:
    return 100.0 * count / total if total else 0.0


def _median(values: Sequence[float]) -> float | None:
    return float(np.median(values)) if values else None


def _percentile(values: Sequence[float], percentile: float) -> float | None:
    return float(np.percentile(values, percentile)) if values else None


@dataclass(frozen=True, slots=True)
class SegmentMetrics:
    label: str
    kind: SegmentKind
    contour: str
    start_seconds: float
    end_seconds: float
    event_seconds: float
    frame_count: int
    tracking: int
    uncertain: int
    quiet: int
    tracking_rate: float
    quiet_rate: float
    uncertain_rate: float
    correct: int
    correct_rate: float
    wrong_note: int
    octave_errors: int
    octave_error_rate: float
    out_of_range_estimates: int
    median_abs_cents: float | None
    p95_abs_cents: float | None
    median_confidence: float | None
    contour_mae_cents: float | None
    vibrato_center_error_cents: float | None
    vibrato_residual_p5_p95_cents: float | None
    settle_seconds: float | None


@dataclass(frozen=True, slots=True)
class StabilityMetrics:
    constant_segments: int
    frame_pairs: int
    octave_jumps: int
    octave_jumps_per_second: float | None
    median_delta_cents: float | None
    p95_delta_cents: float | None
    state_flaps: int
    flaps_per_second: float | None


@dataclass(frozen=True, slots=True)
class CaseMetrics:
    name: str
    category: str
    description: str
    duration_seconds: float
    segments: tuple[SegmentMetrics, ...]
    stability: StabilityMetrics


@dataclass(frozen=True, slots=True)
class AggregateMetrics:
    pitch_frames: int
    pitch_tracking: int
    pitch_correct: int
    pitch_wrong: int
    pitch_octave_errors: int
    pitch_tracking_rate: float
    pitch_correct_rate: float
    pitch_precision_50c: float
    pitch_octave_error_rate: float
    pitch_out_of_range_estimates: int
    pitch_median_abs_cents: float | None
    pitch_p95_abs_cents: float | None
    pitch_median_confidence: float | None
    silence_frames: int
    silence_tracking: int
    silence_false_note_rate: float
    silence_quiet_rate: float
    nonperiodic_frames: int
    nonperiodic_tracking: int
    nonperiodic_false_note_rate: float
    nonperiodic_quiet_rate: float
    out_of_range_frames: int
    out_of_range_tracking: int
    out_of_range_false_note_rate: float
    nonnote_frames: int
    nonnote_tracking: int
    nonnote_false_note_rate: float
    nonnote_median_confidence: float | None
    compute_p50_ms: float | None
    compute_p95_ms: float | None
    compute_mean_ms: float | None
    output_delay_p50_ms: float | None
    output_delay_p95_ms: float | None
    octave_jumps_per_second: float | None
    median_frame_delta_cents: float | None
    flaps_per_second: float | None


@dataclass(frozen=True, slots=True)
class DetectorMetrics:
    info: DetectorInfo
    cases: tuple[CaseMetrics, ...]
    aggregate: AggregateMetrics

    def to_dict(self) -> dict[str, Any]:
        return asdict(self)


def _frames_in(frames: Sequence[FrameEstimate], segment: Segment) -> list[FrameEstimate]:
    return [
        frame
        for frame in frames
        if segment.start_seconds <= frame.time_seconds <= segment.end_seconds
    ]


@dataclass(slots=True)
class _Pool:
    frames: int = 0
    tracking: int = 0
    quiet: int = 0
    uncertain: int = 0
    correct: int = 0
    octave: int = 0
    out_of_range: int = 0
    cents: list[float] = field(default_factory=list)
    confidence: list[float] = field(default_factory=list)


def _segment_metrics(
    segment: Segment,
    frames: Sequence[FrameEstimate],
    *,
    fmin_hz: float,
    fmax_hz: float,
    pool: _Pool,
) -> SegmentMetrics:
    selected = _frames_in(frames, segment)
    tracking_frames = [
        frame for frame in selected if frame.state == "tracking" and frame.frequency_hz is not None
    ]
    uncertain = sum(1 for frame in selected if frame.state == "uncertain")
    quiet = sum(1 for frame in selected if frame.state == "quiet")

    cents_values: list[float] = []
    correct = 0
    octave_errors = 0
    out_of_range = 0
    settle_seconds: float | None = None

    for frame in tracking_frames:
        frequency_hz = frame.frequency_hz
        assert frequency_hz is not None
        reference = segment.reference_at(frame.time_seconds)
        in_range = fmin_hz - 0.5 <= frequency_hz <= fmax_hz + 0.5
        if segment.kind == "pitch" and reference is not None:
            deviation = cents_error(frequency_hz, reference)
            cents_values.append(deviation)
            if in_range and abs(deviation) <= TUNING_TOLERANCE_CENTS:
                correct += 1
                if segment.contour == "constant" and settle_seconds is None:
                    settle_seconds = max(0.0, frame.time_seconds - segment.event_time)
            if is_octave_error(deviation):
                octave_errors += 1
        if not in_range:
            out_of_range += 1

    frame_count = len(selected)
    tracking = len(tracking_frames)
    confidence_values = (
        [frame.confidence for frame in tracking_frames]
        if segment.kind == "pitch"
        else [frame.confidence for frame in selected]
    )

    contour_mae: float | None = None
    vibrato_center: float | None = None
    vibrato_depth: float | None = None
    if cents_values and segment.contour in ("vibrato", "glissando"):
        contour_mae = float(np.mean(np.abs(cents_values)))
    if cents_values and segment.contour == "vibrato":
        vibrato_center = _median(cents_values)
        low = _percentile(cents_values, 5.0)
        high = _percentile(cents_values, 95.0)
        if low is not None and high is not None:
            vibrato_depth = high - low

    pool.frames += frame_count
    pool.tracking += tracking
    pool.quiet += quiet
    pool.uncertain += uncertain
    pool.correct += correct
    pool.octave += octave_errors
    pool.out_of_range += out_of_range
    pool.cents.extend(cents_values)
    if segment.kind == "pitch":
        pool.confidence.extend(frame.confidence for frame in tracking_frames)

    return SegmentMetrics(
        label=f"{segment.kind}@{segment.start_seconds:.2f}-{segment.end_seconds:.2f}",
        kind=segment.kind,
        contour=segment.contour,
        start_seconds=segment.start_seconds,
        end_seconds=segment.end_seconds,
        event_seconds=segment.event_time,
        frame_count=frame_count,
        tracking=tracking,
        uncertain=uncertain,
        quiet=quiet,
        tracking_rate=_rate(tracking, frame_count),
        quiet_rate=_rate(quiet, frame_count),
        uncertain_rate=_rate(uncertain, frame_count),
        correct=correct,
        correct_rate=_rate(correct, frame_count),
        wrong_note=tracking - correct,
        octave_errors=octave_errors,
        octave_error_rate=_rate(octave_errors, tracking),
        out_of_range_estimates=out_of_range,
        median_abs_cents=_median([abs(value) for value in cents_values]),
        p95_abs_cents=_percentile([abs(value) for value in cents_values], 95.0),
        median_confidence=_median(confidence_values),
        contour_mae_cents=contour_mae,
        vibrato_center_error_cents=vibrato_center,
        vibrato_residual_p5_p95_cents=vibrato_depth,
        settle_seconds=settle_seconds,
    )


def _stability_metrics(
    case: TestCase,
    frames: Sequence[FrameEstimate],
    *,
    fmin_hz: float,
    fmax_hz: float,
) -> tuple[StabilityMetrics, list[float]]:
    deltas: list[float] = []
    octave_jumps = 0
    flaps = 0
    frame_pairs = 0
    seconds = 0.0
    constant_segments = 0

    for segment in case.segments:
        if segment.kind != "pitch" or segment.contour != "constant":
            continue
        constant_segments += 1
        seconds += segment.duration_seconds
        selected = _frames_in(frames, segment)
        previous_tracking: bool | None = None
        previous_cents: float | None = None
        for frame in selected:
            tracking = frame.state == "tracking" and frame.frequency_hz is not None
            if previous_tracking is not None and tracking != previous_tracking:
                flaps += 1
            previous_tracking = tracking
            if not tracking or frame.frequency_hz is None:
                previous_cents = None
                continue
            reference = segment.reference_at(frame.time_seconds)
            if reference is None:
                previous_cents = None
                continue
            frequency_hz = frame.frequency_hz
            if not (fmin_hz - 0.5 <= frequency_hz <= fmax_hz + 0.5):
                previous_cents = None
                continue
            current = cents_error(frequency_hz, reference)
            if previous_cents is not None:
                frame_pairs += 1
                delta = abs(current - previous_cents)
                deltas.append(delta)
                if delta >= 1000.0:
                    octave_jumps += 1
            previous_cents = current

    metrics = StabilityMetrics(
        constant_segments=constant_segments,
        frame_pairs=frame_pairs,
        octave_jumps=octave_jumps,
        octave_jumps_per_second=(octave_jumps / seconds) if seconds else None,
        median_delta_cents=_median(deltas),
        p95_delta_cents=_percentile(deltas, 95.0),
        state_flaps=flaps,
        flaps_per_second=(flaps / seconds) if seconds else None,
    )
    return metrics, deltas


def evaluate_detector(
    info: DetectorInfo,
    cases: Sequence[TestCase],
    frames_by_case: dict[str, list[FrameEstimate]],
    framing: Framing,
    *,
    fmin_hz: float,
    fmax_hz: float,
) -> DetectorMetrics:
    case_metrics: list[CaseMetrics] = []
    pitch_pool = _Pool()
    silence_pool = _Pool()
    nonperiodic_pool = _Pool()
    out_of_range_pool = _Pool()
    nonnote_confidence: list[float] = []
    latency: list[float] = []
    stability: list[StabilityMetrics] = []
    all_deltas: list[float] = []

    for case in cases:
        frames = frames_by_case[case.name]
        latency.extend(frame.compute_ms for frame in frames)
        segment_metrics: list[SegmentMetrics] = []
        for segment in case.segments:
            if segment.kind == "pitch":
                pool = pitch_pool
            elif segment.kind == "silence":
                pool = silence_pool
            elif segment.kind == "nonperiodic":
                pool = nonperiodic_pool
            else:
                pool = out_of_range_pool
            metrics = _segment_metrics(
                segment,
                frames,
                fmin_hz=fmin_hz,
                fmax_hz=fmax_hz,
                pool=pool,
            )
            segment_metrics.append(metrics)
            if segment.kind != "pitch":
                nonnote_confidence.extend(frame.confidence for frame in _frames_in(frames, segment))

        case_stability, case_deltas = _stability_metrics(
            case,
            frames,
            fmin_hz=fmin_hz,
            fmax_hz=fmax_hz,
        )
        stability.append(case_stability)
        all_deltas.extend(case_deltas)
        case_metrics.append(
            CaseMetrics(
                name=case.name,
                category=case.category,
                description=case.description,
                duration_seconds=case.duration_seconds,
                segments=tuple(segment_metrics),
                stability=case_stability,
            )
        )

    nonnote_frames = silence_pool.frames + nonperiodic_pool.frames + out_of_range_pool.frames
    nonnote_tracking = (
        silence_pool.tracking + nonperiodic_pool.tracking + out_of_range_pool.tracking
    )
    total_jumps = sum(item.octave_jumps for item in stability)
    total_stability_seconds = 0.0
    for case in cases:
        for segment in case.segments:
            if segment.kind == "pitch" and segment.contour == "constant":
                total_stability_seconds += segment.duration_seconds
    total_flaps = sum(item.state_flaps for item in stability)
    p50 = _percentile(latency, 50.0)
    p95 = _percentile(latency, 95.0)
    half_window_ms = framing.window_ms / 2.0 if info.causal else None

    aggregate = AggregateMetrics(
        pitch_frames=pitch_pool.frames,
        pitch_tracking=pitch_pool.tracking,
        pitch_correct=pitch_pool.correct,
        pitch_wrong=pitch_pool.tracking - pitch_pool.correct,
        pitch_octave_errors=pitch_pool.octave,
        pitch_tracking_rate=_rate(pitch_pool.tracking, pitch_pool.frames),
        pitch_correct_rate=_rate(pitch_pool.correct, pitch_pool.frames),
        pitch_precision_50c=_rate(pitch_pool.correct, pitch_pool.tracking),
        pitch_octave_error_rate=_rate(pitch_pool.octave, pitch_pool.tracking),
        pitch_out_of_range_estimates=pitch_pool.out_of_range,
        pitch_median_abs_cents=_median([abs(value) for value in pitch_pool.cents]),
        pitch_p95_abs_cents=_percentile([abs(value) for value in pitch_pool.cents], 95.0),
        pitch_median_confidence=_median(pitch_pool.confidence),
        silence_frames=silence_pool.frames,
        silence_tracking=silence_pool.tracking,
        silence_false_note_rate=_rate(silence_pool.tracking, silence_pool.frames),
        silence_quiet_rate=_rate(silence_pool.quiet, silence_pool.frames),
        nonperiodic_frames=nonperiodic_pool.frames,
        nonperiodic_tracking=nonperiodic_pool.tracking,
        nonperiodic_false_note_rate=_rate(nonperiodic_pool.tracking, nonperiodic_pool.frames),
        nonperiodic_quiet_rate=_rate(nonperiodic_pool.quiet, nonperiodic_pool.frames),
        out_of_range_frames=out_of_range_pool.frames,
        out_of_range_tracking=out_of_range_pool.tracking,
        out_of_range_false_note_rate=_rate(out_of_range_pool.tracking, out_of_range_pool.frames),
        nonnote_frames=nonnote_frames,
        nonnote_tracking=nonnote_tracking,
        nonnote_false_note_rate=_rate(nonnote_tracking, nonnote_frames),
        nonnote_median_confidence=_median(nonnote_confidence),
        compute_p50_ms=p50,
        compute_p95_ms=p95,
        compute_mean_ms=(float(np.mean(latency)) if latency else None),
        output_delay_p50_ms=(
            None if half_window_ms is None or p50 is None else half_window_ms + p50
        ),
        output_delay_p95_ms=(
            None if half_window_ms is None or p95 is None else half_window_ms + p95
        ),
        octave_jumps_per_second=(
            total_jumps / total_stability_seconds if total_stability_seconds else None
        ),
        median_frame_delta_cents=_median(all_deltas),
        flaps_per_second=(
            total_flaps / total_stability_seconds if total_stability_seconds else None
        ),
    )

    return DetectorMetrics(info=info, cases=tuple(case_metrics), aggregate=aggregate)
