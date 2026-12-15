"""Contratos Pydantic das execuções vocais persistidas.

O domínio fica em ``app.takes.models``. Estes modelos existem somente na
fronteira HTTP e são construídos explicitamente a partir das dataclasses.
"""

from __future__ import annotations

from datetime import datetime
from typing import Annotated, Literal

from pydantic import BaseModel, ConfigDict, Field

from app.takes.models import (
    MAX_CLIENT_TOKEN_LENGTH,
    MAX_TAKE_EVENTS,
    MAX_TAKE_NAME_LENGTH,
    MAX_TAKE_PASSES,
    MAX_TAKE_SECONDS,
    SCHEMA_VERSION,
    TakeGap,
    TakeObservation,
    TakePass,
    TakeState,
    VocalTake,
    VocalTakeSummary,
)


class TakeObservationModel(BaseModel):
    """Frame de pitch preservado exatamente como o detector ao vivo o emitiu."""

    model_config = ConfigDict(extra="forbid", allow_inf_nan=False)

    type: Literal["observation"]
    time_seconds: float = Field(ge=0, le=MAX_TAKE_SECONDS)
    raw_hz: float | None = Field(default=None, gt=0)
    smoothed_hz: float | None = Field(default=None, gt=0)
    confidence: float = Field(ge=0, le=1)
    voiced: bool
    state: TakeState


class TakeGapModel(BaseModel):
    """Intervalo sem captura; nunca é preenchido com frequência inventada."""

    model_config = ConfigDict(extra="forbid", allow_inf_nan=False)

    type: Literal["gap"]
    start_seconds: float = Field(ge=0, le=MAX_TAKE_SECONDS)
    end_seconds: float = Field(gt=0, le=MAX_TAKE_SECONDS)


TakeEventModel = Annotated[
    TakeObservationModel | TakeGapModel,
    Field(discriminator="type"),
]


class TakePassModel(BaseModel):
    """Passagem contínua com eventos em ordem temporal."""

    model_config = ConfigDict(extra="forbid", allow_inf_nan=False)

    events: list[TakeEventModel] = Field(min_length=1, max_length=MAX_TAKE_EVENTS)


class VocalTakeCreate(BaseModel):
    """Corpo do salvamento voluntário de uma execução finalizada."""

    model_config = ConfigDict(extra="forbid", allow_inf_nan=False)

    name: str | None = Field(default=None, max_length=MAX_TAKE_NAME_LENGTH)
    client_token: str | None = Field(default=None, max_length=MAX_CLIENT_TOKEN_LENGTH)
    schema_version: int = Field(default=SCHEMA_VERSION, ge=1)
    practice_start_seconds: float | None = Field(default=None, ge=0, le=MAX_TAKE_SECONDS)
    practice_end_seconds: float | None = Field(default=None, gt=0, le=MAX_TAKE_SECONDS)
    passes: list[TakePassModel] = Field(min_length=1, max_length=MAX_TAKE_PASSES)

    def to_domain_passes(self) -> tuple[TakePass, ...]:
        return tuple(
            TakePass(
                events=tuple(
                    TakeObservation(
                        time_seconds=event.time_seconds,
                        raw_hz=event.raw_hz,
                        smoothed_hz=event.smoothed_hz,
                        confidence=event.confidence,
                        voiced=event.voiced,
                        state=event.state,
                    )
                    if isinstance(event, TakeObservationModel)
                    else TakeGap(
                        start_seconds=event.start_seconds,
                        end_seconds=event.end_seconds,
                    )
                    for event in passage.events
                )
            )
            for passage in self.passes
        )


class VocalTakeSummaryModel(BaseModel):
    """Metadados exibidos no histórico, sem a trajetória completa."""

    id: str
    reference_id: str
    name: str
    created_at: datetime
    duration_seconds: float
    pass_count: int
    sample_count: int
    voiced_sample_count: int
    gap_count: int
    schema_version: int
    practice_start_seconds: float | None = None
    practice_end_seconds: float | None = None

    @classmethod
    def from_domain(cls, summary: VocalTakeSummary) -> VocalTakeSummaryModel:
        return cls(
            id=summary.id,
            reference_id=summary.reference_id,
            name=summary.name,
            created_at=summary.created_at,
            duration_seconds=summary.duration_seconds,
            pass_count=summary.pass_count,
            sample_count=summary.sample_count,
            voiced_sample_count=summary.voiced_sample_count,
            gap_count=summary.gap_count,
            schema_version=summary.schema_version,
            practice_start_seconds=summary.practice_start_seconds,
            practice_end_seconds=summary.practice_end_seconds,
        )


class VocalTakeDetailModel(VocalTakeSummaryModel):
    """Execução completa, incluindo passagens, lacunas e confiança."""

    passes: list[TakePassModel]

    @classmethod
    def from_domain(cls, take: VocalTake) -> VocalTakeDetailModel:
        summary = take.summary()
        return cls(
            **VocalTakeSummaryModel.from_domain(summary).model_dump(),
            passes=[
                TakePassModel(events=[_event_model(event) for event in passage.events])
                for passage in take.passes
            ],
        )


class VocalTakeListModel(BaseModel):
    """Histórico ordenado; cada item não inclui eventos completos."""

    items: list[VocalTakeSummaryModel]
    total: int


def _event_model(event: TakeObservation | TakeGap) -> TakeObservationModel | TakeGapModel:
    if isinstance(event, TakeGap):
        return TakeGapModel(
            type="gap",
            start_seconds=event.start_seconds,
            end_seconds=event.end_seconds,
        )
    return TakeObservationModel(
        type="observation",
        time_seconds=event.time_seconds,
        raw_hz=event.raw_hz,
        smoothed_hz=event.smoothed_hz,
        confidence=event.confidence,
        voiced=event.voiced,
        state=event.state,
    )
