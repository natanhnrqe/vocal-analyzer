"""Estados, transições e progresso do processamento de referências.

O progresso é mantido em memória apenas enquanto existe um job ativo; o
estado persistido continua no SQLite (``reference_tracks.processing_status``).
Nenhum percentual é inventado: o backend informa a etapa atual e, quando o
algoritmo conhece o total real de frames, quantos frames já foram consumidos.
"""

from __future__ import annotations

from dataclasses import dataclass
from datetime import datetime
from enum import StrEnum

from app.reference.errors import ReferenceValidationError
from app.reference.models import ProcessingStatus


class ProcessingStage(StrEnum):
    """Etapas reais comunicadas durante a análise de uma referência."""

    DECODING = "decoding"
    PREPARING = "preparing"
    YIN = "yin"
    OBSERVATIONS = "observations"
    VITERBI = "viterbi"
    SEGMENTING = "segmenting"
    PERSISTING = "persisting"
    FINALIZING = "finalizing"


@dataclass(frozen=True, slots=True)
class ProcessingProgress:
    """Fotografia imutável do progresso de um job ativo."""

    stage: ProcessingStage
    started_at: datetime
    updated_at: datetime
    completed_frames: int | None = None
    total_frames: int | None = None
    cancel_requested: bool = False

    def __post_init__(self) -> None:
        if not isinstance(self.stage, ProcessingStage):
            raise ReferenceValidationError("stage deve ser um ProcessingStage.")
        for field_name in ("started_at", "updated_at"):
            value = getattr(self, field_name)
            if not isinstance(value, datetime) or value.tzinfo is None:
                raise ReferenceValidationError(f"{field_name} deve ter fuso horário.")
        if self.updated_at < self.started_at:
            raise ReferenceValidationError("updated_at não pode ser anterior a started_at.")
        if self.completed_frames is not None and (
            isinstance(self.completed_frames, bool) or self.completed_frames < 0
        ):
            raise ReferenceValidationError("completed_frames deve ser não negativo.")
        if self.total_frames is not None and (
            isinstance(self.total_frames, bool) or self.total_frames < 0
        ):
            raise ReferenceValidationError("total_frames deve ser não negativo.")
        if (
            self.completed_frames is not None
            and self.total_frames is not None
            and self.completed_frames > self.total_frames
        ):
            raise ReferenceValidationError("completed_frames não pode ser maior que total_frames.")


# Transições aceitas pelo serviço. ``pending`` é o ocioso persistido;
# ``queued`` não existe porque não há fila real. Transições repetidas para o
# mesmo estado são tratadas como idempotentes antes desta tabela.
_ALLOWED_TRANSITIONS: dict[ProcessingStatus, frozenset[ProcessingStatus]] = {
    ProcessingStatus.PENDING: frozenset(
        {
            ProcessingStatus.PROCESSING,
            ProcessingStatus.CANCELLING,
            ProcessingStatus.CANCELLED,
            ProcessingStatus.FAILED,
            ProcessingStatus.NEEDS_REVIEW,
            ProcessingStatus.COMPLETED,
        }
    ),
    ProcessingStatus.PROCESSING: frozenset(
        {
            ProcessingStatus.CANCELLING,
            ProcessingStatus.CANCELLED,
            ProcessingStatus.FAILED,
            ProcessingStatus.NEEDS_REVIEW,
            ProcessingStatus.COMPLETED,
            ProcessingStatus.PENDING,
        }
    ),
    ProcessingStatus.CANCELLING: frozenset(
        {
            ProcessingStatus.CANCELLED,
            ProcessingStatus.FAILED,
            # Recuperação defensiva caso o encerramento não possa ser confirmado.
            ProcessingStatus.NEEDS_REVIEW,
            ProcessingStatus.COMPLETED,
        }
    ),
    ProcessingStatus.CANCELLED: frozenset(
        {
            ProcessingStatus.PROCESSING,
            ProcessingStatus.FAILED,
            ProcessingStatus.NEEDS_REVIEW,
            ProcessingStatus.COMPLETED,
            ProcessingStatus.PENDING,
        }
    ),
    ProcessingStatus.FAILED: frozenset(
        {
            ProcessingStatus.PROCESSING,
            ProcessingStatus.PENDING,
            ProcessingStatus.NEEDS_REVIEW,
            ProcessingStatus.COMPLETED,
        }
    ),
    ProcessingStatus.NEEDS_REVIEW: frozenset(
        {
            ProcessingStatus.PROCESSING,
            ProcessingStatus.COMPLETED,
            ProcessingStatus.FAILED,
            ProcessingStatus.PENDING,
        }
    ),
    ProcessingStatus.COMPLETED: frozenset(
        {
            ProcessingStatus.PROCESSING,
            ProcessingStatus.NEEDS_REVIEW,
            ProcessingStatus.FAILED,
            ProcessingStatus.PENDING,
        }
    ),
}

# Estados que só podem ser produzidos pelos fluxos reais de análise,
# cancelamento e recuperação; não são aceitos pelo PUT manual de status.
_JOB_CONTROLLED_STATUSES = frozenset(
    {
        ProcessingStatus.PROCESSING,
        ProcessingStatus.CANCELLING,
        ProcessingStatus.CANCELLED,
    }
)


def can_transition(current: ProcessingStatus, target: ProcessingStatus) -> bool:
    """Indica se a transição é válida; repetir o mesmo estado é idempotente."""
    if not isinstance(current, ProcessingStatus) or not isinstance(target, ProcessingStatus):
        return False
    if current is target:
        return True
    return target in _ALLOWED_TRANSITIONS[current]


def ensure_transition(current: ProcessingStatus, target: ProcessingStatus) -> None:
    """Valida uma transição de estado ou levanta erro de validação."""
    if not can_transition(current, target):
        raise ReferenceValidationError(
            f"Transição de processamento inválida: {current.value} -> {target.value}."
        )


def ensure_manual_status_update(target: ProcessingStatus) -> None:
    """Impede que o endpoint genérico fabrique estados controlados por jobs."""
    if target in _JOB_CONTROLLED_STATUSES:
        raise ReferenceValidationError(
            "Este estado é controlado pela análise/cancelamento e não pode ser "
            "definido manualmente."
        )


__all__ = [
    "ProcessingProgress",
    "ProcessingStage",
    "can_transition",
    "ensure_manual_status_update",
    "ensure_transition",
]
