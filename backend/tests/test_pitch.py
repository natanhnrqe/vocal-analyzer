"""Testes do estimador pYIN com sinais sintéticos.

Tolerâncias: o pYIN usa resolução de 0,1 semitom (~10 cents). Em senoides
puras, a mediana ficou dentro de ~9,3 cents da referência nos testes
exploratórios; adotamos 15 cents para absorver a grade e efeitos de borda.
"""

from __future__ import annotations

import numpy as np
import pytest

from app.audio_engine.metrics import (
    absolute_cents_error,
    octave_error_rate,
    voiced_frame_rate,
)
from app.audio_engine.pitch import (
    ANALYZER_NAME,
    PitchConfig,
    analyze_pitch,
    estimate_pitch,
)

SAMPLE_RATE = 22050
DURATION_SECONDS = 0.8
PITCH_TOLERANCE_CENTS = 15.0
AMPLITUDE = 0.5


def sine_wave(
    frequency_hz: float,
    *,
    sample_rate: int = SAMPLE_RATE,
    duration_seconds: float = DURATION_SECONDS,
    amplitude: float = AMPLITUDE,
) -> np.ndarray:
    times = np.arange(int(sample_rate * duration_seconds)) / sample_rate
    return amplitude * np.sin(2 * np.pi * frequency_hz * times)


def frames_between(frames, start_seconds: float, end_seconds: float):
    return [frame for frame in frames if start_seconds <= frame.time_seconds <= end_seconds]


def median_voiced_frequency(frames) -> float:
    frequencies = [
        frame.frequency_hz for frame in frames if frame.voiced and frame.frequency_hz is not None
    ]
    assert frequencies, "Nenhum frame voiced na janela analisada."
    return float(np.median(frequencies))


@pytest.mark.parametrize("frequency_hz", [110.0, 220.0, 440.0, 880.0])
def test_pure_tone_is_detected_without_octave_error(frequency_hz: float) -> None:
    frames = estimate_pitch(sine_wave(frequency_hz), SAMPLE_RATE)
    central = frames_between(frames, 0.15, DURATION_SECONDS - 0.15)

    assert voiced_frame_rate([frame.voiced for frame in central]) == pytest.approx(1.0)

    estimated = median_voiced_frequency(central)
    assert absolute_cents_error(estimated, frequency_hz) <= PITCH_TOLERANCE_CENTS
    assert (
        octave_error_rate(
            [frame.frequency_hz for frame in central],
            [frequency_hz] * len(central),
        )
        == 0.0
    )


@pytest.mark.parametrize("frequency_hz", [987.77, 1046.5])
def test_extended_fmax_covers_soprano_range_without_octave_error(frequency_hz: float) -> None:
    """B5 e C6 exigem margem acima do limite de busca.

    Com o padrão de 1000 Hz, 987,77 Hz (B5) cai uma oitava. Com 1200 Hz, B5 e
    C6 (1046,5 Hz) são estimados corretamente.
    """
    frames = estimate_pitch(
        sine_wave(frequency_hz),
        SAMPLE_RATE,
        PitchConfig(fmax_hz=1200.0),
    )
    central = frames_between(frames, 0.15, DURATION_SECONDS - 0.15)

    assert voiced_frame_rate([frame.voiced for frame in central]) == pytest.approx(1.0)

    estimated = median_voiced_frequency(central)
    assert absolute_cents_error(estimated, frequency_hz) <= PITCH_TOLERANCE_CENTS
    assert (
        octave_error_rate(
            [frame.frequency_hz for frame in central],
            [frequency_hz] * len(central),
        )
        == 0.0
    )


def test_fmax_too_close_to_f0_causes_octave_down() -> None:
    """Documenta a causa do erro de oitava observado em frequências altas.

    O YIN procura o primeiro mínimo a partir de ``sr / fmax``. Com
    ``fmax_hz=1000``, 987,77 Hz fica a menos de um período dessa borda e o pYIN
    escolhe metade da frequência. Para cobrir B5/C6 use ``fmax_hz=1200``; o
    valor maior também aumenta falsos vozeados em ruído, então não é o padrão.
    """
    frames = estimate_pitch(
        sine_wave(987.77),
        SAMPLE_RATE,
        PitchConfig(fmax_hz=1000.0),
    )
    central = frames_between(frames, 0.15, DURATION_SECONDS - 0.15)

    assert (
        octave_error_rate(
            [frame.frequency_hz for frame in central],
            [987.77] * len(central),
        )
        == 1.0
    )


def test_silence_produces_no_pitch() -> None:
    frames = estimate_pitch(np.zeros(int(SAMPLE_RATE * 0.5)), SAMPLE_RATE)

    assert voiced_frame_rate([frame.voiced for frame in frames]) == 0.0
    assert all(frame.frequency_hz is None for frame in frames)
    assert all(frame.confidence <= 0.05 for frame in frames)


def test_white_noise_does_not_produce_stable_pitch() -> None:
    rng = np.random.default_rng(42)
    noise = 0.2 * rng.standard_normal(int(SAMPLE_RATE * 0.5))

    frames = estimate_pitch(noise, SAMPLE_RATE)

    assert voiced_frame_rate([frame.voiced for frame in frames]) < 0.1


