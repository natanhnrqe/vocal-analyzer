"""Contratos Pydantic da comparação entre execução e referência.

O domínio continua em ``app.audio_engine.comparison``. Estes modelos existem
apenas na fronteira HTTP e são construídos explicitamente a partir das
dataclasses.
"""

from __future__ import annotations

from pydantic import BaseModel, ConfigDict, Field

from app.audio_engine.comparison import (
    ComparableNote,
    ComparisonConfig,
    ComparisonResult,
    NoteAssessment,
    NoteVerdict,
)
from app.schemas.analysis import AlgorithmInfoModel


class ComparisonNoteModel(BaseModel):
    """Nota da referência ou da execução, já na linha do tempo da referência."""

    id: str
    midi: int = Field(ge=0, le=127)
    name: str
    octave: int
    frequency_hz: float = Field(gt=0)
    start_seconds: float
    end_seconds: float
    duration_seconds: float = Field(gt=0)
    cents: float = Field(ge=-50, le=50)
    confidence: float = Field(ge=0, le=1)

    @classmethod
    def from_domain(cls, note: ComparableNote) -> ComparisonNoteModel:
        return cls(
            id=note.id,
            midi=note.midi_note,
            name=note.name,
            octave=note.octave,
            frequency_hz=note.frequency_hz,
            start_seconds=note.start_seconds,
            end_seconds=note.end_seconds,
            duration_seconds=note.duration_seconds,
            cents=note.cents,
            confidence=note.confidence,
        )


class ComparisonAssessmentModel(BaseModel):
    """Avaliação de uma nota de referência ou de uma nota extra."""

    verdict: NoteVerdict
    reference_note_id: str | None
    user_note_id: str | None
    reference_start_seconds: float | None
    reference_end_seconds: float | None
    reference_midi: int | None
    user_start_seconds: float | None
    user_end_seconds: float | None
    user_midi: int | None
    cents_offset: float | None
    timing_offset_seconds: float | None
    duration_ratio: float | None
    pitch_score: float = Field(ge=0, le=1)
    timing_score: float = Field(ge=0, le=1)
    duration_score: float = Field(ge=0, le=1)
    score: float = Field(ge=0, le=1)

    @classmethod
    def from_domain(cls, assessment: NoteAssessment) -> ComparisonAssessmentModel:
        return cls(
            verdict=assessment.verdict,
            reference_note_id=assessment.reference_note_id,
            user_note_id=assessment.user_note_id,
            reference_start_seconds=assessment.reference_start_seconds,
            reference_end_seconds=assessment.reference_end_seconds,
            reference_midi=assessment.reference_midi,
            user_start_seconds=assessment.user_start_seconds,
            user_end_seconds=assessment.user_end_seconds,
            user_midi=assessment.user_midi,
            cents_offset=assessment.cents_offset,
            timing_offset_seconds=assessment.timing_offset_seconds,
            duration_ratio=assessment.duration_ratio,
            pitch_score=assessment.pitch_score,
            timing_score=assessment.timing_score,
            duration_score=assessment.duration_score,
            score=assessment.score,
        )


class ComparisonSummaryModel(BaseModel):
    """Agregado da comparação."""

    total_reference_notes: int
    evaluated_reference_notes: int
    correct: int
    sharp: int
    flat: int
    octave: int
    wrong_note: int
    missed: int
    extra: int
    overall_score: float = Field(ge=0, le=100)
    pitch_accuracy: float = Field(ge=0, le=1)
    timing_accuracy: float = Field(ge=0, le=1)
    duration_accuracy: float = Field(ge=0, le=1)
    mean_absolute_cents: float | None
    alignment_offset_seconds: float
    alignment_confidence: float = Field(ge=0, le=1)


class ComparisonPitchSampleModel(BaseModel):
    """Amostra da trajetória de execução na linha do tempo da referência."""

    model_config = ConfigDict(allow_inf_nan=False)

    time_seconds: float
    frequency_hz: float | None = Field(default=None, gt=0)
    confidence: float = Field(ge=0, le=1)


class ComparisonConfigModel(BaseModel):
    """Tolerâncias e janelas efetivamente usadas na comparação."""

    match_window_seconds: float
    onset_tolerance_seconds: float
    duration_tolerance_ratio: float
    pitch_tolerance_cents: float
    wrong_note_cents: float
    octave_tolerance_cents: float

    @classmethod
    def from_domain(cls, config: ComparisonConfig) -> ComparisonConfigModel:
        return cls(
            match_window_seconds=config.match_window_seconds,
            onset_tolerance_seconds=config.onset_tolerance_seconds,
            duration_tolerance_ratio=config.duration_tolerance_ratio,
            pitch_tolerance_cents=config.pitch_tolerance_cents,
            wrong_note_cents=config.wrong_note_cents,
            octave_tolerance_cents=config.octave_tolerance_cents,
        )


class ComparisonResultModel(BaseModel):
    """Resultado completo da comparação."""

    model_config = ConfigDict(extra="forbid")

    alignment_offset_seconds: float
    alignment_confidence: float = Field(ge=0, le=1)
    reference_notes: list[ComparisonNoteModel]
    user_notes: list[ComparisonNoteModel]
    assessments: list[ComparisonAssessmentModel]
    summary: ComparisonSummaryModel
    config: ComparisonConfigModel
    algorithm: AlgorithmInfoModel | None
    warnings: list[str]
    user_pitch_trajectory: list[ComparisonPitchSampleModel]

    @classmethod
    def from_domain(
        cls, result: ComparisonResult, config: ComparisonConfig
    ) -> ComparisonResultModel:
        summary = result.summary
        return cls(
            alignment_offset_seconds=result.alignment.offset_seconds,
            alignment_confidence=result.alignment.confidence,
            reference_notes=[
                ComparisonNoteModel.from_domain(note) for note in result.reference_notes
            ],
            user_notes=[ComparisonNoteModel.from_domain(note) for note in result.user_notes],
            assessments=[
                ComparisonAssessmentModel.from_domain(item) for item in result.assessments
            ],
            summary=ComparisonSummaryModel(
                total_reference_notes=summary.total_reference_notes,
                evaluated_reference_notes=summary.evaluated_reference_notes,
                correct=summary.correct,
                sharp=summary.sharp,
                flat=summary.flat,
                octave=summary.octave,
                wrong_note=summary.wrong_note,
                missed=summary.missed,
                extra=summary.extra,
                overall_score=summary.overall_score,
                pitch_accuracy=summary.pitch_accuracy,
                timing_accuracy=summary.timing_accuracy,
                duration_accuracy=summary.duration_accuracy,
                mean_absolute_cents=summary.mean_absolute_cents,
                alignment_offset_seconds=summary.alignment_offset_seconds,
                alignment_confidence=summary.alignment_confidence,
            ),
            config=ComparisonConfigModel.from_domain(config),
            algorithm=(
                AlgorithmInfoModel.from_domain(result.algorithm)
                if result.algorithm is not None
                else None
            ),
            warnings=list(result.warnings),
            user_pitch_trajectory=[
                ComparisonPitchSampleModel(
                    time_seconds=sample.time_seconds,
                    frequency_hz=sample.frequency_hz,
                    confidence=sample.confidence,
                )
                for sample in result.user_pitch_samples
            ],
        )
