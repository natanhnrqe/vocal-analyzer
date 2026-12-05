"""Testes da PoC de benchmark de pitch (``research/pitch_benchmark``)."""

from __future__ import annotations

import json
import math

import numpy as np
import pytest

from research.pitch_benchmark.benchmark import BenchmarkConfig, run_benchmark
from research.pitch_benchmark.detectors import create_detector
from research.pitch_benchmark.detectors.frontend_yin import Tracker
from research.pitch_benchmark.metrics import (
    cents_error,
    evaluate_detector,
    is_octave_error,
)
from research.pitch_benchmark.models import (
    FrameEstimate,
    Framing,
    Segment,
    TestCase,
)
from research.pitch_benchmark.report import (
    render_console,
    render_json,
    render_markdown,
)
from research.pitch_benchmark.signals import (
    build_cases,
    harmonic_tone,
    white_noise,
)

RATE = 24000


def _framing() -> Framing:
    return Framing(RATE)


def _tone(frequency_hz: float, weights: tuple[float, ...] = (1.0,)) -> np.ndarray:
    return harmonic_tone(frequency_hz, 1.2, RATE, weights=weights)


def _relative_cents(estimate_hz: float, reference_hz: float) -> float:
    return 1200.0 * math.log2(estimate_hz / reference_hz)


def _analyze(name: str, signal: np.ndarray) -> list[FrameEstimate]:
    return create_detector(name).analyze(
        signal,
        RATE,
        _framing(),
        fmin_hz=65.0,
        fmax_hz=1000.0,
    )


class TestSignals:
    def test_cases_are_deterministic(self) -> None:
        first = build_cases(RATE)
        second = build_cases(RATE)
        assert [case.name for case in first] == [case.name for case in second]
        for left, right in zip(first, second, strict=True):
            assert np.array_equal(left.samples, right.samples)

    def test_every_case_is_finite_and_has_segments(self) -> None:
        for case in build_cases(RATE):
            assert np.all(np.isfinite(case.samples)), case.name
            assert case.segments, case.name
            assert case.duration_seconds > 0

    def test_pure_tone_peak_matches_requested_frequency(self) -> None:
        signal = harmonic_tone(440.0, 1.0, RATE, weights=(1.0,))
        spectrum = np.abs(np.fft.rfft(signal * np.hanning(signal.size)))
        peak_hz = float(np.argmax(spectrum) * RATE / signal.size)
        assert peak_hz == pytest.approx(440.0, abs=12.0)

    def test_noise_rms_matches_requested_dbfs(self) -> None:
        signal = white_noise(1.0, RATE, dbfs=-40.0, seed=3)
        rms = math.sqrt(float(np.mean(signal * signal)))
        assert 20.0 * math.log10(rms) == pytest.approx(-40.0, abs=0.5)

    def test_glissando_reference_uses_absolute_time(self) -> None:
        case = next(item for item in build_cases(RATE) if item.name == "glissando_a3_a4")
        segment = case.segments[0]
        assert segment.reference_at(0.0) == pytest.approx(220.0)
        assert segment.reference_at(0.5) == pytest.approx(220.0 * math.sqrt(2.0))
        assert segment.reference_at(1.0) == pytest.approx(440.0)

    def test_suite_covers_every_segment_kind(self) -> None:
        kinds = {segment.kind for case in build_cases(RATE) for segment in case.segments}
        assert kinds == {"pitch", "silence", "nonperiodic", "out_of_range"}

    def test_framing_matches_live_monitor(self) -> None:
        framing = Framing(22050)
        assert framing.window_samples == 1058
        assert framing.hop_samples == 265
        assert Framing(RATE).window_samples == 1152
        assert Framing(RATE).hop_samples == 288


