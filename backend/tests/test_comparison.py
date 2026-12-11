"""Testes do motor puro de comparação entre execução e referência."""

from __future__ import annotations

import pytest

from app.audio_engine.comparison import (
    ComparableNote,
    ComparisonConfig,
    NoteVerdict,
    compare_notes,
    estimate_alignment,
)


def note(
    note_id: str,
    midi: int,
    start: float,
    end: float,
    *,
    cents: float = 0.0,
    confidence: float = 1.0,
) -> ComparableNote:
    return ComparableNote(
        id=note_id,
        midi_note=midi,
        start_seconds=start,
        end_seconds=end,
        cents=cents,
        confidence=confidence,
    )


def test_comparable_note_derives_labels_and_frequency() -> None:
    item = note("n1", 60, 0.0, 0.5)

    assert item.name == "C"
    assert item.octave == 4
    assert item.label == "C4"
    assert item.duration_seconds == pytest.approx(0.5)
    assert item.frequency_hz == pytest.approx(261.6256, rel=1e-4)


def test_exact_performance_scores_full_marks() -> None:
    reference = (note("r0", 60, 0.0, 0.5), note("r1", 62, 0.5, 1.0))
    user = (note("u0", 60, 0.0, 0.5), note("u1", 62, 0.5, 1.0))

    result = compare_notes(reference, user, offset_seconds=0.0)

    assert result.alignment.offset_seconds == 0.0
    assert result.alignment.confidence == 1.0
    assert [item.verdict for item in result.assessments] == [
        NoteVerdict.CORRECT,
        NoteVerdict.CORRECT,
    ]
    summary = result.summary
    assert summary.evaluated_reference_notes == 2
    assert summary.correct == 2
    assert summary.missed == 0
    assert summary.extra == 0
    assert summary.overall_score == pytest.approx(100.0)
    assert summary.pitch_accuracy == pytest.approx(1.0)
    assert summary.timing_accuracy == pytest.approx(1.0)
    assert summary.duration_accuracy == pytest.approx(1.0)
    assert summary.mean_absolute_cents == pytest.approx(0.0)
    assert result.warnings == ()
    # O motor puro não conhece frames de áudio; o serviço preenche a trajetória.
    assert result.user_pitch_samples == ()


@pytest.mark.parametrize(
    ("midi", "cents", "verdict"),
    [
        (60, 30.0, NoteVerdict.CORRECT),
        (61, 0.0, NoteVerdict.SHARP),
        (59, 0.0, NoteVerdict.FLAT),
        (72, 0.0, NoteVerdict.OCTAVE),
        (64, 0.0, NoteVerdict.WRONG_NOTE),
    ],
)
def test_pitch_verdicts(midi: int, cents: float, verdict: NoteVerdict) -> None:
    reference = (note("r0", 60, 0.0, 0.5),)
    user = (note("u0", midi, 0.0, 0.5, cents=cents),)

    result = compare_notes(reference, user, offset_seconds=0.0)

    assert result.assessments[0].verdict is verdict
    assert result.assessments[0].pitch_score >= 0.0


def test_octave_verdict_adds_warning() -> None:
    reference = (note("r0", 60, 0.0, 0.5),)
    user = (note("u0", 72, 0.0, 0.5),)

    result = compare_notes(reference, user, offset_seconds=0.0)

    assert any("oitava" in warning for warning in result.warnings)


def test_missed_and_extra_notes_reduce_score() -> None:
    reference = (note("r0", 60, 0.0, 0.5), note("r1", 64, 1.0, 1.5))
    user = (note("u0", 60, 0.0, 0.5), note("u1", 67, 2.0, 2.5))

    result = compare_notes(reference, user, offset_seconds=0.0)

    verdicts = [item.verdict for item in result.assessments]
    assert NoteVerdict.CORRECT in verdicts
    assert NoteVerdict.MISSED in verdicts
    assert NoteVerdict.EXTRA in verdicts
    summary = result.summary
    assert summary.missed == 1
    assert summary.extra == 1
    assert summary.evaluated_reference_notes == 2
    assert summary.overall_score == pytest.approx(100.0 / 3.0)
    assert any("sem correspondência" in warning for warning in result.warnings)


def test_alignment_estimates_global_shift() -> None:
    reference = (
        note("r0", 60, 0.0, 0.4),
        note("r1", 62, 0.5, 0.9),
        note("r2", 64, 1.0, 1.4),
    )
    user = tuple(
        note(
            "u" + item.id[1:],
            item.midi_note,
            item.start_seconds + 2.0,
            item.end_seconds + 2.0,
        )
        for item in reference
    )

    alignment = estimate_alignment(reference, user)

    assert alignment.offset_seconds == pytest.approx(2.0, abs=1e-6)
    assert alignment.confidence == pytest.approx(1.0)

    result = compare_notes(reference, user)
    assert [item.verdict for item in result.assessments] == [
        NoteVerdict.CORRECT,
        NoteVerdict.CORRECT,
        NoteVerdict.CORRECT,
    ]
    assert result.user_notes[0].start_seconds == pytest.approx(0.0)


def test_timing_and_duration_scores() -> None:
    reference = (note("r0", 60, 0.0, 1.0),)
    user = (note("u0", 60, 0.1, 1.5),)

    result = compare_notes(reference, user, offset_seconds=0.0)

    assessment = result.assessments[0]
    assert assessment.verdict is NoteVerdict.CORRECT
    assert assessment.timing_offset_seconds == pytest.approx(0.1)
    assert assessment.duration_ratio == pytest.approx(1.4)
    assert assessment.timing_score == pytest.approx(0.6)
    assert assessment.duration_score == pytest.approx(0.2)
    assert assessment.score == pytest.approx(0.76)


def test_empty_and_invalid_inputs_raise() -> None:
    reference = (note("r0", 60, 0.0, 0.5),)
    user = (note("u0", 60, 0.0, 0.5),)

    with pytest.raises(ValueError):
        compare_notes((), user)
    with pytest.raises(ValueError):
        compare_notes(reference, ())
    with pytest.raises(ValueError):
        compare_notes((note("r0", 60, 10.0, 10.5),), user, offset_seconds=0.0)


def test_estimate_alignment_without_notes_returns_zero() -> None:
    alignment = estimate_alignment((), (note("u0", 60, 0.0, 0.5),))

    assert alignment.offset_seconds == 0.0
    assert alignment.confidence == 0.0


@pytest.mark.parametrize(
    "kwargs",
    [
        {"match_window_seconds": 0.0},
        {"pitch_tolerance_cents": -1.0},
        {"wrong_note_cents": 10.0},
        {"octave_tolerance_cents": 1200.0},
        {"alignment_candidates": 0},
    ],
)
def test_invalid_config_is_rejected(kwargs: dict[str, float]) -> None:
    with pytest.raises(ValueError):
        ComparisonConfig(**kwargs)


@pytest.mark.parametrize(
    "build",
    [
        lambda: note("", 60, 0.0, 1.0),
        lambda: note("n", 200, 0.0, 1.0),
        lambda: note("n", 60, 1.0, 1.0),
        lambda: note("n", 60, 0.0, 1.0, cents=80.0),
        lambda: note("n", 60, 0.0, 1.0, confidence=2.0),
    ],
)
def test_invalid_comparable_note_is_rejected(build) -> None:
    with pytest.raises(ValueError):
        build()
