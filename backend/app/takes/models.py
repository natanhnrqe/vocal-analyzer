"""Modelos de domínio das execuções vocais persistidas.

Convenções:

- ``time_seconds`` usa a mesma linha do tempo da referência (segundos desde o
  início do áudio). O intervalo de uma lacuna é ``[start_seconds, end_seconds)``.
- Uma observação preserva os dois valores do detector ao vivo: ``raw_hz`` (a
  leitura instantânea) e ``smoothed_hz`` (a mediana usada pelo frame). Nenhuma
  oitava é deslocada ao persistir ou reconstruir.
- ``state`` e ``voiced`` mantêm a distinção entre fala/pausa, baixa confiança e
  ausência de pitch. Frequências nulas não são substituídas por zero.
- As passagens são independentes: buscas, pausas e repetições não são unidas.
"""

from __future__ import annotations

import math
import uuid
from dataclasses import dataclass, field
from datetime import UTC, datetime
from enum import StrEnum

from app.takes.errors import TakeValidationError

SCHEMA_VERSION = 1
MAX_TAKE_NAME_LENGTH = 120
MAX_CLIENT_TOKEN_LENGTH = 64
MAX_TAKE_PASSES = 64
MAX_TAKE_EVENTS = 200_000
MAX_TAKE_SECONDS = 3_600.0


class TakeState(StrEnum):
    """Estado de detecção de um frame da execução."""

    TRACKING = "tracking"
    QUIET = "quiet"
    UNCERTAIN = "uncertain"


def _require_finite(value: object, field_name: str) -> float:
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        raise TakeValidationError(f"{field_name} deve ser numérico.")
    number = float(value)
    if not math.isfinite(number):
        raise TakeValidationError(f"{field_name} deve ser finito.")
    return number


def _require_bool(value: object, field_name: str) -> bool:
    if not isinstance(value, bool):
        raise TakeValidationError(f"{field_name} deve ser booleano.")
    return value


def _require_text(value: object, field_name: str, *, max_length: int) -> str:
    if not isinstance(value, str):
        raise TakeValidationError(f"{field_name} deve ser texto.")
    text = value.strip()
    if not text:
        raise TakeValidationError(f"{field_name} não pode ser vazio.")
    if len(text) > max_length:
        raise TakeValidationError(f"{field_name} deve ter até {max_length} caracteres.")
    return text


def _optional_text(value: object, field_name: str, *, max_length: int) -> str | None:
    if value is None:
        return None
    if not isinstance(value, str):
        raise TakeValidationError(f"{field_name} deve ser texto ou nulo.")
    text = value.strip()
    if not text:
        return None
    if len(text) > max_length:
        raise TakeValidationError(f"{field_name} deve ter até {max_length} caracteres.")
    return text


def _optional_frequency(value: object, field_name: str) -> float | None:
    if value is None:
        return None
    frequency = _require_finite(value, field_name)
    if frequency <= 0:
        raise TakeValidationError(f"{field_name} deve ser positivo.")
    return frequency


def _require_datetime(value: object, field_name: str) -> datetime:
    if not isinstance(value, datetime):
        raise TakeValidationError(f"{field_name} deve ser uma data/hora.")
    if value.tzinfo is None or value.utcoffset() is None:
        raise TakeValidationError(f"{field_name} deve ter fuso horário.")
    return value


