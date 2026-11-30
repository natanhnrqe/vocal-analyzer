"""Schemas Pydantic dos contratos de análise vocal.

Estes modelos definem a borda HTTP. O motor de áudio trabalha com os
dataclasses de ``app.audio_engine.contracts``; a conversão é explícita via
``from_domain``.
"""

from __future__ import annotations

from typing import Self

from pydantic import BaseModel, ConfigDict, Field, computed_field, model_validator

from app.audio_engine.contracts import (
    AlgorithmInfo,
    AnalysisResult,
    AudioMetadata,
    NoteEvent,
    PitchFrame,
)
from app.audio_engine.notes import NOTE_NAMES

_TIME_EPSILON = 1e-6
ParameterValue = str | int | float | bool | None


class PitchAnalysisConfigModel(BaseModel):
    """Padrões do motor e limites de entrada do laboratório."""

    fmin_hz: float
    fmax_hz: float
    fmax_options_hz: tuple[float, ...]
    max_audio_bytes: int
    max_duration_seconds: int


class PitchFrameModel(BaseModel):
    """Estimativa de F0 em uma janela de análise."""

    model_config = ConfigDict(frozen=True, extra="forbid", allow_inf_nan=False)

    time_seconds: float = Field(
        ge=0,
        description="Instante de referência do frame (centro da janela), em segundos.",
    )
    frequency_hz: float | None = Field(
        default=None,
        gt=0,
        description="F0 estimada em Hz, ou null quando não há pitch.",
    )
    confidence: float = Field(
        ge=0,
        le=1,
        description="Confiança do estimador em [0, 1]; não é probabilidade calibrada.",
    )
    voiced: bool = Field(description="Indica se o frame contém pitch periódico confiável.")

    @model_validator(mode="after")
    def _check_voicing(self) -> Self:
        if self.voiced and self.frequency_hz is None:
            raise ValueError("Um frame voiced exige frequency_hz.")
        if not self.voiced and self.frequency_hz is not None:
            raise ValueError("Um frame não voiced não pode ter frequency_hz.")
        return self

    @classmethod
    def from_domain(cls, frame: PitchFrame) -> Self:
        return cls(
            time_seconds=frame.time_seconds,
            frequency_hz=frame.frequency_hz,
            confidence=frame.confidence,
            voiced=frame.voiced,
        )


class NoteEventModel(BaseModel):
    """Nota musical segmentada."""

    model_config = ConfigDict(frozen=True, extra="forbid", allow_inf_nan=False)

    start_seconds: float = Field(ge=0, description="Início da nota, em segundos.")
    end_seconds: float = Field(gt=0, description="Fim da nota, em segundos (exclusivo).")
    frequency_hz: float = Field(gt=0, description="Frequência representativa da nota, em Hz.")
    midi: int = Field(ge=0, le=127, description="Nota MIDI inteira (0-127).")
    name: str = Field(min_length=1, description="Nome da nota sem oitava (C, C#, ...).")
    octave: int = Field(description="Oitava científica; MIDI 60 = C4.")
    cents: float = Field(
        ge=-50,
        le=50,
        description="Desvio em cents em relação à nota temperada mais próxima.",
    )
    confidence: float = Field(ge=0, le=1, description="Confiança agregada da nota.")
    pitch_curve_hz: list[float] | None = Field(
        default=None,
        description="Contorno de F0 dentro da nota; reservado para vibrato e transições.",
    )

    @computed_field(description="Duração da nota em segundos.")
    @property
    def duration_seconds(self) -> float:
        return self.end_seconds - self.start_seconds

    @model_validator(mode="before")
    @classmethod
    def _drop_derived_duration(cls, data: object) -> object:
        """Aceita de volta o JSON serializado, que inclui ``duration_seconds``.

        A duração é derivada das fronteiras; um valor enviado pelo cliente é
        ignorado para não competir com o contrato de domínio.
        """
        if isinstance(data, dict) and "duration_seconds" in data:
            return {key: value for key, value in data.items() if key != "duration_seconds"}
        return data

    @model_validator(mode="after")
    def _check_consistency(self) -> Self:
        if self.end_seconds <= self.start_seconds:
            raise ValueError("end_seconds deve ser maior que start_seconds.")
        if self.name not in NOTE_NAMES:
            raise ValueError(f"name inválido: {self.name!r}.")
        if self.name != NOTE_NAMES[self.midi % 12]:
            raise ValueError("name não corresponde ao midi informado.")
        if self.octave != self.midi // 12 - 1:
            raise ValueError("octave não corresponde ao midi informado.")
        if self.pitch_curve_hz is not None:
            if len(self.pitch_curve_hz) == 0:
                raise ValueError("pitch_curve_hz, quando informado, não pode ser vazio.")
            if any(frequency <= 0 for frequency in self.pitch_curve_hz):
                raise ValueError("pitch_curve_hz deve conter apenas frequências positivas.")
        return self

    @classmethod
    def from_domain(cls, note: NoteEvent) -> Self:
        return cls(
            start_seconds=note.start_seconds,
            end_seconds=note.end_seconds,
            frequency_hz=note.frequency_hz,
            midi=note.midi,
            name=note.name,
            octave=note.octave,
            cents=note.cents,
            confidence=note.confidence,
            pitch_curve_hz=list(note.pitch_curve_hz) if note.pitch_curve_hz else None,
        )

    def to_domain(self) -> NoteEvent:
        """Reconstrói o contrato de domínio a partir de um payload validado."""
        return NoteEvent(
            start_seconds=self.start_seconds,
            end_seconds=self.end_seconds,
            frequency_hz=self.frequency_hz,
            midi=self.midi,
            name=self.name,
            octave=self.octave,
            cents=self.cents,
            confidence=self.confidence,
            pitch_curve_hz=tuple(self.pitch_curve_hz) if self.pitch_curve_hz else None,
        )


