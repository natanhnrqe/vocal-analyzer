"""Testes das conversões musicais do motor de áudio."""

import pytest

from app.audio_engine.notes import (
    describe_frequency,
    frequency_to_midi,
    midi_to_frequency,
)


def test_a4_is_midi_69() -> None:
    assert frequency_to_midi(440.0) == pytest.approx(69.0)
    assert midi_to_frequency(69.0) == pytest.approx(440.0)


def test_octave_doubling_adds_twelve_semitones() -> None:
    assert frequency_to_midi(880.0) == pytest.approx(81.0)
    assert frequency_to_midi(220.0) == pytest.approx(57.0)


def test_describe_frequency_identifies_note_and_octave() -> None:
    note = describe_frequency(440.0)

    assert note.label == "A4"
    assert note.midi == 69
    assert note.cents == pytest.approx(0.0)


def test_describe_frequency_reports_cents_deviation() -> None:
    note = describe_frequency(466.16)  # A4 + 100 cents = A#4

    assert note.label == "A#4"
    assert abs(note.cents) <= 50.0


def test_middle_c_is_c4() -> None:
    note = describe_frequency(261.6256)

    assert note.label == "C4"
    assert note.octave == 4


@pytest.mark.parametrize("frequency", [0.0, -10.0, float("nan"), float("inf")])
def test_invalid_frequencies_are_rejected(frequency: float) -> None:
    with pytest.raises(ValueError):
        frequency_to_midi(frequency)
