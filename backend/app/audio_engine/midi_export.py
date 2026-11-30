"""Exportação de notas segmentadas para um arquivo MIDI padrão.

O módulo é puro: recebe ``NoteEvent`` já segmentados e devolve os bytes de um
arquivo MIDI tipo 0 com uma única track de voz. Não depende de HTTP, FastAPI,
Librosa ou UI.

Decisões musicais:

- Nenhuma quantização: cada fronteira é convertida de segundos para ticks com
  arredondamento apenas na resolução do arquivo.
- Nenhuma escala, tonalidade ou correção de pitch: o número MIDI detectado é
  preservado.
- Notas simultâneas de pitches diferentes são mantidas.
- Em sobreposição do mesmo número MIDI, a nota anterior é encurtada até o
  início da seguinte. Assim o Note Off nunca encerra a nota nova e o arquivo
  continua representando a sequência temporal.
- Em um mesmo tick, Note Off vem antes de Note On. Isso permite repetir a mesma
  nota sem que o fim da anterior corte o começo da próxima.
"""

from __future__ import annotations

import math
from collections.abc import Sequence
from dataclasses import dataclass
from io import BytesIO

import mido

from app.audio_engine.contracts import NoteEvent

DEFAULT_TICKS_PER_BEAT = 480
DEFAULT_TEMPO_BPM = 120.0
DEFAULT_VELOCITY = 90
MAX_TICKS_PER_BEAT = 32767
TRACK_NAME = "Vocal Analyzer"


class MidiExportError(ValueError):
    """Erro de validação ou de geração do arquivo MIDI."""


@dataclass(frozen=True, slots=True)
class MidiExportConfig:
    """Resolução e expressão usadas na conversão para MIDI.

    ``ticks_per_beat`` é a divisão do arquivo MIDI (1-32767). ``tempo_bpm``
    define quantos ticks existem por segundo; os padrões de 480 ticks e 120 BPM
    resultam em 960 ticks por segundo, cerca de 1,04 ms de resolução.
    """

    ticks_per_beat: int = DEFAULT_TICKS_PER_BEAT
    tempo_bpm: float = DEFAULT_TEMPO_BPM
    velocity: int = DEFAULT_VELOCITY

    def __post_init__(self) -> None:
        if (
            not isinstance(self.ticks_per_beat, int)
            or not 1 <= self.ticks_per_beat <= MAX_TICKS_PER_BEAT
        ):
            raise MidiExportError(
                f"ticks_per_beat deve ser um inteiro entre 1 e {MAX_TICKS_PER_BEAT}."
            )
        if not math.isfinite(self.tempo_bpm) or not 1.0 <= self.tempo_bpm <= 1000.0:
            raise MidiExportError("tempo_bpm deve estar entre 1 e 1000.")
        if not isinstance(self.velocity, int) or not 1 <= self.velocity <= 127:
            raise MidiExportError("velocity deve ser um inteiro entre 1 e 127.")

    @property
    def ticks_per_second(self) -> float:
        """Quantidade de ticks MIDI em um segundo."""
        return self.ticks_per_beat * self.tempo_bpm / 60.0

    def seconds_to_ticks(self, seconds: float) -> int:
        """Converte segundos em ticks, arredondando para o tick mais próximo."""
        return round(seconds * self.ticks_per_second)


@dataclass(frozen=True, slots=True)
class _Note:
    start_tick: int
    end_tick: int
    midi: int


@dataclass(frozen=True, slots=True)
class _Event:
    tick: int
    is_note_on: bool
    midi: int