class AudioMetadataModel(BaseModel):
    """Metadados básicos do áudio analisado."""

    model_config = ConfigDict(frozen=True, extra="forbid", allow_inf_nan=False)

    sample_rate_hz: int = Field(gt=0, description="Taxa de amostragem em Hz.")
    duration_seconds: float = Field(gt=0, description="Duração do áudio em segundos.")
    channels: int = Field(ge=1, description="Número de canais do áudio original.")

    @classmethod
    def from_domain(cls, audio: AudioMetadata) -> Self:
        return cls(
            sample_rate_hz=audio.sample_rate_hz,
            duration_seconds=audio.duration_seconds,
            channels=audio.channels,
        )


class AlgorithmInfoModel(BaseModel):
    """Algoritmo e parâmetros usados em uma análise."""

    model_config = ConfigDict(frozen=True, extra="forbid", allow_inf_nan=False)

    name: str = Field(min_length=1, description="Identificador do algoritmo.")
    version: str = Field(min_length=1, description="Versão da biblioteca ou do modelo.")
    parameters: dict[str, ParameterValue] = Field(
        description="Parâmetros efetivos da análise, serializáveis em JSON."
    )

    @classmethod
    def from_domain(cls, algorithm: AlgorithmInfo) -> Self:
        return cls(
            name=algorithm.name,
            version=algorithm.version,
            parameters=dict(algorithm.parameters),
        )


class AnalysisResultModel(BaseModel):
    """Resultado completo de uma análise vocal."""

    model_config = ConfigDict(frozen=True, extra="forbid", allow_inf_nan=False)

    analysis_id: str | None = Field(
        default=None,
        description="Identificador da análise, quando persistida ou solicitada.",
    )
    audio: AudioMetadataModel = Field(description="Metadados do áudio analisado.")
    pitch_frames: list[PitchFrameModel] = Field(
        description="Estimativas de F0, incluindo frames sem pitch."
    )
    notes: list[NoteEventModel] = Field(
        description="Notas musicais estáveis segmentadas a partir dos frames de pitch."
    )
    algorithm: AlgorithmInfoModel = Field(description="Algoritmo e parâmetros utilizados.")
    warnings: list[str] = Field(
        default_factory=list,
        description="Avisos e informações sobre a análise.",
    )

    @model_validator(mode="after")
    def _check_temporal_consistency(self) -> Self:
        previous_time = -1.0
        for frame in self.pitch_frames:
            if frame.time_seconds <= previous_time:
                raise ValueError("pitch_frames deve estar em ordem estritamente crescente.")
            if frame.time_seconds > self.audio.duration_seconds + _TIME_EPSILON:
                raise ValueError("pitch_frames contém instante posterior à duração do áudio.")
            previous_time = frame.time_seconds

        previous_start = -1.0
        for note in self.notes:
            if note.start_seconds < previous_start:
                raise ValueError("notes deve estar ordenado por start_seconds.")
            if note.end_seconds > self.audio.duration_seconds + _TIME_EPSILON:
                raise ValueError("notes contém nota posterior à duração do áudio.")
            previous_start = note.start_seconds

        if any(not warning for warning in self.warnings):
            raise ValueError("warnings não pode conter mensagens vazias.")
        return self

    @classmethod
    def from_domain(cls, result: AnalysisResult) -> Self:
        return cls(
            analysis_id=result.analysis_id,
            audio=AudioMetadataModel.from_domain(result.audio),
            pitch_frames=[PitchFrameModel.from_domain(frame) for frame in result.pitch_frames],
            notes=[NoteEventModel.from_domain(note) for note in result.notes],
            algorithm=AlgorithmInfoModel.from_domain(result.algorithm),
            warnings=list(result.warnings),
        )
