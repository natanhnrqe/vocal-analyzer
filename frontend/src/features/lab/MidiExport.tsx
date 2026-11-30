import { useState } from 'react'
import { requestMidiExport } from '../../services/api/midi'
import type { NoteEvent } from '../../types/analysis'
import { canExportMidi, midiExportLabel, saveMidiBlob } from './midiExportSupport'

interface MidiExportProps {
  notes: NoteEvent[]
  audioName: string | null
}

type Status = { tone: 'positive' | 'negative'; text: string } | null

export function MidiExport({ notes, audioName }: MidiExportProps) {
  const [exporting, setExporting] = useState(false)
  const [status, setStatus] = useState<Status>(null)

  if (!canExportMidi(notes)) return null

  async function handleExport() {
    if (exporting) return
    setStatus(null)
    setExporting(true)
    try {
      const download = await requestMidiExport(notes, audioName)
      saveMidiBlob(download.blob, download.filename)
      setStatus({ tone: 'positive', text: `MIDI exportado: ${download.filename}` })
    } catch (error) {
      setStatus({
        tone: 'negative',
        text: error instanceof Error ? error.message : 'Não foi possível exportar o MIDI.',
      })
    } finally {
      setExporting(false)
    }
  }

  return (
    <div className="lab-midi-export">
      <button type="button" className="lab-button" onClick={handleExport} disabled={exporting}>
        {midiExportLabel(exporting)}
      </button>
      <p className="lab-hint">Inclui as notas detectadas sem quantização.</p>
      {status && (
        <p className={`lab-message lab-message-${status.tone}`} role="status">
          {status.text}
        </p>
      )}
    </div>
  )
}