@dataclass(frozen=True, slots=True)
class TakeObservation:
    """Um frame de pitch capturado ao vivo.

    ``raw_hz`` é a leitura instantânea do detector; ``smoothed_hz`` é a mediana
    publicada no frame. Ambos podem ser nulos, mas a confiança e o estado sempre
    existem para que a lacuna seja classificada sem inventar valores.
    """

    time_seconds: float
    raw_hz: float | None
    smoothed_hz: float | None
    confidence: float
    voiced: bool
    state: TakeState

    def __post_init__(self) -> None:
        time_seconds = _require_finite(self.time_seconds, "time_seconds")
        if time_seconds < 0 or time_seconds > MAX_TAKE_SECONDS:
            raise TakeValidationError(f"time_seconds deve estar entre 0 e {MAX_TAKE_SECONDS:g}.")
        object.__setattr__(self, "time_seconds", time_seconds)
        object.__setattr__(self, "raw_hz", _optional_frequency(self.raw_hz, "raw_hz"))
        object.__setattr__(
            self, "smoothed_hz", _optional_frequency(self.smoothed_hz, "smoothed_hz")
        )

        confidence = _require_finite(self.confidence, "confidence")
        if not 0.0 <= confidence <= 1.0:
            raise TakeValidationError("confidence deve estar entre 0 e 1.")
        object.__setattr__(self, "confidence", confidence)

        object.__setattr__(self, "voiced", _require_bool(self.voiced, "voiced"))
        if not isinstance(self.state, TakeState):
            raise TakeValidationError("state deve ser um TakeState.")

        # Espelha as invariantes do detector ao vivo: tracking sempre tem pitch
        # bruto e suavizado; quiet/uncertain nunca inventam um frame voiced.
        if self.state is TakeState.TRACKING:
            if not self.voiced or self.raw_hz is None or self.smoothed_hz is None:
                raise TakeValidationError(
                    "Um frame tracking precisa de voiced, raw_hz e smoothed_hz."
                )
        elif self.voiced or self.smoothed_hz is not None:
            raise TakeValidationError(
                "Frames quiet/uncertain não podem ter voiced nem smoothed_hz."
            )

    @property
    def display_hz(self) -> float | None:
        """Frequência usada pelo desenho e pelo readout (sem correção de oitava)."""
        if not self.voiced or self.state is not TakeState.TRACKING:
            return None
        return self.raw_hz if self.raw_hz is not None else self.smoothed_hz

    @property
    def analysis_hz(self) -> float | None:
        """Frequência válida para métricas: exige o frame suavizado do detector."""
        if not self.voiced or self.state is not TakeState.TRACKING:
            return None
        return self.smoothed_hz


@dataclass(frozen=True, slots=True)
class TakeGap:
    """Intervalo sem captura disponível (pausa, seek ou perda de dispositivo)."""

    start_seconds: float
    end_seconds: float

    def __post_init__(self) -> None:
        start_seconds = _require_finite(self.start_seconds, "start_seconds")
        end_seconds = _require_finite(self.end_seconds, "end_seconds")
        if start_seconds < 0 or start_seconds > MAX_TAKE_SECONDS:
            raise TakeValidationError(f"start_seconds deve estar entre 0 e {MAX_TAKE_SECONDS:g}.")
        if end_seconds <= start_seconds:
            raise TakeValidationError("end_seconds deve ser maior que start_seconds.")
        if end_seconds > MAX_TAKE_SECONDS:
            raise TakeValidationError(f"end_seconds deve ser até {MAX_TAKE_SECONDS:g}.")
        object.__setattr__(self, "start_seconds", start_seconds)
        object.__setattr__(self, "end_seconds", end_seconds)

    @property
    def duration_seconds(self) -> float:
        return self.end_seconds - self.start_seconds


TakeEvent = TakeObservation | TakeGap


@dataclass(frozen=True, slots=True)
class TakePass:
    """Uma passagem contínua da execução, com eventos em ordem temporal."""

    events: tuple[TakeEvent, ...]

    def __post_init__(self) -> None:
        events = tuple(self.events)
        if not events:
            raise TakeValidationError("Uma passagem deve conter ao menos um evento.")
        if any(not isinstance(event, (TakeObservation, TakeGap)) for event in events):
            raise TakeValidationError("events deve conter TakeObservation ou TakeGap.")

        previous_start = -1.0
        previous_event: TakeEvent | None = None
        for event in events:
            start = (
                event.time_seconds if isinstance(event, TakeObservation) else event.start_seconds
            )
            if start < previous_start:
                raise TakeValidationError("Os eventos da passagem devem estar em ordem temporal.")
            if isinstance(previous_event, TakeGap) and start < previous_event.end_seconds:
                raise TakeValidationError(
                    "Os eventos da passagem não podem se sobrepor a uma lacuna."
                )
            previous_start = start
            previous_event = event

        object.__setattr__(self, "events", events)

    @property
    def start_seconds(self) -> float:
        first = self.events[0]
        return first.time_seconds if isinstance(first, TakeObservation) else first.start_seconds

    @property
    def end_seconds(self) -> float:
        last = self.events[-1]
        return last.time_seconds if isinstance(last, TakeObservation) else last.end_seconds

    @property
    def sample_count(self) -> int:
        return sum(1 for event in self.events if isinstance(event, TakeObservation))

    @property
    def voiced_sample_count(self) -> int:
        return sum(
            1
            for event in self.events
            if isinstance(event, TakeObservation) and event.display_hz is not None
        )

    @property
    def gap_count(self) -> int:
        return sum(1 for event in self.events if isinstance(event, TakeGap))


