"""Casos de uso da biblioteca de referências.

O serviço coordena domínio, persistência e armazenamento de arquivos. A ordem
das operações evita estados inconsistentes:

- criação: valida o áudio, grava o arquivo, persiste a referência; se o banco
  falhar, o arquivo recém-gravado é removido;
- exclusão: remove o registro (com cascata nas notas) e depois o arquivo; uma
  falha ao apagar o arquivo é registrada em log, sem desfazer a exclusão já
  confirmada no banco.
"""

from __future__ import annotations

import hashlib
import logging
import re
import uuid
from collections.abc import Mapping
from dataclasses import replace
from datetime import UTC, datetime

from app.audio_engine.audio import AudioDurationError, AudioLoadError, probe_audio
from app.persistence.reference_repository import SqliteReferenceRepository
from app.reference.errors import (
    ReferenceAudioError,
    ReferenceNotFound,
    ReferenceStorageError,
    ReferenceValidationError,
)
from app.reference.models import (
    DataSource,
    ProcessingStatus,
    ReferenceAudio,
    ReferenceNoteSequence,
    ReferenceTrack,
)
from app.reference.storage import LocalReferenceAudioStorage

logger = logging.getLogger(__name__)

_EDITABLE_FIELDS = frozenset({"title", "artist", "bpm", "key_signature", "time_signature"})
_CONTROL_CHARACTERS = re.compile(r"[\x00-\x1f\x7f]")


class ReferenceLibraryService:
    """Operações de leitura e escrita da biblioteca."""

    def __init__(
        self,
        repository: SqliteReferenceRepository,
        storage: LocalReferenceAudioStorage,
        *,
        max_audio_bytes: int,
        max_duration_seconds: float,
    ) -> None:
        if max_audio_bytes <= 0:
            raise ValueError("max_audio_bytes deve ser positivo.")
        if max_duration_seconds <= 0:
            raise ValueError("max_duration_seconds deve ser positivo.")
        self._repository = repository
        self._storage = storage
        self.max_audio_bytes = max_audio_bytes
        self.max_duration_seconds = max_duration_seconds

    def list_tracks(self) -> list[ReferenceTrack]:
        return self._repository.list()

    def get_track(self, track_id: str) -> ReferenceTrack:
        track = self._repository.get(track_id)
        if track is None:
            raise ReferenceNotFound("Referência não encontrada.")
        return track

    def get_note_sequence(self, track_id: str) -> ReferenceNoteSequence | None:
        if not self._repository.exists(track_id):
            raise ReferenceNotFound("Referência não encontrada.")
        return self._repository.get_note_sequence(track_id)

    def create_track(
        self,
        *,
        title: str,
        data: bytes,
        original_name: str,
        artist: str | None = None,
        bpm: float | None = None,
        key_signature: str | None = None,
        time_signature: str | None = None,
    ) -> ReferenceTrack:
        if not data:
            raise ReferenceAudioError("O arquivo de áudio está vazio.", code="empty_audio")
        if len(data) > self.max_audio_bytes:
            raise ReferenceAudioError(
                "O arquivo de áudio excede o limite permitido.",
                code="audio_too_large",
            )

        try:
            info = probe_audio(data, max_duration_seconds=self.max_duration_seconds)
        except AudioDurationError as error:
            raise ReferenceAudioError(str(error), code="audio_too_long") from error
        except AudioLoadError as error:
            raise ReferenceAudioError(str(error), code="invalid_reference_audio") from error

        track_id = str(uuid.uuid4())
        now = datetime.now(UTC)
        storage_key = self._storage.save(track_id, data, info.format)

        try:
            audio = ReferenceAudio(
                original_name=_safe_original_name(original_name),
                format=info.format,
                size_bytes=len(data),
                duration_seconds=info.duration_seconds,
                sample_rate_hz=info.sample_rate_hz,
                channels=info.channels,
                storage_key=storage_key,
                checksum_sha256=hashlib.sha256(data).hexdigest(),
            )
            track = ReferenceTrack(
                id=track_id,
                title=title,
                artist=artist,
                bpm=bpm,
                key_signature=key_signature,
                time_signature=time_signature,
                audio=audio,
                data_source=DataSource.MANUAL,
                processing_status=ProcessingStatus.PENDING,
                created_at=now,
                updated_at=now,
            )
            return self._repository.create(track)
        except Exception:
            self._delete_file_quietly(storage_key)
            raise

    def update_metadata(self, track_id: str, changes: Mapping[str, object]) -> ReferenceTrack:
        unknown = set(changes) - _EDITABLE_FIELDS
        if unknown:
            raise ReferenceValidationError(f"Campos não editáveis: {', '.join(sorted(unknown))}.")

        track = self.get_track(track_id)
        updated = replace(
            track,
            **changes,
            updated_at=datetime.now(UTC),
        )
        if not self._repository.update_metadata(updated):
            raise ReferenceNotFound("Referência não encontrada.")
        return self.get_track(track_id)

    def update_processing_status(self, track_id: str, status: ProcessingStatus) -> ReferenceTrack:
        if not isinstance(status, ProcessingStatus):
            raise ReferenceValidationError("Estado de processamento inválido.")
        track = self.get_track(track_id)
        updated = replace(
            track,
            processing_status=status,
            updated_at=datetime.now(UTC),
        )
        if not self._repository.update_metadata(updated):
            raise ReferenceNotFound("Referência não encontrada.")
        return self.get_track(track_id)

    def replace_note_sequence(
        self, track_id: str, sequence: ReferenceNoteSequence
    ) -> ReferenceTrack:
        """Substitui as notas esperadas (usado pela extração do Marco 2.3)."""
        if not self._repository.replace_note_sequence(
            track_id, sequence, updated_at=datetime.now(UTC)
        ):
            raise ReferenceNotFound("Referência não encontrada.")
        return self.get_track(track_id)

    def delete_track(self, track_id: str) -> None:
        track = self.get_track(track_id)
        if not self._repository.delete(track_id):
            raise ReferenceNotFound("Referência não encontrada.")
        self._delete_file_quietly(track.audio.storage_key)

    def _delete_file_quietly(self, storage_key: str) -> None:
        try:
            self._storage.delete(storage_key)
        except ReferenceStorageError:
            logger.warning(
                "Arquivo de referência órfão não pôde ser removido: %s",
                storage_key,
                exc_info=True,
            )


def _safe_original_name(name: str) -> str:
    """Remove diretórios e caracteres de controle do nome exibido."""
    base = (name or "").replace("\\", "/").rsplit("/", 1)[-1]
    base = _CONTROL_CHARACTERS.sub("", base).strip()
    return (base or "audio")[:255]