def _validate_notes(notes: Sequence[NoteEvent], config: MidiExportConfig) -> list[_Note]:
    if not notes:
        raise MidiExportError("A análise não contém notas para exportar.")

    converted: list[_Note] = []
    for index, note in enumerate(notes):
        start = note.start_seconds
        end = note.end_seconds
        midi_note = note.midi

        if not math.isfinite(start) or start < 0:
            raise MidiExportError(f"A nota {index + 1} tem início inválido.")
        if not math.isfinite(end) or end <= start:
            raise MidiExportError(f"A nota {index + 1} tem duração inválida.")
        if not isinstance(midi_note, int) or not 0 <= midi_note <= 127:
            raise MidiExportError(f"A nota {index + 1} tem número MIDI fora de 0-127.")

        start_tick = config.seconds_to_ticks(start)
        end_tick = max(start_tick + 1, config.seconds_to_ticks(end))
        converted.append(_Note(start_tick=start_tick, end_tick=end_tick, midi=midi_note))

    return converted


def _resolve_same_pitch_overlaps(notes: Sequence[_Note]) -> list[_Note]:
    """Encurta notas anteriores quando outra do mesmo MIDI começa antes do fim.

    Um arquivo MIDI não distingue duas instâncias simultâneas do mesmo pitch em
    um canal: o Note Off da primeira encerraria a segunda. Encurtar a anterior
    mantém o Note Off antes do Note On da nova e preserva a ordem temporal.
    """
    grouped: dict[int, list[_Note]] = {}
    for note in notes:
        grouped.setdefault(note.midi, []).append(note)

    resolved: list[_Note] = []
    for group in grouped.values():
        group.sort(key=lambda note: (note.start_tick, note.end_tick))
        kept: list[_Note] = []
        for note in group:
            if kept and note.start_tick < kept[-1].end_tick:
                previous = kept[-1]
                if note.start_tick <= previous.start_tick:
                    # Duas notas começam no mesmo tick: mantém a mais longa.
                    if note.end_tick > previous.end_tick:
                        kept[-1] = note
                    continue
                kept[-1] = _Note(
                    start_tick=previous.start_tick,
                    end_tick=note.start_tick,
                    midi=previous.midi,
                )
            kept.append(note)
        resolved.extend(kept)

    return resolved


def _build_events(notes: Sequence[_Note]) -> list[_Event]:
    events: list[_Event] = []
    for note in notes:
        events.append(_Event(tick=note.start_tick, is_note_on=True, midi=note.midi))
        events.append(_Event(tick=note.end_tick, is_note_on=False, midi=note.midi))

    # Note Off (False) antes de Note On (True) no mesmo tick.
    events.sort(key=lambda event: (event.tick, event.is_note_on, event.midi))
    return events


def export_notes_to_midi(
    notes: Sequence[NoteEvent],
    config: MidiExportConfig | None = None,
) -> bytes:
    """Gera um arquivo MIDI tipo 0 a partir das notas segmentadas.

    Levanta :class:`MidiExportError` para lista vazia, número MIDI fora de
    0-127, timestamps não finitos ou duração não positiva.
    """
    effective = config or MidiExportConfig()
    converted = _resolve_same_pitch_overlaps(_validate_notes(notes, effective))
    events = _build_events(converted)

    midi_file = mido.MidiFile(type=0, ticks_per_beat=effective.ticks_per_beat)
    track = mido.MidiTrack()
    midi_file.tracks.append(track)
    track.append(mido.MetaMessage("track_name", name=TRACK_NAME, time=0))
    track.append(
        mido.MetaMessage(
            "set_tempo",
            tempo=mido.bpm2tempo(effective.tempo_bpm),
            time=0,
        )
    )

    previous_tick = 0
    for event in events:
        delta = event.tick - previous_tick
        if event.is_note_on:
            track.append(
                mido.Message(
                    "note_on",
                    note=event.midi,
                    velocity=effective.velocity,
                    time=delta,
                )
            )
        else:
            track.append(
                mido.Message(
                    "note_off",
                    note=event.midi,
                    velocity=0,
                    time=delta,
                )
            )
        previous_tick = event.tick

    buffer = BytesIO()
    midi_file.save(file=buffer)
    return buffer.getvalue()


__all__ = [
    "DEFAULT_TEMPO_BPM",
    "DEFAULT_TICKS_PER_BEAT",
    "DEFAULT_VELOCITY",
    "MidiExportConfig",
    "MidiExportError",
    "export_notes_to_midi",
]
