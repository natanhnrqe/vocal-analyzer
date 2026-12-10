"""Testes da leitura de arquivos MIDI."""

from __future__ import annotations

from io import BytesIO

import mido
import pytest

from app.audio_engine.midi_import import MidiImportError, import_midi


def build_midi(messages: list[mido.Message | mido.MetaMessage]) -> bytes:
    midi = mido.MidiFile(type=0, ticks_per_beat=480)
    track = mido.MidiTrack()
    midi.tracks.append(track)
    for message in messages:
        track.append(message)
    buffer = BytesIO()
    midi.save(file=buffer)
    return buffer.getvalue()


def test_reads_notes_metadata_and_preserves_simultaneous_notes() -> None:
    data = build_midi(
        [
            mido.MetaMessage("set_tempo", tempo=mido.bpm2tempo(120), time=0),
            mido.MetaMessage("time_signature", numerator=3, denominator=4, time=0),
            mido.MetaMessage("key_signature", key="Am", time=0),
            mido.Message("note_on", note=60, velocity=90, time=0),
            mido.Message("note_on", note=64, velocity=90, time=0),
            mido.Message("note_off", note=60, velocity=0, time=480),
            mido.Message("note_off", note=64, velocity=0, time=480),
        ]
    )

    imported = import_midi(data)

    assert imported.bpm == pytest.approx(120.0)
    assert imported.time_signature == "3/4"
    assert imported.key_signature == "Am"
    assert [(note.midi, note.start_seconds) for note in imported.notes] == [(60, 0.0), (64, 0.0)]
    assert imported.notes[0].end_seconds == pytest.approx(0.5)
    assert imported.notes[1].end_seconds == pytest.approx(1.0)
    assert all(note.voice == 0 for note in imported.notes)


def test_tempo_changes_are_respected() -> None:
    data = build_midi(
        [
            mido.MetaMessage("set_tempo", tempo=mido.bpm2tempo(120), time=0),
            mido.Message("note_on", note=60, velocity=90, time=0),
            mido.MetaMessage("set_tempo", tempo=mido.bpm2tempo(60), time=480),
            mido.Message("note_off", note=60, velocity=0, time=480),
        ]
    )

    imported = import_midi(data)

    assert imported.notes[0].start_seconds == pytest.approx(0.0)
    assert imported.notes[0].end_seconds == pytest.approx(1.5)


def test_note_on_with_zero_velocity_closes_the_note() -> None:
    data = build_midi(
        [
            mido.Message("note_on", note=67, velocity=80, time=0),
            mido.Message("note_on", note=67, velocity=0, time=480),
        ]
    )

    imported = import_midi(data)

    assert len(imported.notes) == 1
    assert imported.notes[0].end_seconds == pytest.approx(0.5)


def test_repeated_pitch_events_are_preserved() -> None:
    data = build_midi(
        [
            mido.Message("note_on", note=60, velocity=80, time=0),
            mido.Message("note_off", note=60, velocity=0, time=240),
            mido.Message("note_on", note=60, velocity=80, time=0),
            mido.Message("note_off", note=60, velocity=0, time=240),
        ]
    )

    imported = import_midi(data)

    assert [note.midi for note in imported.notes] == [60, 60]
    assert imported.notes[0].start_seconds == pytest.approx(0.0)
    assert imported.notes[1].start_seconds == pytest.approx(0.25)


def test_percussion_channel_is_ignored() -> None:
    data = build_midi(
        [
            mido.Message("note_on", note=36, velocity=100, channel=9, time=0),
            mido.Message("note_on", note=60, velocity=90, channel=2, time=0),
            mido.Message("note_off", note=60, velocity=0, channel=2, time=480),
            mido.Message("note_off", note=36, velocity=0, channel=9, time=0),
        ]
    )

    imported = import_midi(data)

    assert len(imported.notes) == 1
    assert imported.notes[0].midi == 60
    assert imported.notes[0].voice == 2


def test_unclosed_note_ends_at_last_observed_time() -> None:
    data = build_midi(
        [
            mido.Message("note_on", note=60, velocity=90, time=0),
            mido.Message("note_on", note=64, velocity=90, time=480),
        ]
    )

    imported = import_midi(data)

    assert len(imported.notes) == 1
    assert imported.notes[0].midi == 60
    assert imported.notes[0].end_seconds == pytest.approx(0.5)


@pytest.mark.parametrize("data", [b"", b"not a midi file", b"MThd"])
def test_rejects_invalid_content(data: bytes) -> None:
    with pytest.raises(MidiImportError):
        import_midi(data)


def test_rejects_midi_without_notes() -> None:
    data = build_midi([mido.MetaMessage("set_tempo", tempo=mido.bpm2tempo(90), time=0)])

    with pytest.raises(MidiImportError, match="não contém notas"):
        import_midi(data)


def test_rejects_file_above_size_limit() -> None:
    with pytest.raises(MidiImportError, match="limite"):
        import_midi(b"x" * (2 * 1024 * 1024 + 1))
