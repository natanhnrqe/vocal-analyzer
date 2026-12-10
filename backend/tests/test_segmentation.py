"""Testes sintéticos da segmentação de notas.

O segmentador é puro e recebe ``PitchFrame``; não depende de áudio, HTTP ou UI.
Cada cenário cobre um comportamento musical que a heurística precisa separar.
"""

from __future__ import annotations

import math

import pytest

from app.audio_engine.contracts import PitchFrame
from app.audio_engine.segmentation import SegmentationConfig, segment_notes

STEP_SECONDS = 0.01
SILENCE = None


def frame(time_seconds: float, frequency_hz: float | None, confidence: float = 0.9) -> PitchFrame:
    return PitchFrame(
        time_seconds=time_seconds,
        frequency_hz=frequency_hz,
        confidence=confidence,
        voiced=frequency_hz is not None,
    )


def hold(
    start_seconds: float,
    end_seconds: float,
    frequency_hz: float | None,
    *,
    step_seconds: float = STEP_SECONDS,
    confidence: float = 0.9,
) -> list[PitchFrame]:
    """Frames de ``start`` até ``end`` (exclusivo), em passos regulares."""
    count = max(0, round((end_seconds - start_seconds) / step_seconds))
    return [
        frame(start_seconds + index * step_seconds, frequency_hz, confidence)
        for index in range(count)
    ]


def sequence(*blocks: tuple[float, float, float | None]) -> list[PitchFrame]:
    frames: list[PitchFrame] = []
    for start, end, frequency in blocks:
        frames.extend(hold(start, end, frequency))
    return frames


def cents_from_a4(frequency_hz: float) -> float:
    return 1200 * math.log2(frequency_hz / 440.0)


def test_sustained_note_produces_one_stable_event() -> None:
    notes = segment_notes(hold(0.0, 1.0, 440.0))

    assert len(notes) == 1
    note = notes[0]
    assert note.start_seconds == pytest.approx(0.0)
    assert note.end_seconds == pytest.approx(0.99)
    assert note.midi == 69
    assert note.name == "A"
    assert note.octave == 4
    assert note.cents == pytest.approx(0.0, abs=1.0)
    assert note.confidence == pytest.approx(0.9)
    assert note.pitch_curve_hz
    assert all(frequency == pytest.approx(440.0) for frequency in note.pitch_curve_hz)


def test_vibrato_stays_a_single_note_around_its_center() -> None:
    frames = []
    for index in range(100):
        time_seconds = index * STEP_SECONDS
        cents = 50 * math.sin(2 * math.pi * 6 * time_seconds)
        frames.append(frame(time_seconds, 440.0 * 2 ** (cents / 1200)))

    notes = segment_notes(frames)

    assert len(notes) == 1
    assert notes[0].midi == 69
    assert abs(notes[0].cents) < 5
    assert notes[0].duration_seconds > 0.9


def test_slow_vibrato_does_not_become_a_semitone_sequence() -> None:
    frames = []
    for index in range(200):
        time_seconds = index * STEP_SECONDS
        cents = 50 * math.sin(2 * math.pi * 2 * time_seconds)
        frames.append(frame(time_seconds, 440.0 * 2 ** (cents / 1200)))

    notes = segment_notes(frames)

    assert len(notes) == 1
    assert notes[0].midi == 69
    assert notes[0].start_seconds == pytest.approx(0.0)
    assert notes[0].end_seconds == pytest.approx(1.99)


def test_repeated_pitch_with_another_note_between_does_not_overlap() -> None:
    frames = sequence(
        (0.0, 0.5, 440.0),
        (0.5, 0.9, 523.2511306011972),
        (0.9, 1.3, 440.0),
    )

    notes = segment_notes(frames)

    assert [note.midi for note in notes] == [69, 72, 69]
    for index in range(1, len(notes)):
        assert notes[index].start_seconds >= notes[index - 1].end_seconds


def test_glissando_does_not_fragment_into_semitone_notes() -> None:
    frames = []
    for index in range(100):
        time_seconds = index * STEP_SECONDS
        midi = 57 + (69 - 57) * time_seconds
        frames.append(frame(time_seconds, 440.0 * 2 ** ((midi - 69) / 12)))

    assert segment_notes(frames) == ()


def test_brief_detection_interruption_is_bridged() -> None:
    frames = sequence((0.0, 0.4, 440.0), (0.44, 0.8, 440.0))

    notes = segment_notes(frames)

    assert len(notes) == 1
    assert notes[0].start_seconds == pytest.approx(0.0)
    assert notes[0].end_seconds == pytest.approx(0.79)


def test_silence_splits_notes_and_never_becomes_a_note() -> None:
    frames = sequence((0.0, 0.3, 440.0), (0.3, 0.6, SILENCE), (0.6, 0.9, 440.0))

    notes = segment_notes(frames)

    assert len(notes) == 2
    assert all(note.midi == 69 for note in notes)
    assert notes[0].end_seconds < 0.3
    assert notes[1].start_seconds >= 0.6


