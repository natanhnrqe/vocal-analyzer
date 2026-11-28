"""Conversões puras entre frequência, MIDI e nomes de notas.

Este módulo é a base matemática da representação musical. Ele **não** faz
detecção de pitch: recebe uma frequência já estimada e descreve a nota mais
próxima, incluindo o desvio em cents.

Referências:
- A4 = 440 Hz = MIDI 69.
- MIDI 60 = C4 (dó central).
"""

from __future__ import annotations

import math
from dataclasses import dataclass

A4_FREQUENCY = 440.0
A4_MIDI = 69
SEMITONES_PER_OCTAVE = 12
CENTS_PER_SEMITONE = 100.0

NOTE_NAMES: tuple[str, ...] = (
    "C",
    "C#",
    "D",
    "D#",
    "E",
    "F",
    "F#",
    "G",
    "G#",
    "A",
    "A#",
    "B",
)


def frequency_to_midi(frequency_hz: float) -> float:
    """Converte uma frequência em Hz para MIDI contínuo.

    O valor retornado é fracionário: a parte decimal representa o desvio em
    semitons. Levanta ``ValueError`` para frequências não positivas ou não
    finitas.
    """
    if not math.isfinite(frequency_hz) or frequency_hz <= 0:
        raise ValueError("A frequência deve ser um número finito e positivo.")
    return A4_MIDI + SEMITONES_PER_OCTAVE * math.log2(frequency_hz / A4_FREQUENCY)


def midi_to_frequency(midi_note: float) -> float:
    """Converte MIDI contínuo em frequência (Hz)."""
    if not math.isfinite(midi_note):
        raise ValueError("O valor MIDI deve ser finito.")
    return A4_FREQUENCY * 2 ** ((midi_note - A4_MIDI) / SEMITONES_PER_OCTAVE)


@dataclass(frozen=True, slots=True)
class NoteDescription:
    """Descrição de uma frequência em termos musicais."""

    frequency_hz: float
    midi: int
    name: str
    octave: int
    cents: float

    @property
    def label(self) -> str:
        """Nome científico da nota, por exemplo ``A4``."""
        return f"{self.name}{self.octave}"


def describe_frequency(frequency_hz: float) -> NoteDescription:
    """Descreve a nota mais próxima de ``frequency_hz``.

    ``cents`` fica no intervalo ``[-50, 50]`` e indica o quão desafinada a
    frequência está em relação à nota temperada mais próxima.
    """
    exact_midi = frequency_to_midi(frequency_hz)
    nearest_midi = round(exact_midi)
    cents = (exact_midi - nearest_midi) * CENTS_PER_SEMITONE
    return NoteDescription(
        frequency_hz=frequency_hz,
        midi=nearest_midi,
        name=NOTE_NAMES[nearest_midi % SEMITONES_PER_OCTAVE],
        octave=nearest_midi // SEMITONES_PER_OCTAVE - 1,
        cents=cents,
    )
