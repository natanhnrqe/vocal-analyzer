"""Leitura de arquivos MIDI para a sequência de referência.

O módulo é puro: recebe os bytes de um arquivo MIDI e devolve notas neutras, sem
depender de FastAPI, Pydantic, SQLite ou da UI. O serviço da biblioteca converte
o resultado para :class:`~app.reference.models.ReferenceNote`.

Decisões:

- O tempo é convertido com o mapa de andamento do próprio arquivo; mudanças de
  ``set_tempo`` são respeitadas.
- Notas de canais diferentes viram vozes diferentes (``channel``), preservando
  acordes e polifonia.
- O canal 9 (percussão no General MIDI) é ignorado, pois seus eventos não
  representam alturas vocais.
- Notas sem ``note_off`` são encerradas no último instante do arquivo; notas de
  duração não positiva são descartadas.
- O primeiro andamento, compasso e tonalidade encontrados são expostos como
  metadados para preencher campos ainda vazios da referência.
"""

from __future__ import annotations

import math
from collections import defaultdict
from dataclasses import dataclass
from io import BytesIO
from typing import Final

import mido

MAX_MIDI_BYTES: Final = 2 * 1024 * 1024
MAX_MIDI_NOTES: Final = 50_000
PERCUSSION_CHANNEL: Final = 9
DEFAULT_TEMPO_US_PER_BEAT: Final = 500_000


class MidiImportError(ValueError):
    """Arquivo MIDI ilegível, vazio ou fora dos limites da importação."""


@dataclass(frozen=True, slots=True)
class ImportedMidiNote:
    """Nota lida do MIDI, antes de virar domínio da biblioteca."""

    midi: int
    start_seconds: float
    end_seconds: float
    voice: int
    confidence: float = 1.0

    def __post_init__(self) -> None:
        if isinstance(self.midi, bool) or not isinstance(self.midi, int):
            raise MidiImportError("midi deve ser inteiro.")
        if not 0 <= self.midi <= 127:
            raise MidiImportError("midi deve estar entre 0 e 127.")
        for name, value in (
            ("start_seconds", self.start_seconds),
            ("end_seconds", self.end_seconds),
            ("confidence", self.confidence),
        ):
            if not math.isfinite(value):
                raise MidiImportError(f"{name} deve ser finito.")
        if self.start_seconds < 0:
            raise MidiImportError("start_seconds não pode ser negativo.")
        if self.end_seconds <= self.start_seconds:
            raise MidiImportError("end_seconds deve ser maior que start_seconds.")
        if not 0.0 <= self.confidence <= 1.0:
            raise MidiImportError("confidence deve estar entre 0 e 1.")
        if isinstance(self.voice, bool) or not isinstance(self.voice, int) or self.voice < 0:
            raise MidiImportError("voice deve ser um inteiro não negativo.")


@dataclass(frozen=True, slots=True)
class ImportedMidi:
    """Notas e metadados extraídos de um arquivo MIDI."""

    notes: tuple[ImportedMidiNote, ...]
    bpm: float | None = None
    key_signature: str | None = None
    time_signature: str | None = None


def import_midi(data: bytes) -> ImportedMidi:
    """Lê ``data`` e devolve notas ordenadas e metadados opcionais.

    Levanta :class:`MidiImportError` para conteúdo vazio, acima do limite,
    ilegível, sem notas ou com notas demais.
    """
    if not data:
        raise MidiImportError("O arquivo MIDI está vazio.")
    if len(data) > MAX_MIDI_BYTES:
        raise MidiImportError("O arquivo MIDI excede o limite permitido.")

    try:
        midi_file = mido.MidiFile(file=BytesIO(data))
    except Exception as error:  # entrada não confiável: qualquer falha é do arquivo
        raise MidiImportError("Não foi possível ler o arquivo MIDI.") from error

    ticks_per_beat = midi_file.ticks_per_beat
    if not isinstance(ticks_per_beat, int) or ticks_per_beat <= 0:
        raise MidiImportError("O arquivo MIDI tem resolução inválida.")

    tempo_us_per_beat = DEFAULT_TEMPO_US_PER_BEAT
    current_seconds = 0.0
    bpm: float | None = None
    key_signature: str | None = None
    time_signature: str | None = None
    active: dict[tuple[int, int], list[float]] = defaultdict(list)
    notes: list[ImportedMidiNote] = []

    def close_note(channel: int, note: int, end_seconds: float) -> None:
        starts = active.get((channel, note))
        if not starts:
            return
        start_seconds = starts.pop(0)
        if end_seconds <= start_seconds:
            return
        notes.append(
            ImportedMidiNote(
                midi=note,
                start_seconds=start_seconds,
                end_seconds=end_seconds,
                voice=channel,
            )
        )
        if len(notes) > MAX_MIDI_NOTES:
            raise MidiImportError("O arquivo MIDI contém notas demais.")

    for message in midi_file.merged_track:
        current_seconds += mido.tick2second(message.time, ticks_per_beat, tempo_us_per_beat)

        if message.type == "set_tempo":
            tempo_us_per_beat = message.tempo
            if bpm is None:
                bpm = round(float(mido.tempo2bpm(message.tempo)), 3)
        elif message.type == "key_signature" and key_signature is None:
            key_signature = message.key
        elif message.type == "time_signature" and time_signature is None:
            time_signature = f"{message.numerator}/{message.denominator}"
        elif message.type == "note_on" and message.velocity > 0:
            if message.channel != PERCUSSION_CHANNEL:
                active[(message.channel, message.note)].append(current_seconds)
        elif (
            message.type == "note_off" or (message.type == "note_on" and message.velocity == 0)
        ) and message.channel != PERCUSSION_CHANNEL:
            close_note(message.channel, message.note, current_seconds)

    # Notas sem Note Off no arquivo terminam no último instante observado.
    for (channel, note), starts in list(active.items()):
        while starts:
            close_note(channel, note, current_seconds)

    if not notes:
        raise MidiImportError("O arquivo MIDI não contém notas.")

    notes.sort(
        key=lambda note: (
            note.start_seconds,
            note.voice,
            note.midi,
            note.end_seconds,
        )
    )
    return ImportedMidi(
        notes=tuple(notes),
        bpm=bpm,
        key_signature=key_signature,
        time_signature=time_signature,
    )


__all__ = [
    "MAX_MIDI_BYTES",
    "MAX_MIDI_NOTES",
    "ImportedMidi",
    "ImportedMidiNote",
    "MidiImportError",
    "import_midi",
]