def test_uncertain_pitch_is_treated_like_missing_pitch() -> None:
    frames = [frame(index * STEP_SECONDS, None, confidence=0.1) for index in range(30)]
    frames += hold(0.3, 0.9, 440.0, confidence=0.4)

    notes = segment_notes(frames)

    assert len(notes) == 1
    assert notes[0].start_seconds >= 0.3
    assert all(frequency == pytest.approx(440.0) for frequency in notes[0].pitch_curve_hz or ())


def test_capture_gap_breaks_the_sequence_even_when_pitch_matches() -> None:
    # Um salto de 0,3 s representa uma lacuna de captura, não uma pausa musical.
    frames = hold(0.0, 0.3, 440.0) + hold(0.6, 0.9, 440.0)

    notes = segment_notes(frames)

    assert len(notes) == 2
    assert notes[0].end_seconds < 0.3
    assert notes[1].start_seconds >= 0.6


def test_repeated_pitch_separated_by_silence_gives_two_notes() -> None:
    frames = sequence((0.0, 0.3, 440.0), (0.3, 0.5, SILENCE), (0.5, 0.8, 440.0))

    notes = segment_notes(frames)

    assert len(notes) == 2
    assert [note.midi for note in notes] == [69, 69]
    assert notes[0].start_seconds == pytest.approx(0.0)
    assert notes[1].start_seconds >= 0.5


def test_detection_range_low_and_high_notes_are_valid() -> None:
    low = segment_notes(hold(0.0, 0.5, 65.0))
    high = segment_notes(hold(0.5, 1.0, 1200.0))

    assert len(low) == 1
    assert len(high) == 1
    assert low[0].midi == 36
    assert low[0].name == "C"
    assert low[0].octave == 2
    assert high[0].midi == 86
    assert 0 <= low[0].midi <= 127
    assert 0 <= high[0].midi <= 127


def test_short_blips_are_discarded() -> None:
    frames = sequence((0.0, 0.03, 440.0), (0.06, 0.09, 660.0), (0.12, 0.15, 880.0))

    assert segment_notes(frames) == ()


def test_pitch_change_separates_notes_at_the_transition() -> None:
    frames = hold(0.0, 0.5, 220.0) + hold(0.5, 1.0, 440.0)

    notes = segment_notes(frames)

    assert len(notes) == 2
    assert [note.midi for note in notes] == [57, 69]
    assert notes[0].end_seconds < 0.5
    assert notes[1].start_seconds >= 0.5


def test_short_note_between_long_notes_is_not_swallowed() -> None:
    frames = sequence(
        (0.0, 0.5, 440.0),
        (0.5, 0.7, 523.2511306011972),
        (0.7, 1.2, 440.0),
    )

    notes = segment_notes(frames)

    assert [note.midi for note in notes] == [69, 72, 69]
    assert notes[1].start_seconds == pytest.approx(0.5)
    assert notes[1].end_seconds == pytest.approx(0.69)


def test_short_note_before_long_note_keeps_both() -> None:
    frames = sequence((0.0, 0.2, 440.0), (0.3, 1.3, 493.8833012561241))

    notes = segment_notes(frames)

    assert [note.midi for note in notes] == [69, 71]
    assert notes[0].end_seconds == pytest.approx(0.19)


def test_adjacent_semitones_remain_separate_notes() -> None:
    frames = hold(0.0, 0.5, 440.0) + hold(0.5, 1.0, 466.1637615180899)

    notes = segment_notes(frames)

    assert len(notes) == 2
    assert [note.midi for note in notes] == [69, 70]


def test_parameters_are_configurable() -> None:
    frames = hold(0.0, 0.1, 440.0)
    assert segment_notes(frames) == ()

    permissive = SegmentationConfig(min_note_seconds=0.05, min_note_samples=2)
    notes = segment_notes(frames, permissive)

    assert len(notes) == 1
    assert notes[0].duration_seconds >= 0.05


@pytest.mark.parametrize(
    "kwargs",
    [
        {"min_note_seconds": 0.0},
        {"smoothing_seconds": -1.0},
        {"drift_window_seconds": float("nan")},
        {"max_drift_cents_per_second": 0.0},
        {"max_spread_cents": 0.0},
        {"note_change_cents": 0.0},
        {"note_change_cents": 101.0},
        {"max_interruption_seconds": -0.01},
        {"min_note_samples": 0},
    ],
)
def test_invalid_parameters_are_rejected(kwargs: dict[str, float]) -> None:
    with pytest.raises(ValueError):
        SegmentationConfig(**kwargs)


def test_notes_are_ordered_by_start_time() -> None:
    frames = sequence((0.0, 0.3, 440.0), (0.3, 0.5, SILENCE), (0.5, 0.8, 220.0))

    notes = segment_notes(frames)

    starts = [note.start_seconds for note in notes]
    assert starts == sorted(starts)
