"""Caso de uso de exportação das notas de uma análise para MIDI."""

from __future__ import annotations

import re
import unicodedata
from collections.abc import Sequence
from dataclasses import dataclass

from app.audio_engine.contracts import NoteEvent
from app.audio_engine.midi_export import (
    MidiExportConfig,
    MidiExportError,
    export_notes_to_midi,
)

MIDI_MEDIA_TYPE = "audio/midi"
MIDI_FILE_EXTENSION = ".mid"
DEFAULT_MIDI_FILENAME = "vocal-analyzer"
MAX_MIDI_NOTES = 10_000
MAX_FILENAME_LENGTH = 80


@dataclass(frozen=True, slots=True)
class MidiDownload:
    """Arquivo MIDI pronto para download, sem persistência em disco."""

    content: bytes
    filename: str


def safe_midi_filename(source: str | None) -> str:
    """Deriva um nome ASCII seguro a partir do áudio original."""
    if not source or not source.strip():
        return f"{DEFAULT_MIDI_FILENAME}{MIDI_FILE_EXTENSION}"

    name = source.strip().replace("\\", "/").rsplit("/", 1)[-1]
    stem = name.rsplit(".", 1)[0] if "." in name else name
    normalized = unicodedata.normalize("NFKD", stem).encode("ascii", "ignore").decode("ascii")
    cleaned = re.sub(r"[^A-Za-z0-9 _-]+", "", normalized).strip(" ._-")
    if not cleaned:
        cleaned = DEFAULT_MIDI_FILENAME
    return f"{cleaned[:MAX_FILENAME_LENGTH]}{MIDI_FILE_EXTENSION}"


def export_analysis_midi(
    notes: Sequence[NoteEvent],
    *,
    filename: str | None = None,
    config: MidiExportConfig | None = None,
) -> MidiDownload:
    """Valida as notas e devolve o arquivo MIDI em memória."""
    if len(notes) > MAX_MIDI_NOTES:
        raise MidiExportError(
            f"A análise tem notas demais para exportação (máximo de {MAX_MIDI_NOTES})."
        )

    content = export_notes_to_midi(notes, config=config)
    return MidiDownload(content=content, filename=safe_midi_filename(filename))


__all__ = [
    "DEFAULT_MIDI_FILENAME",
    "MAX_MIDI_NOTES",
    "MIDI_FILE_EXTENSION",
    "MIDI_MEDIA_TYPE",
    "MidiDownload",
    "export_analysis_midi",
    "safe_midi_filename",
]