class TestFrontendYinPort:
    def test_pure_tone_is_detected_within_one_cent(self) -> None:
        frames = _analyze("frontend-yin", _tone(440.0))
        tracked = [frame for frame in frames if frame.state == "tracking"]
        assert tracked
        frequencies = [frame.frequency_hz for frame in tracked if frame.frequency_hz is not None]
        assert np.median(frequencies) == pytest.approx(440.0, rel=1e-3)

    def test_digital_silence_is_quiet_and_never_tracks(self) -> None:
        frames = _analyze("frontend-yin", np.zeros(RATE, dtype=np.float64))
        assert all(frame.state == "quiet" for frame in frames)
        assert all(frame.frequency_hz is None for frame in frames)

    def test_room_noise_at_capture_start_is_quiet(self) -> None:
        frames = _analyze("frontend-yin", white_noise(1.2, RATE, dbfs=-56.0, seed=13))
        assert frames
        assert sum(frame.state == "uncertain" for frame in frames) <= 1
        assert all(frame.state == "quiet" for frame in frames[1:])

    def test_white_noise_is_never_reported_as_note(self) -> None:
        frames = _analyze("frontend-yin", white_noise(2.0, RATE, dbfs=-40.0, seed=7))
        settled = [frame for frame in frames if frame.time_seconds >= 1.0]
        assert settled
        assert all(frame.state != "tracking" for frame in settled)

    def test_dominant_second_harmonic_is_mapped_to_fundamental(self) -> None:
        frames = _analyze("frontend-yin", _tone(220.0, weights=(0.1, 0.9)))
        tracked = [frame.frequency_hz for frame in frames if frame.frequency_hz]
        assert np.median(tracked) == pytest.approx(220.0, rel=1e-3)

    def test_tone_above_fmax_is_not_presented(self) -> None:
        frames = _analyze("frontend-yin", _tone(1046.5))
        assert all(frame.state != "tracking" for frame in frames)


class TestTracker:
    def test_octave_change_needs_confirmation(self) -> None:
        tracker = Tracker()
        for _ in range(3):
            state, frequency = tracker.observe("tracking", 220.0, 0.99)
            assert state == "tracking"
            assert frequency == pytest.approx(220.0)

        state, frequency = tracker.observe("tracking", 440.0, 0.99)
        assert state == "uncertain"
        assert frequency is None

        state, frequency = tracker.observe("tracking", 440.0, 0.99)
        assert state == "tracking"
        assert frequency == pytest.approx(440.0)

    def test_missing_frequency_clears_history(self) -> None:
        tracker = Tracker()
        tracker.observe("tracking", 220.0, 0.99)
        assert tracker.observe("uncertain", None, 0.0) == ("uncertain", None)
        assert tracker.previous is None


