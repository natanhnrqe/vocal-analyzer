"""Casos de uso das execuções vocais persistidas da biblioteca."""

from __future__ import annotations

from collections.abc import Callable, Sequence
from datetime import UTC, datetime

from app.persistence.take_repository import SqliteTakeRepository
from app.reference.errors import ReferenceNotFound
from app.takes.errors import TakeNotFound
from app.takes.models import (
    SCHEMA_VERSION,
    TakePass,
    VocalTake,
    VocalTakeSummary,
)


def default_take_name(created_at: datetime) -> str:
    """Nome legível usado quando o usuário deixa o campo em branco."""
    moment = created_at.astimezone(UTC)
    return f"Execução {moment:%Y-%m-%d %H:%M} UTC"


class VocalTakeService:
    """Salva, lista, abre e exclui execuções de uma referência."""

    def __init__(
        self,
        repository: SqliteTakeRepository,
        *,
        clock: Callable[[], datetime] | None = None,
    ) -> None:
        self._repository = repository
        self._clock = clock or (lambda: datetime.now(UTC))

    def list_takes(self, reference_id: str) -> list[VocalTakeSummary]:
        self._require_reference(reference_id)
        return self._repository.list(reference_id)

    def get_take(self, reference_id: str, take_id: str) -> VocalTake:
        self._require_reference(reference_id)
        take = self._repository.get(reference_id, take_id)
        if take is None:
            raise TakeNotFound("Execução não encontrada.")
        return take

    def save_take(
        self,
        reference_id: str,
        *,
        passes: Sequence[TakePass],
        name: str | None = None,
        client_token: str | None = None,
        schema_version: int = SCHEMA_VERSION,
        practice_start_seconds: float | None = None,
        practice_end_seconds: float | None = None,
    ) -> VocalTake:
        """Valida e persiste a execução inteira; reenvios são idempotentes."""
        self._require_reference(reference_id)
        created_at = self._clock()
        clean_name = (name or "").strip() or default_take_name(created_at)
        take = VocalTake(
            reference_id=reference_id,
            passes=tuple(passes),
            name=clean_name,
            created_at=created_at,
            schema_version=schema_version,
            client_token=client_token,
            practice_start_seconds=practice_start_seconds,
            practice_end_seconds=practice_end_seconds,
        )
        saved = self._repository.create(take)
        if saved is None:
            raise ReferenceNotFound("Referência não encontrada.")
        return saved

    def delete_take(self, reference_id: str, take_id: str) -> None:
        self._require_reference(reference_id)
        if not self._repository.delete(reference_id, take_id):
            raise TakeNotFound("Execução não encontrada.")

    def _require_reference(self, reference_id: str) -> None:
        if not self._repository.reference_exists(reference_id):
            raise ReferenceNotFound("Referência não encontrada.")
