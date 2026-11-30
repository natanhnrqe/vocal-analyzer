import { useEffect, useRef } from 'react'
import { AUDIO_ACCEPT, type AudioLimits, type LabAudio } from '../../audio/wav'
import type { useMicrophone } from '../../hooks/useMicrophone'
import { AudioExport } from './AudioExport'
import { formatNumber } from './format'

interface AudioPanelProps {
  audio: LabAudio | null
  limits: AudioLimits | null
  microphone: ReturnType<typeof useMicrophone>
  busy: boolean
  onRecord: () => void
  onImport: (file: File) => void
  onDiscard: () => void
}

function AudioPreview({ audio }: { audio: LabAudio }) {
  const player = useRef<HTMLAudioElement>(null)

  useEffect(() => {
    const element = player.current
    if (!element) return
    const url = URL.createObjectURL(audio.blob)
    element.src = url
    return () => {
      element.removeAttribute('src')
      element.load()
      URL.revokeObjectURL(url)
    }
  }, [audio])

  return (
    <div className="lab-audio-preview">
      <div className="lab-audio-details">
        <strong>{audio.name}</strong>
        <span>
          {audio.format} · {formatNumber(audio.durationSeconds)} s
        </span>
      </div>
      <audio ref={player} controls preload="metadata" aria-label="Reproduzir áudio" />
    </div>
  )
}

export function AudioPanel({
  audio,
  limits,
  microphone,
  busy,
  onRecord,
  onImport,
  onDiscard,
}: AudioPanelProps) {
  const filePicker = useRef<HTMLInputElement>(null)
  const recording = microphone.state === 'recording'
  const available = Boolean(limits) && !busy

  return (
    <section className="lab-panel" aria-labelledby="audio-title">
      <div className="lab-panel-heading">
        <h2 id="audio-title">Áudio</h2>
        {recording && limits && (
          <span className="lab-recording-time" aria-label="Duração da gravação">
            <span aria-hidden="true" />
            {formatNumber(Math.min(microphone.elapsedSeconds, limits.maxSeconds))} s
          </span>
        )}
      </div>
      <div className="lab-audio-actions">
        {recording ? (
          <button type="button" className="lab-button lab-button-stop" onClick={microphone.stop}>
            Parar gravação
          </button>
        ) : (
          <button type="button" className="lab-button" disabled={!available} onClick={onRecord}>
            {audio ? 'Nova gravação' : 'Gravar voz'}
          </button>
        )}
        <button
          type="button"
          className="lab-button"
          disabled={!available}
          onClick={() => filePicker.current?.click()}
        >
          Importar áudio
        </button>
        <input
          ref={filePicker}
          type="file"
          accept={AUDIO_ACCEPT}
          aria-label="Selecionar arquivo de áudio"
          disabled={!available}
          onChange={(event) => {
            const file = event.currentTarget.files?.[0]
            event.currentTarget.value = ''
            if (file) onImport(file)
          }}
          hidden
        />
      </div>
      {audio && microphone.state === 'idle' && (
        <>
          <AudioPreview audio={audio} />
          <AudioExport audio={audio} busy={busy} />
          <button className="lab-link" type="button" onClick={onDiscard} disabled={busy}>
            Descartar áudio
          </button>
        </>
      )}
      {limits && (
        <p className="lab-hint">
          WAV, MP3, FLAC, OGG ou M4A/AAC · mono ou estéreo · Até {limits.maxSeconds} s e{' '}
          {limits.maxBytes / 1024 ** 2} MiB
        </p>
      )}
    </section>
  )
}
