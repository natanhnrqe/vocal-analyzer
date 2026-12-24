import { useEffect, useRef, useState, type FormEvent } from 'react'
import { isApiAbort } from '../../services/api/client'
import type { ReferenceImportInput } from '../../types/reference'
import { errorMessage } from '../../utils/errors'
import { formatElapsedSeconds } from './processingState'
import { parseBpmInput, titleFromFilename, validateTitle } from './referenceFormat'

interface ReferenceImportFormProps {
  onCreate: (input: ReferenceImportInput, options?: { signal?: AbortSignal }) => Promise<void>
  onCancel: () => void
}

export function ReferenceImportForm({ onCreate, onCancel }: ReferenceImportFormProps) {
  const [file, setFile] = useState<File | null>(null)
  const [title, setTitle] = useState('')
  const [titleTouched, setTitleTouched] = useState(false)
  const [artist, setArtist] = useState('')
  const [bpmText, setBpmText] = useState('')
  const [keySignature, setKeySignature] = useState('')
  const [timeSignature, setTimeSignature] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [submitting, setSubmitting] = useState(false)
  const [uploadStartedAt, setUploadStartedAt] = useState<number | null>(null)
  const [now, setNow] = useState(() => Date.now())
  const controllerRef = useRef<AbortController | null>(null)
  const mountedRef = useRef(true)

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
      controllerRef.current?.abort()
      controllerRef.current = null
    }
  }, [])

  useEffect(() => {
    if (!submitting) return
    const timer = window.setInterval(() => setNow(Date.now()), 1000)
    return () => window.clearInterval(timer)
  }, [submitting])

  function chooseFile(next: File | null) {
    setFile(next)
    if (next && !titleTouched) {
      setTitle(titleFromFilename(next.name))
    }
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (submitting) return

    if (!file) {
      setError('Selecione um arquivo de áudio.')
      return
    }
    const titleError = validateTitle(title)
    if (titleError) {
      setError(titleError)
      return
    }
    const bpm = parseBpmInput(bpmText)
    if (bpm.error) {
      setError(bpm.error)
      return
    }

    setError(null)
    const controller = new AbortController()
    controllerRef.current = controller
    const startedAt = Date.now()
    setUploadStartedAt(startedAt)
    setNow(startedAt)
    setSubmitting(true)
    try {
      await onCreate(
        {
          audio: file,
          title: title.trim(),
          artist: artist.trim() || undefined,
          bpm: bpm.value,
          keySignature: keySignature.trim() || undefined,
          timeSignature: timeSignature.trim() || undefined,
        },
        { signal: controller.signal },
      )
    } catch (failure) {
      if (mountedRef.current && controllerRef.current === controller) {
        setError(isApiAbort(failure) ? 'Envio cancelado.' : errorMessage(failure))
      }
    } finally {
      if (controllerRef.current === controller) {
        controllerRef.current = null
        if (mountedRef.current) {
          setSubmitting(false)
          setUploadStartedAt(null)
        }
      }
    }
  }

  function cancelImport() {
    controllerRef.current?.abort()
    controllerRef.current = null
    onCancel()
  }

  const uploadElapsed =
    uploadStartedAt === null ? 0 : Math.max(0, Math.floor((now - uploadStartedAt) / 1000))

  return (
    <form className="import-form" onSubmit={submit} aria-labelledby="import-title">
      <div className="import-form__header">
        <div>
          <h2 id="import-title">Importar música de referência</h2>
          <p>
            O arquivo é copiado para a biblioteca local. Formatos aceitos: WAV, MP3, FLAC, OGG, M4A
            e AAC.
          </p>
        </div>
        <button type="button" className="button button--ghost" onClick={cancelImport}>
          {submitting ? 'Cancelar envio' : 'Cancelar'}
        </button>
      </div>

      <div className="import-form__grid">
        <label className="field field--wide">
          <span>Arquivo de áudio</span>
          <input
            type="file"
            accept=".wav,.mp3,.flac,.ogg,.m4a,.aac,audio/*"
            onChange={(event) => chooseFile(event.currentTarget.files?.[0] ?? null)}
            disabled={submitting}
            required
          />
          {file && <small>{file.name}</small>}
        </label>

        <label className="field">
          <span>Título</span>
          <input
            type="text"
            value={title}
            maxLength={200}
            onChange={(event) => {
              setTitle(event.currentTarget.value)
              setTitleTouched(true)
            }}
            disabled={submitting}
            required
          />
        </label>

        <label className="field">
          <span>Artista</span>
          <input
            type="text"
            value={artist}
            maxLength={200}
            onChange={(event) => setArtist(event.currentTarget.value)}
            disabled={submitting}
            placeholder="Opcional"
          />
        </label>

        <label className="field">
          <span>BPM</span>
          <input
            type="text"
            inputMode="decimal"
            value={bpmText}
            onChange={(event) => setBpmText(event.currentTarget.value)}
            disabled={submitting}
            placeholder="Opcional"
          />
        </label>

        <label className="field">
          <span>Tonalidade</span>
          <input
            type="text"
            value={keySignature}
            maxLength={32}
            onChange={(event) => setKeySignature(event.currentTarget.value)}
            disabled={submitting}
            placeholder="Ex.: C, Am"
          />
        </label>

        <label className="field">
          <span>Compasso</span>
          <input
            type="text"
            value={timeSignature}
            maxLength={16}
            onChange={(event) => setTimeSignature(event.currentTarget.value)}
            disabled={submitting}
            placeholder="Ex.: 4/4"
          />
        </label>
      </div>

      {submitting && (
        <p className="import-form__status" role="status" aria-live="polite">
          Enviando áudio para a biblioteca…{' '}
          {uploadElapsed > 0 && `(${formatElapsedSeconds(uploadElapsed)})`}
        </p>
      )}

      {error && (
        <p className="form-error" role="alert">
          {error}
        </p>
      )}

      <div className="import-form__actions">
        <button type="submit" className="button button--primary" disabled={submitting}>
          {submitting ? 'Importando…' : 'Adicionar à biblioteca'}
        </button>
        <span className="import-form__hint">
          Depois de importar, prepare a voz guia e ative o microfone para cantar junto.
        </span>
      </div>
    </form>
  )
}
