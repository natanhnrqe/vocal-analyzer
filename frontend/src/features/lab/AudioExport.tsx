import { useState } from 'react'
import type { LabAudio } from '../../audio/wav'
import {
  audioExportFilename,
  audioExportLabel,
  audioExportStatus,
  canExportAudio,
  saveAudioBlob,
  type AudioExportFeedback,
} from './audioExportSupport'

interface AudioExportProps {
  audio: LabAudio
  busy: boolean
}

export function AudioExport({ audio, busy }: AudioExportProps) {
  const [feedback, setFeedback] = useState<AudioExportFeedback | null>(null)
  // A confirmação pertence ao áudio que estava carregado quando o download ocorreu.
  const status = audioExportStatus(feedback, audio)

  if (!canExportAudio(audio)) return null

  function handleDownload() {
    if (busy) return
    try {
      const filename = audioExportFilename(audio)
      saveAudioBlob(audio.blob, filename)
      setFeedback({
        audio,
        status: { tone: 'positive', text: `Áudio baixado: ${filename}` },
      })
    } catch (error) {
      setFeedback({
        audio,
        status: {
          tone: 'negative',
          text: error instanceof Error ? error.message : 'Não foi possível baixar o áudio.',
        },
      })
    }
  }

  return (
    <div className="lab-audio-export">
      <button type="button" className="lab-button" onClick={handleDownload} disabled={busy}>
        {audioExportLabel(audio)}
      </button>
      <p className="lab-hint">
        Arquivo original em {audio.format}, sem conversão, filtros ou normalização.
      </p>
      {status && (
        <p className={`lab-message lab-message-${status.tone}`} role="status">
          {status.text}
        </p>
      )}
    </div>
  )
}