class TestMetrics:
    def test_cents_and_octave_detection(self) -> None:
        assert cents_error(880.0, 440.0) == pytest.approx(1200.0)
        assert is_octave_error(1190.0)
        assert is_octave_error(-1205.0)
        assert not is_octave_error(600.0)
        assert not is_octave_error(0.0)

    def _case(self) -> TestCase:
        return TestCase(
            name="demo",
            description="demo",
            category="voice",
            samples=np.zeros(RATE, dtype=np.float64),
            sample_rate_hz=RATE,
            segments=(
                Segment(0.0, 0.5, "pitch", reference_hz=440.0),
                Segment(0.5, 1.0, "nonperiodic"),
            ),
        )

    def _frame(
        self,
        index: int,
        time_seconds: float,
        frequency_hz: float | None,
        state: str,
    ) -> FrameEstimate:
        return FrameEstimate(
            index=index,
            time_seconds=time_seconds,
            frequency_hz=frequency_hz,
            confidence=0.5,
            state=state,  # type: ignore[arg-type]
            compute_ms=1.0,
        )

    def test_uncertain_is_not_counted_as_correct(self) -> None:
        case = self._case()
        frames = [
            self._frame(0, 0.1, None, "uncertain"),
            self._frame(1, 0.2, 440.0, "tracking"),
        ]
        metrics = evaluate_detector(
            create_detector("frontend-yin").info,
            [case],
            {case.name: frames},
            _framing(),
            fmin_hz=65.0,
            fmax_hz=1000.0,
        )
        aggregate = metrics.aggregate
        assert aggregate.pitch_frames == 2
        assert aggregate.pitch_tracking == 1
        assert aggregate.pitch_correct == 1
        assert aggregate.pitch_correct_rate == pytest.approx(50.0)

    def test_noise_frames_reported_as_note_are_false_positives(self) -> None:
        case = self._case()
        frames = [
            self._frame(0, 0.1, 440.0, "tracking"),
            self._frame(1, 0.7, 100.0, "tracking"),
            self._frame(2, 0.8, None, "quiet"),
        ]
        metrics = evaluate_detector(
            create_detector("frontend-yin").info,
            [case],
            {case.name: frames},
            _framing(),
            fmin_hz=65.0,
            fmax_hz=1000.0,
        )
        aggregate = metrics.aggregate
        assert aggregate.nonperiodic_frames == 2
        assert aggregate.nonperiodic_tracking == 1
        assert aggregate.nonperiodic_false_note_rate == pytest.approx(50.0)
        assert aggregate.nonnote_tracking == 1
        assert aggregate.nonnote_frames == 2

    def test_tracking_outside_range_counts_as_error(self) -> None:
        case = self._case()
        frames = [
            self._frame(0, 0.1, 1200.0, "tracking"),
            self._frame(1, 0.2, 440.0, "tracking"),
        ]
        metrics = evaluate_detector(
            create_detector("frontend-yin").info,
            [case],
            {case.name: frames},
            _framing(),
            fmin_hz=65.0,
            fmax_hz=1000.0,
        )
        segment = metrics.cases[0].segments[0]
        assert segment.tracking == 2
        assert segment.correct == 1
        assert segment.out_of_range_estimates == 1

    def test_octave_error_is_counted_separately(self) -> None:
        case = self._case()
        frames = [self._frame(0, 0.1, 880.0, "tracking")]
        metrics = evaluate_detector(
            create_detector("frontend-yin").info,
            [case],
            {case.name: frames},
            _framing(),
            fmin_hz=65.0,
            fmax_hz=1000.0,
        )
        segment = metrics.cases[0].segments[0]
        assert segment.correct == 0
        assert segment.octave_errors == 1
        assert segment.median_abs_cents == pytest.approx(1200.0)


class TestOptionalDetectors:
    def test_aubio_yin_tracks_pure_tone(self) -> None:
        pytest.importorskip("aubio")
        frames = _analyze("aubio-yin", _tone(440.0))
        frequencies = [frame.frequency_hz for frame in frames if frame.frequency_hz]
        assert frequencies
        assert np.median(frequencies) == pytest.approx(440.0, abs=2.0)

    def test_praat_rejects_white_noise(self) -> None:
        pytest.importorskip("parselmouth")
        frames = _analyze("praat-ac", white_noise(1.5, RATE, dbfs=-40.0, seed=8))
        assert frames
        tracking_rate = sum(1 for frame in frames if frame.state == "tracking") / len(frames)
        assert tracking_rate <= 0.05


class TestBenchmark:
    def test_config_rejects_fmax_above_nyquist(self) -> None:
        with pytest.raises(ValueError):
            BenchmarkConfig(sample_rate_hz=RATE, fmax_hz=RATE / 2)

    def test_reports_are_consistent_and_serializable(self) -> None:
        config = BenchmarkConfig(sample_rate_hz=RATE, detectors=("frontend-yin",))
        report = run_benchmark(config)

        assert not report.unavailable
        assert len(report.cases) == 20
        assert [run.info.name for run in report.detectors] == ["frontend-yin"]

        aggregate = report.detectors[0].metrics.aggregate
        assert aggregate.pitch_correct <= aggregate.pitch_tracking
        assert aggregate.pitch_tracking <= aggregate.pitch_frames
        assert 0.0 <= aggregate.pitch_correct_rate <= 100.0
        assert aggregate.nonperiodic_frames > 0
        assert aggregate.silence_tracking == 0
        assert aggregate.compute_p50_ms is not None
        assert aggregate.output_delay_p50_ms is not None

        console = render_console(report)
        assert "frontend-yin" in console

        markdown = render_markdown(report)
        assert "# Benchmark Python de detectores de F0" in markdown

        payload = json.loads(render_json(report, include_frames=False))
        assert payload["detectors"][0]["info"]["name"] == "frontend-yin"
        assert payload["detectors"][0]["frames"] is None
        assert len(payload["cases"]) == 20