@dataclass(frozen=True, slots=True)
class VocalTake:
    """Execução vocal persistida, associada a uma referência."""

    reference_id: str
    passes: tuple[TakePass, ...]
    name: str
    created_at: datetime = field(default_factory=lambda: datetime.now(UTC))
    id: str = field(default_factory=lambda: str(uuid.uuid4()))
    schema_version: int = SCHEMA_VERSION
    client_token: str | None = None
    practice_start_seconds: float | None = None
    practice_end_seconds: float | None = None

    def __post_init__(self) -> None:
        object.__setattr__(
            self, "reference_id", _require_text(self.reference_id, "reference_id", max_length=64)
        )
        object.__setattr__(
            self,
            "name",
            _require_text(self.name, "name", max_length=MAX_TAKE_NAME_LENGTH),
        )

        passes = tuple(self.passes)
        if not passes:
            raise TakeValidationError("A execução deve conter ao menos uma passagem.")
        if len(passes) > MAX_TAKE_PASSES:
            raise TakeValidationError(f"A execução deve ter até {MAX_TAKE_PASSES} passagens.")
        if any(not isinstance(item, TakePass) for item in passes):
            raise TakeValidationError("passes deve conter TakePass.")
        if sum(len(item.events) for item in passes) > MAX_TAKE_EVENTS:
            raise TakeValidationError(f"A execução deve ter até {MAX_TAKE_EVENTS} eventos.")
        object.__setattr__(self, "passes", passes)

        object.__setattr__(self, "created_at", _require_datetime(self.created_at, "created_at"))
        object.__setattr__(self, "id", _require_text(self.id, "id", max_length=64))
        object.__setattr__(
            self,
            "client_token",
            _optional_text(self.client_token, "client_token", max_length=MAX_CLIENT_TOKEN_LENGTH),
        )

        if isinstance(self.schema_version, bool) or not isinstance(self.schema_version, int):
            raise TakeValidationError("schema_version deve ser inteiro.")
        if self.schema_version < 1:
            raise TakeValidationError("schema_version deve ser positivo.")

        practice_start = self.practice_start_seconds
        practice_end = self.practice_end_seconds
        if (practice_start is None) != (practice_end is None):
            raise TakeValidationError(
                "O trecho praticado precisa dos limites inicial e final, ou de nenhum."
            )
        if practice_start is not None and practice_end is not None:
            start = _require_finite(practice_start, "practice_start_seconds")
            end = _require_finite(practice_end, "practice_end_seconds")
            if start < 0 or start > MAX_TAKE_SECONDS:
                raise TakeValidationError(
                    f"practice_start_seconds deve estar entre 0 e {MAX_TAKE_SECONDS:g}."
                )
            if end <= start:
                raise TakeValidationError(
                    "practice_end_seconds deve ser maior que practice_start_seconds."
                )
            if end > MAX_TAKE_SECONDS:
                raise TakeValidationError(
                    f"practice_end_seconds deve ser até {MAX_TAKE_SECONDS:g}."
                )
            object.__setattr__(self, "practice_start_seconds", start)
            object.__setattr__(self, "practice_end_seconds", end)

    @property
    def duration_seconds(self) -> float:
        return max((item.end_seconds for item in self.passes), default=0.0)

    @property
    def first_seconds(self) -> float:
        return min((item.start_seconds for item in self.passes), default=0.0)

    @property
    def pass_count(self) -> int:
        return len(self.passes)

    @property
    def sample_count(self) -> int:
        return sum(item.sample_count for item in self.passes)

    @property
    def voiced_sample_count(self) -> int:
        return sum(item.voiced_sample_count for item in self.passes)

    @property
    def gap_count(self) -> int:
        return sum(item.gap_count for item in self.passes)

    @property
    def has_pitch(self) -> bool:
        return self.voiced_sample_count > 0

    def summary(self) -> VocalTakeSummary:
        return VocalTakeSummary(
            id=self.id,
            reference_id=self.reference_id,
            name=self.name,
            created_at=self.created_at,
            duration_seconds=self.duration_seconds,
            pass_count=self.pass_count,
            sample_count=self.sample_count,
            voiced_sample_count=self.voiced_sample_count,
            gap_count=self.gap_count,
            schema_version=self.schema_version,
            practice_start_seconds=self.practice_start_seconds,
            practice_end_seconds=self.practice_end_seconds,
        )


@dataclass(frozen=True, slots=True)
class VocalTakeSummary:
    """Metadados de uma execução, sem carregar as amostras da trajetória."""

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
