"""Testes das métricas de avaliação de pitch."""

import math

import pytest

from app.audio_engine.metrics import (
    absolute_cents_error,
    absolute_frequency_error_hz,
    cents_error,
    mean_absolute_cents_error,
    octave_error_rate,
    voiced_frame_rate,
)


class TestFrequencyErrors:
    def test_absolute_frequency_error(self) -> None:
        assert absolute_frequency_error_hz(442.0, 440.0) == pytest.approx(2.0)
        assert absolute_frequency_error_hz(438.0, 440.0) == pytest.approx(2.0)

    def test_cents_error_is_zero_for_same_frequency(self) -> None:
        assert cents_error(440.0, 440.0) == pytest.approx(0.0)

    @pytest.mark.parametrize(
        ("estimated", "expected"),
        [(880.0, 1200.0), (220.0, -1200.0), (466.1638, 100.0)],
    )
    def test_cents_error_uses_log_scale(self, estimated: float, expected: float) -> None:
        assert cents_error(estimated, 440.0) == pytest.approx(expected, abs=0.01)

    def test_absolute_cents_error_is_non_negative(self) -> None:
        assert absolute_cents_error(220.0, 440.0) == pytest.approx(1200.0)

    @pytest.mark.parametrize("value", [0.0, -1.0, math.nan, math.inf])
    def test_invalid_frequencies_are_rejected(self, value: float) -> None:
        with pytest.raises(ValueError):
            absolute_frequency_error_hz(value, 440.0)
        with pytest.raises(ValueError):
            cents_error(440.0, value)


class TestVoicedFrameRate:
    def test_counts_voiced_frames(self) -> None:
        assert voiced_frame_rate([True, False, True, True]) == pytest.approx(0.75)

    def test_all_unvoiced(self) -> None:
        assert voiced_frame_rate([False, False]) == 0.0

    def test_empty_sequence_is_rejected(self) -> None:
        with pytest.raises(ValueError):
            voiced_frame_rate([])


class TestMeanAbsoluteCentsError:
    def test_averages_comparable_frames(self) -> None:
        estimated = [440.0, None, 220.0]
        reference = [440.0, 440.0, 440.0]

        assert mean_absolute_cents_error(estimated, reference) == pytest.approx(600.0)

    def test_requires_same_length(self) -> None:
        with pytest.raises(ValueError):
            mean_absolute_cents_error([440.0], [440.0, 440.0])

    def test_requires_at_least_one_comparable_frame(self) -> None:
        with pytest.raises(ValueError):
            mean_absolute_cents_error([None], [440.0])


class TestOctaveErrorRate:
    def test_exact_octave_is_an_error(self) -> None:
        assert octave_error_rate([880.0], [440.0]) == 1.0
        assert octave_error_rate([220.0], [440.0]) == 1.0
        assert octave_error_rate([110.0], [440.0]) == 1.0

    def test_correct_pitch_is_not_an_error(self) -> None:
        assert octave_error_rate([440.0], [440.0]) == 0.0
        assert octave_error_rate([441.0], [440.0]) == 0.0

    def test_fifth_is_not_an_octave_error(self) -> None:
        # 440 -> 660 Hz equivale a ~702 cents, uma quinta.
        assert octave_error_rate([660.0], [440.0]) == 0.0

    def test_detuned_pitch_is_not_an_octave_error(self) -> None:
        # ~100 cents acima: desafinação, não oitava.
        assert octave_error_rate([466.1638], [440.0]) == 0.0

    def test_tolerance_absorbs_small_octave_deviation(self) -> None:
        # Uma oitava acima com 30 cents de desvio continua sendo oitava.
        detuned = 880.0 * 2 ** (30 / 1200)
        assert octave_error_rate([detuned], [440.0]) == 1.0

    def test_skips_frames_without_estimate_or_reference(self) -> None:
        estimated = [None, 880.0, 440.0]
        reference = [440.0, 440.0, None]

        assert octave_error_rate(estimated, reference) == 1.0

    def test_mixed_frames(self) -> None:
        estimated = [440.0, 880.0, 660.0, 220.0]
        reference = [440.0, 440.0, 440.0, 440.0]

        # Um acerto, duas oitavas (880 e 220), uma quinta.
        assert octave_error_rate(estimated, reference) == pytest.approx(0.5)

    def test_requires_same_length(self) -> None:
        with pytest.raises(ValueError):
            octave_error_rate([440.0], [])

    def test_requires_comparable_frames(self) -> None:
        with pytest.raises(ValueError):
            octave_error_rate([None], [440.0])

    def test_negative_tolerance_is_rejected(self) -> None:
        with pytest.raises(ValueError):
            octave_error_rate([440.0], [440.0], tolerance_cents=-1.0)
