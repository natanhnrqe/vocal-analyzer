"""Contratos Pydantic da biblioteca de referências.

O domínio continua em ``app.reference.models``. Estes modelos existem apenas na
fronteira HTTP e são construídos explicitamente a partir das dataclasses.
"""

from __future__ import annotations

from datetime import datetime

from pydantic import BaseModel, ConfigDict, Field

from app.reference.models import (
    DataSource,
    PitchTrajectory,
    ProcessingStatus,
    ReferenceAudio,
    ReferenceNote,
    ReferenceNoteSequence,
    ReferenceTrack,
    ValidationState,
)
from app.reference.processing import ProcessingProgress, ProcessingStage


class ReferenceAudioModel(BaseModel):
    """Metadados técnicos do arquivo de áudio associado."""

    original_name: str
    format: str
    size_bytes: int
    duration_seconds: float
    sample_rate_hz: int
    channels: int
    checksum_sha256: str

    @classmethod
    def from_domain(cls, audio: ReferenceAudio) -> ReferenceAudioModel:
        return cls(
            original_name=audio.original_name,
            format=audio.format,
            size_bytes=audio.size_bytes,
            duration_seconds=audio.duration_seconds,
            sample_rate_hz=audio.sample_rate_hz,
            channels=audio.channels,
            checksum_sha256=audio.checksum_sha256,
        )


class ReferenceNoteModel(BaseModel):
    """Nota esperada em uma referência musical."""

    id: str
    midi: int
    name: str
    octave: int
    frequency_hz: float
    start_seconds: float
    end_seconds: float
    duration_seconds: float
    confidence: float
    source: DataSource
    voice: int

    @classmethod
    def from_domain(cls, note: ReferenceNote) -> ReferenceNoteModel:
        return cls(
            id=note.id,
            midi=note.midi_note,
            name=note.name,
            octave=note.octave,
            frequency_hz=note.frequency_hz,
            start_seconds=note.start_seconds,
            end_seconds=note.end_seconds,
            duration_seconds=note.duration_seconds,
            confidence=note.confidence,
            source=note.source,
            voice=note.voice,
        )


class ReferenceNoteUpdate(BaseModel):
    """Atualização parcial de uma nota esperada."""

    model_config = ConfigDict(extra="forbid", allow_inf_nan=False)

    midi: int | None = Field(default=None, ge=0, le=127)
    start_seconds: float | None = Field(default=None, ge=0)
    end_seconds: float | None = Field(default=None, gt=0)
    confidence: float | None = Field(default=None, ge=0, le=1)
    voice: int | None = Field(default=None, ge=0)


class ReferenceNoteSequenceModel(BaseModel):
    """Sequência ordenada de notas e sua rastreabilidade."""

    notes: list[ReferenceNoteModel]
    duration_seconds: float
    source: DataSource
    extraction_method: str | None
    validation_state: ValidationState
    created_at: datetime

    @classmethod
    def from_domain(cls, sequence: ReferenceNoteSequence) -> ReferenceNoteSequenceModel:
        return cls(
            notes=[ReferenceNoteModel.from_domain(note) for note in sequence.notes],
            duration_seconds=sequence.duration_seconds,
            source=sequence.source,
            extraction_method=sequence.extraction_method,
            validation_state=sequence.validation_state,
            created_at=sequence.created_at,
        )


class ReferenceTrackSummaryModel(BaseModel):
    """Dados exibidos na biblioteca."""

    id: str
    title: str
    artist: str | None
    duration_seconds: float
    bpm: float | None
    key_signature: str | None
    time_signature: str | None
    processing_status: ProcessingStatus
    data_source: DataSource
    schema_version: int
    created_at: datetime
    updated_at: datetime
    audio: ReferenceAudioModel

    @classmethod
    def from_domain(cls, track: ReferenceTrack) -> ReferenceTrackSummaryModel:
        return cls(
            id=track.id,
            title=track.title,
            artist=track.artist,
            duration_seconds=track.duration_seconds,
            bpm=track.bpm,
            key_signature=track.key_signature,
            time_signature=track.time_signature,
            processing_status=track.processing_status,
            data_source=track.data_source,
            schema_version=track.schema_version,
            created_at=track.created_at,
            updated_at=track.updated_at,
            audio=ReferenceAudioModel.from_domain(track.audio),
        )


