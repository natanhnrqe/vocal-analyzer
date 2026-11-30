import type { NoteEvent } from '../../types/analysis'
import { apiDownload } from './client.ts'

const MIDI_PATH = '/analysis/midi'
const EXPORT_TIMEOUT_MS = 30_000
const FALLBACK_FILENAME = 'vocal-analyzer.mid'

export interface MidiDownload {
  blob: Blob
  filename: string
}

interface MidiNotePayload {
  start_seconds: number
  end_seconds: number
  frequency_hz: number
  midi: number
  name: string
  octave: number
  cents: number
  confidence: number
  pitch_curve_hz: number[] | null
}

function toMidiNote(note: NoteEvent): MidiNotePayload {
  return {
    start_seconds: note.startSeconds,
    end_seconds: note.endSeconds,
    frequency_hz: note.frequencyHz,
    midi: note.midi,
    name: note.name,
    octave: note.octave,
    cents: note.cents,
    confidence: note.confidence,
    pitch_curve_hz: note.pitchCurveHz,
  }
}

/**
 * Envia apenas as notas já analisadas e recebe o arquivo MIDI pronto.
 *
 * O áudio não é reenviado: a exportação parte do resultado que o usuário já
 * tem na tela.
 */
export async function requestMidiExport(
  notes: NoteEvent[],
  audioName: string | null,
): Promise<MidiDownload> {
  const download = await apiDownload(
    MIDI_PATH,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'audio/midi' },
      body: JSON.stringify({ notes: notes.map(toMidiNote), filename: audioName }),
    },
    EXPORT_TIMEOUT_MS,
  )

  return {
    blob: download.blob,
    filename: download.filename ?? FALLBACK_FILENAME,
  }
}