def test_two_tones_are_tracked_in_their_segments() -> None:
    signal = np.concatenate(
        [
            sine_wave(220.0, duration_seconds=0.5),
            sine_wave(440.0, duration_seconds=0.5),
        ]
    )

    frames = estimate_pitch(signal, SAMPLE_RATE)
    first_segment = frames_between(frames, 0.1, 0.4)
    second_segment = frames_between(frames, 0.6, 0.9)

    assert absolute_cents_error(median_voiced_frequency(first_segment), 220.0) <= (
        PITCH_TOLERANCE_CENTS
    )
    assert absolute_cents_error(median_voiced_frequency(second_segment), 440.0) <= (
        PITCH_TOLERANCE_CENTS
    )


def test_stereo_is_downmixed_to_mono() -> None:
    mono = sine_wave(220.0)
    stereo = np.column_stack([mono, mono])

    mono_frames = estimate_pitch(mono, SAMPLE_RATE)
    stereo_frames = estimate_pitch(stereo, SAMPLE_RATE)

    assert stereo_frames == mono_frames


def test_frame_times_follow_hop_length() -> None:
    frames = estimate_pitch(sine_wave(220.0, duration_seconds=0.3), SAMPLE_RATE)
    expected_step = 256 / SAMPLE_RATE

    assert frames[0].time_seconds == pytest.approx(0.0)
    assert frames[1].time_seconds - frames[0].time_seconds == pytest.approx(expected_step)


def test_estimation_is_deterministic() -> None:
    signal = sine_wave(330.0, duration_seconds=0.3)

    assert estimate_pitch(signal, SAMPLE_RATE) == estimate_pitch(signal, SAMPLE_RATE)


class TestSignalValidation:
    def test_empty_signal_is_rejected(self) -> None:
        with pytest.raises(ValueError, match="vazio"):
            estimate_pitch(np.array([]), SAMPLE_RATE)

    def test_non_positive_sample_rate_is_rejected(self) -> None:
        with pytest.raises(ValueError, match="positivo"):
            estimate_pitch(np.zeros(1024), 0)

    def test_non_integer_sample_rate_is_rejected(self) -> None:
        with pytest.raises(ValueError, match="inteiro"):
            estimate_pitch(np.zeros(1024), 22050.0)  # type: ignore[arg-type]

    def test_three_dimensional_signal_is_rejected(self) -> None:
        with pytest.raises(ValueError, match="1-D"):
            estimate_pitch(np.zeros((10, 10, 2)), SAMPLE_RATE)

    def test_non_finite_samples_are_rejected(self) -> None:
        signal = np.zeros(2048)
        signal[10] = np.nan

        with pytest.raises(ValueError, match="NaN"):
            estimate_pitch(signal, SAMPLE_RATE)


class TestConfigValidation:
    @pytest.mark.parametrize(
        "kwargs",
        [
            {"fmin_hz": 0.0},
            {"fmin_hz": 500.0, "fmax_hz": 400.0},
            {"frame_length": 1},
            {"hop_length": 0},
            {"hop_length": 4096, "frame_length": 2048},
            {"resolution_semitones": 0.0},
            {"resolution_semitones": 1.5},
        ],
    )
    def test_invalid_config_is_rejected(self, kwargs: dict[str, float]) -> None:
        with pytest.raises(ValueError):
            PitchConfig(**kwargs)

    def test_fmax_above_nyquist_is_rejected(self) -> None:
        with pytest.raises(ValueError, match="Nyquist"):
            estimate_pitch(np.zeros(4096), 2000)

    def test_frame_too_short_for_fmin_is_rejected(self) -> None:
        # A 96 kHz, 2048 amostras são ~21 ms: insuficientes para 65 Hz.
        with pytest.raises(ValueError, match="frame_length"):
            estimate_pitch(np.zeros(96000), 96000)


class TestAnalyzePitch:
    def test_builds_metadata_algorithm_and_notes(self) -> None:
        signal = sine_wave(220.0)

        result = analyze_pitch(signal, SAMPLE_RATE, analysis_id="analysis-1")

        assert result.analysis_id == "analysis-1"
        assert result.audio.sample_rate_hz == SAMPLE_RATE
        assert result.audio.duration_seconds == pytest.approx(DURATION_SECONDS)
        assert result.audio.channels == 1
        assert len(result.notes) == 1
        assert result.notes[0].name == "A"
        assert result.notes[0].octave == 3
        assert result.notes[0].midi == 57
        assert result.notes[0].start_seconds >= 0.0
        assert result.notes[0].end_seconds <= result.audio.duration_seconds
        assert result.algorithm.name == ANALYZER_NAME
        assert result.algorithm.version
        assert result.algorithm.parameters["fmin_hz"] == 65.0
        assert result.algorithm.parameters["fmax_hz"] == 1000.0
        assert result.algorithm.parameters["segmentation_min_note_seconds"] > 0
        assert not any("Segmentação" in warning for warning in result.warnings)
        assert len(result.pitch_frames) > 0

    def test_stereo_analysis_reports_original_channel_count(self) -> None:
        mono = sine_wave(220.0, duration_seconds=0.3)
        stereo = np.column_stack([mono, mono])

        result = analyze_pitch(stereo, SAMPLE_RATE)

        assert result.audio.channels == 2
        assert result.audio.duration_seconds == pytest.approx(0.3)

    def test_silence_adds_no_pitch_warning(self) -> None:
        result = analyze_pitch(np.zeros(int(SAMPLE_RATE * 0.3)), SAMPLE_RATE)

        assert any("Nenhum frame com pitch" in warning for warning in result.warnings)

    def test_short_audio_adds_window_warning(self) -> None:
        result = analyze_pitch(np.zeros(int(SAMPLE_RATE * 0.02)), SAMPLE_RATE)

        assert any("mais curto que uma janela" in warning for warning in result.warnings)