class ReferenceTrackDetailModel(ReferenceTrackSummaryModel):
    """Referência completa, incluindo a sequência de notas quando existir."""

    note_sequence: ReferenceNoteSequenceModel | None

    @classmethod
    def from_domain(cls, track: ReferenceTrack) -> ReferenceTrackDetailModel:
        summary = ReferenceTrackSummaryModel.from_domain(track)
        sequence = (
            ReferenceNoteSequenceModel.from_domain(track.note_sequence)
            if track.note_sequence is not None
            else None
        )
        return cls(**summary.model_dump(), note_sequence=sequence)


class ReferenceTrackListModel(BaseModel):
    """Listagem paginável no futuro; hoje devolve a biblioteca inteira."""

    items: list[ReferenceTrackSummaryModel]
    total: int


class ReferenceExtractionConfig(BaseModel):
    separation_available: bool


class ReferencePitchSampleModel(BaseModel):
    """Amostra de F0 com posição temporal e confiança originais."""

    model_config = ConfigDict(allow_inf_nan=False)

    time_seconds: float = Field(ge=0)
    frequency_hz: float | None = Field(default=None, gt=0)
    confidence: float = Field(ge=0, le=1)


class ReferencePitchTrajectoryModel(BaseModel):
    """Contorno vocal contínuo associado ao áudio da referência."""

    model_config = ConfigDict(allow_inf_nan=False)

    samples: list[ReferencePitchSampleModel]
    duration_seconds: float
    voiced_sample_count: int
    source: DataSource
    extraction_method: str | None
    created_at: datetime

    @classmethod
    def from_domain(cls, trajectory: PitchTrajectory) -> ReferencePitchTrajectoryModel:
        samples = trajectory.samples
        return cls(
            samples=[
                ReferencePitchSampleModel(
                    time_seconds=sample.time_seconds,
                    frequency_hz=sample.frequency_hz,
                    confidence=sample.confidence,
                )
                for sample in samples
            ],
            duration_seconds=trajectory.duration_seconds,
            voiced_sample_count=sum(1 for sample in samples if sample.voiced),
            source=trajectory.source,
            extraction_method=trajectory.extraction_method,
            created_at=trajectory.created_at,
        )


class ReferenceMetadataUpdate(BaseModel):
    """Atualização parcial de metadados editáveis."""

    model_config = ConfigDict(extra="forbid", allow_inf_nan=False)

    title: str | None = Field(default=None, min_length=1, max_length=200)
    artist: str | None = Field(default=None, max_length=200)
    bpm: float | None = Field(default=None, gt=0, le=400)
    key_signature: str | None = Field(default=None, max_length=32)
    time_signature: str | None = Field(default=None, max_length=16)


class ReferenceStatusUpdate(BaseModel):
    """Mudança de estado feita por um processador futuro."""

    model_config = ConfigDict(extra="forbid")

    status: ProcessingStatus


class ReferenceProgressModel(BaseModel):
    """Progresso real de um job de análise ativo.

    ``completed_frames``/``total_frames`` só são preenchidos nas etapas em que
    o algoritmo conhece essas unidades; nas demais ficam nulos, sem percentual
    inventado.
    """

    stage: ProcessingStage
    completed_frames: int | None
    total_frames: int | None
    started_at: datetime
    updated_at: datetime
    cancel_requested: bool

    @classmethod
    def from_domain(cls, progress: ProcessingProgress) -> ReferenceProgressModel:
        return cls(
            stage=progress.stage,
            completed_frames=progress.completed_frames,
            total_frames=progress.total_frames,
            started_at=progress.started_at,
            updated_at=progress.updated_at,
            cancel_requested=progress.cancel_requested,
        )


class ReferenceStatusModel(BaseModel):
    """Estado de processamento exposto separadamente do detalhe."""

    processing_status: ProcessingStatus
    data_source: DataSource
    updated_at: datetime
    progress: ReferenceProgressModel | None = None

    @classmethod
    def from_domain(
        cls,
        track: ReferenceTrack,
        progress: ProcessingProgress | None = None,
    ) -> ReferenceStatusModel:
        return cls(
            processing_status=track.processing_status,
            data_source=track.data_source,
            updated_at=track.updated_at,
            progress=(
                ReferenceProgressModel.from_domain(progress) if progress is not None else None
            ),
        )
