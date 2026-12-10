"""Testes do armazenamento em arquivos e da consistência com o banco."""

from __future__ import annotations

from io import BytesIO
from pathlib import Path

import numpy as np
import pytest
import soundfile as sf

from app.persistence.reference_repository import SqliteReferenceRepository
from app.reference.errors import ReferenceStorageError
from app.reference.storage import LocalReferenceAudioStorage
from app.services.reference_library import ReferenceLibraryService


def wav_bytes() -> bytes:
    time = np.arange(4000) / 8000
    buffer = BytesIO()
    sf.write(buffer, 0.4 * np.sin(2 * np.pi * 440 * time), 8000, format="WAV")
    return buffer.getvalue()


def test_save_uses_internal_key_and_is_idempotent(tmp_path: Path) -> None:
    storage = LocalReferenceAudioStorage(tmp_path / "audio")

    key = storage.save("track-1", wav_bytes(), "WAV")
    first = storage.path_for(key).read_bytes()
    storage.save("track-1", b"replacement", "WAV")

    assert key == "track-1/audio.wav"
    assert first == wav_bytes()
    assert storage.path_for(key).read_bytes() == b"replacement"


def test_delete_missing_file_is_success(tmp_path: Path) -> None:
    storage = LocalReferenceAudioStorage(tmp_path / "audio")

    storage.delete("track-1/audio.wav")


@pytest.mark.parametrize(
    "key",
    ["../escape.wav", "/absolute.wav", "folder\\audio.wav", ""],
)
def test_rejects_unsafe_keys(tmp_path: Path, key: str) -> None:
    storage = LocalReferenceAudioStorage(tmp_path / "audio")

    with pytest.raises(ReferenceStorageError):
        storage.path_for(key)


def test_service_removes_saved_file_when_database_write_fails(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    repository = SqliteReferenceRepository(tmp_path / "references.sqlite3")
    storage = LocalReferenceAudioStorage(tmp_path / "audio")
    service = ReferenceLibraryService(
        repository,
        storage,
        max_audio_bytes=1024 * 1024,
        max_duration_seconds=10,
    )

    def fail_create(*_args: object, **_kwargs: object) -> None:
        raise RuntimeError("falha simulada")

    monkeypatch.setattr(repository, "create", fail_create)

    with pytest.raises(RuntimeError):
        service.create_track(
            title="Teste",
            data=wav_bytes(),
            original_name="teste.wav",
            artist=None,
        )

    assert not [path for path in (tmp_path / "audio").rglob("*") if path.is_file()]
