"""Testes do motor de exportação MIDI."""

from __future__ import annotations

from dataclasses import dataclass
from io import BytesIO

import mido
import pytest

from app.audio_engine.contracts import NoteEvent
from app.audio_engine.midi_export import (
    MidiExportConfig,
    MidiExportError,
    export_notes_to_midi,
)
from app.audio_engine.notes import midi_to_frequency
from app.services.midi_export import export_analysis_midi, safe_midi_filename


def note(midi: int, start: float = 0.0, end: float = 0.5) -> NoteEvent:
    return NoteEvent.from_frequency(
        start_seconds=start,
        end_seconds=end,
        frequency_hz=midi_to_frequency(midi),
        confidence=0.8,
    )


@dataclass(frozen=True)
class FakeNote:
    """Nota mínima para exercitar a validação do exportador."""

    start_seconds: float
    end_seconds: float
    midi: int


def read_midi(data: bytes) -> tuple[mido.MidiFile, list[tuple[int, str, int, int]]]:
    midi_file = mido.MidiFile(file=BytesIO(data))
    events: list[tuple[int, str, int, int]] = []
    absolute_tick = 0
    for message in midi_file.merged_track:
        absolute_tick += message.time
        if message.type in {"note_on", "note_off"}:
            events.append((absolute_tick, message.type, message.note, message.velocity))
    return midi_file, events


def test_exports_a_single_note() -> None:
    midi_file, events = read_midi(export_notes_to_midi([note(69, 0.0, 1.0)]))

    assert midi_file.type == 0
    assert midi_file.ticks_per_beat == 480
    assert events == [
        (0, "note_on", 69, 90),
        (960, "note_off", 69, 0),
    ]


def test_exports_multiple_consecutive_notes_in_order() -> None:
    _, events = read_midi(export_notes_to_midi([note(60, 0.0, 0.5), note(62, 0.5, 1.0)]))

    assert events == [
        (0, "note_on", 60, 90),
        (480, "note_off", 60, 0),
        (480, "note_on", 62, 90),
        (960, "note_off", 62, 0),
    ]


def test_preserves_octaves_as_distinct_midi_numbers() -> None:
    _, events = read_midi(export_notes_to_midi([note(48, 0.0, 0.25), note(72, 0.25, 0.5)]))

    assert [event[2] for event in events] == [48, 48, 72, 72]


def test_keeps_simultaneous_notes() -> None:
    _, events = read_midi(export_notes_to_midi([note(60, 0.0, 0.5), note(64, 0.0, 0.5)]))

    assert events == [
        (0, "note_on", 60, 90),
        (0, "note_on", 64, 90),
        (480, "note_off", 60, 0),
        (480, "note_off", 64, 0),
    ]


def test_shortens_overlapping_same_pitch_notes_before_the_next_note_on() -> None:
    _, events = read_midi(export_notes_to_midi([note(60, 0.0, 1.0), note(60, 0.5, 1.5)]))

    assert events == [
        (0, "note_on", 60, 90),
        (480, "note_off", 60, 0),
        (480, "note_on", 60, 90),
        (1440, "note_off", 60, 0),
    ]
    assert [event[1] for event in events] == ["note_on", "note_off", "note_on", "note_off"]


def test_repeats_the_same_pitch_with_note_off_before_note_on() -> None:
    _, events = read_midi(export_notes_to_midi([note(60, 0.0, 0.5), note(60, 0.5, 1.0)]))

    assert events == [
        (0, "note_on", 60, 90),
        (480, "note_off", 60, 0),
        (480, "note_on", 60, 90),
        (960, "note_off", 60, 0),
    ]


def test_preserves_different_durations() -> None:
    _, events = read_midi(export_notes_to_midi([note(60, 0.0, 0.1), note(62, 0.1, 1.1)]))

    assert events[0][0] == 0
    assert events[1][0] == 96
    assert events[2][0] == 96
    assert events[3][0] == 1056


def test_preserves_a_start_offset_from_zero() -> None:
    _, events = read_midi(export_notes_to_midi([note(60, 2.0, 2.5)]))

    assert events == [
        (1920, "note_on", 60, 90),
        (2400, "note_off", 60, 0),
    ]


def test_converts_seconds_to_ticks_with_the_configured_resolution() -> None:
    config = MidiExportConfig(ticks_per_beat=960, tempo_bpm=60.0)
    _, events = read_midi(export_notes_to_midi([note(60, 0.25, 0.75)], config=config))

    assert config.ticks_per_second == 960
    assert events == [
        (240, "note_on", 60, 90),
        (720, "note_off", 60, 0),
    ]


def test_writes_tempo_and_track_name_metadata() -> None:
    data = export_notes_to_midi([note(60)])
    midi_file, _ = read_midi(data)
    track = midi_file.tracks[0]

    names = [message.name for message in track if message.type == "track_name"]
    tempos = [message.tempo for message in track if message.type == "set_tempo"]

    assert names == ["Vocal Analyzer"]
    assert len(tempos) == 1
    assert mido.tempo2bpm(tempos[0]) == pytest.approx(120.0)


@pytest.mark.parametrize("midi_note", [-1, 128, 200])
def test_rejects_midi_out_of_range(midi_note: int) -> None:
    with pytest.raises(MidiExportError, match="MIDI"):
        export_notes_to_midi([FakeNote(0.0, 0.5, midi_note)])


@pytest.mark.parametrize(
    ("start", "end"),
    [(0.5, 0.5), (1.0, 0.5), (0.0, 0.0)],
)
def test_rejects_zero_or_negative_duration(start: float, end: float) -> None:
    with pytest.raises(MidiExportError, match="duração"):
        export_notes_to_midi([FakeNote(start, end, 60)])


def test_rejects_negative_start() -> None:
    with pytest.raises(MidiExportError, match="início"):
        export_notes_to_midi([FakeNote(-0.1, 0.5, 60)])


def test_rejects_an_empty_list() -> None:
    with pytest.raises(MidiExportError, match="não contém notas"):
        export_notes_to_midi([])


def test_rejects_invalid_configuration() -> None:
    with pytest.raises(MidiExportError):
        MidiExportConfig(ticks_per_beat=0)
    with pytest.raises(MidiExportError):
        MidiExportConfig(tempo_bpm=0)
    with pytest.raises(MidiExportError):
        MidiExportConfig(velocity=0)


def test_generated_file_is_readable_and_round_trips() -> None:
    data = export_notes_to_midi([note(60, 0.0, 0.5), note(67, 0.5, 1.0)])
    midi_file, events = read_midi(data)

    assert len(midi_file.tracks) == 1
    assert [(event[1], event[2]) for event in events] == [
        ("note_on", 60),
        ("note_off", 60),
        ("note_on", 67),
        ("note_off", 67),
    ]


def test_service_derives_a_safe_filename() -> None:
    download = export_analysis_midi([note(60)], filename="../Minha Voz.mp3")

    assert download.filename == "Minha Voz.mid"
    assert read_midi(download.content)[1]


@pytest.mark.parametrize(
    ("source", "expected"),
    [
        (None, "vocal-analyzer.mid"),
        ("", "vocal-analyzer.mid"),
        ("  ", "vocal-analyzer.mid"),
        ("C:\\voz\\Ação Final.wav", "Acao Final.mid"),
        ("../../etc/passwd", "passwd.mid"),
        ("???", "vocal-analyzer.mid"),
        ("sem-extensao", "sem-extensao.mid"),
    ],
)
def test_safe_filename(source: str | None, expected: str) -> None:
    assert safe_midi_filename(source) == expected
