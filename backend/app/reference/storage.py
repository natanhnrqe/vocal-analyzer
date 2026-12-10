"""Armazenamento dos áudios de referência no filesystem local.

Estratégia:

- O binário fica fora do SQLite, em um diretório gerenciado pela aplicação.
- A chave interna é gerada a partir do UUID da referência e do formato
  detectado pelo conteúdo (``<id>/audio.<formato>``), nunca do nome enviado.
- O nome original é preservado apenas como metadado de exibição.
- A gravação é atômica: escreve um temporário e troca com ``os.replace``.
- ``storage_key`` é validada contra ``..`` e caminhos absolutos.
"""

from __future__ import annotations

import os
import uuid
from pathlib import Path, PurePosixPath

from app.reference.errors import ReferenceStorageError


class LocalReferenceAudioStorage:
    """Grava e remove áudios dentro de um diretório raiz controlado."""

    def __init__(self, root: Path) -> None:
        self._root = Path(root)

    @property
    def root(self) -> Path:
        return self._root

    def save(self, reference_id: str, data: bytes, audio_format: str) -> str:
        """Grava ``data`` e devolve a chave relativa usada no banco."""
        if not data:
            raise ReferenceStorageError("O áudio está vazio.")
        extension = audio_format.strip().lower()
        allowed = "abcdefghijklmnopqrstuvwxyz0123456789"
        if not extension or any(char not in allowed for char in extension):
            raise ReferenceStorageError("Formato de áudio inválido para armazenamento.")

        key = f"{reference_id}/audio.{extension}"
        target = self._resolve(key)
        target.parent.mkdir(parents=True, exist_ok=True)
        temporary = target.with_name(f".{target.name}.{uuid.uuid4().hex}.tmp")

        try:
            temporary.write_bytes(data)
            os.replace(temporary, target)
        except OSError as error:
            temporary.unlink(missing_ok=True)
            raise ReferenceStorageError("Não foi possível gravar o arquivo de áudio.") from error

        return key

    def delete(self, storage_key: str) -> None:
        """Remove o arquivo. Chave inexistente é tratada como sucesso."""
        target = self._resolve(storage_key)
        try:
            target.unlink(missing_ok=True)
        except OSError as error:
            raise ReferenceStorageError("Não foi possível remover o arquivo de áudio.") from error

    def path_for(self, storage_key: str) -> Path:
        """Resolve a chave para leitura futura (reprodução no Marco 2.2)."""
        return self._resolve(storage_key)

    def _resolve(self, storage_key: str) -> Path:
        if "\\" in storage_key:
            raise ReferenceStorageError("Chave de armazenamento inválida.")
        relative = PurePosixPath(storage_key)
        if relative.is_absolute() or ".." in relative.parts or not relative.parts:
            raise ReferenceStorageError("Chave de armazenamento inválida.")

        root = self._root.resolve()
        target = (root / Path(*relative.parts)).resolve()
        if target != root and root not in target.parents:
            raise ReferenceStorageError("Chave de armazenamento fora do diretório permitido.")
        return target
