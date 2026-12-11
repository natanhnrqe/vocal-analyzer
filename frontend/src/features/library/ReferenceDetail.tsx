import { useEffect, useState, type FormEvent } from 'react'
import { StatusBadge } from '../../components/StatusBadge'
import {
  deleteReference,
  getReferencePitchTrajectory,
  referenceAudioUrl,
  updateReference,
} from '../../services/api/references'
import type { ReferenceMetadataPatch, ReferenceTrackDetail } from '../../types/reference'
import { errorMessage } from '../../utils/errors'
import { ReferenceComparison } from './ReferenceComparison'
import { ReferenceNotesEditor } from './ReferenceNotesEditor'
import { ReferencePianoRoll } from './ReferencePianoRoll'
import { sourceTone, type PianoRollNote, type PianoRollPitchSample } from './pianoRollModel'
import {
  formatBpm,
  formatChannels,
  formatDateTime,
  formatDuration,
  formatFileSize,
  parseBpmInput,
  sourceLabel,
  statusLabel,
  statusTone,
  validateTitle,
} from './referenceFormat'

interface ReferenceDetailProps {
  detail: ReferenceTrackDetail
  onUpdated: (detail: ReferenceTrackDetail) => void
  onDeleted: () => void
}

export function ReferenceDetail({ detail, onUpdated, onDeleted }: ReferenceDetailProps) {
  const [editing, setEditing] = useState(false)
  const [title, setTitle] = useState(detail.title)
  const [artist, setArtist] = useState(detail.artist ?? '')
  const [bpmText, setBpmText] = useState(detail.bpm === null ? '' : String(detail.bpm))
  const [keySignature, setKeySignature] = useState(detail.key_signature ?? '')
  const [timeSignature, setTimeSignature] = useState(detail.time_signature ?? '')
  const [error, setError] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const [confirmingDelete, setConfirmingDelete] = useState(false)
  const [deleting, setDeleting] = useState(false)
  const [loadedTrajectory, setLoadedTrajectory] = useState<{
    key: string
    samples: PianoRollPitchSample[]
  } | null>(null)
  const trajectoryKey = detail.note_sequence
    ? `${detail.id}:${detail.note_sequence.created_at}`
    : null

  useEffect(() => {
    if (trajectoryKey === null) return

    let active = true
    getReferencePitchTrajectory(detail.id)
      .then((payload) => {
        if (!active) return
        setLoadedTrajectory({
          key: trajectoryKey,
          samples:
            payload === null
              ? []
              : payload.samples.map((sample) => ({
                  timeSeconds: sample.time_seconds,
                  frequencyHz: sample.frequency_hz,
                  confidence: sample.confidence,
                })),
        })
      })
      .catch(() => {
        if (active) setLoadedTrajectory({ key: trajectoryKey, samples: [] })
      })

    return () => {
      active = false
    }
  }, [detail.id, trajectoryKey])

  const trajectory =
    trajectoryKey !== null && loadedTrajectory?.key === trajectoryKey
      ? loadedTrajectory.samples
      : []

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (saving) return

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

    const patch: ReferenceMetadataPatch = {
      title: title.trim(),
      artist: artist.trim() || null,
      bpm: bpm.value,
      key_signature: keySignature.trim() || null,
      time_signature: timeSignature.trim() || null,
    }

    setError(null)
    setSaving(true)
    try {
      onUpdated(await updateReference(detail.id, patch))
      setEditing(false)
    } catch (failure) {
      setError(errorMessage(failure))
    } finally {
      setSaving(false)
    }
  }

  async function remove() {
    if (deleting) return
    setError(null)
    setDeleting(true)
    try {
      await deleteReference(detail.id)
      onDeleted()
    } catch (failure) {
      setError(errorMessage(failure))
      setDeleting(false)
    }
  }

  const notes = detail.note_sequence?.notes ?? []
  const rollNotes: PianoRollNote[] = notes.map((note) => ({
    id: note.id,
    midi: note.midi,
    startSeconds: note.start_seconds,
    endSeconds: note.end_seconds,
    tone: sourceTone(note.source),
  }))
  const sources = [...new Set(notes.map((note) => note.source))]

  return (
    <article className="reference-detail">
      <header className="reference-detail__header">
        <div>
          <p className="reference-detail__eyebrow">Música de referência</p>
          <h2>{detail.title}</h2>
          <p className="reference-detail__artist">{detail.artist || 'Artista não informado'}</p>
        </div>
        <StatusBadge
          tone={statusTone(detail.processing_status)}
          label={statusLabel(detail.processing_status)}
        />
      </header>

      {editing ? (
        <form className="edit-form" onSubmit={save} aria-label="Editar metadados">
          <div className="edit-form__grid">
            <label className="field field--wide">
              <span>Título</span>
              <input
                type="text"
                value={title}
                maxLength={200}
                onChange={(event) => setTitle(event.currentTarget.value)}
                disabled={saving}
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
                disabled={saving}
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
                disabled={saving}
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
                disabled={saving}
                placeholder="Opcional"
              />
            </label>
            <label className="field">
              <span>Compasso</span>
              <input
                type="text"
                value={timeSignature}
                maxLength={16}
                onChange={(event) => setTimeSignature(event.currentTarget.value)}
                disabled={saving}
                placeholder="Opcional"
              />
            </label>
          </div>
          <div className="edit-form__actions">
            <button type="submit" className="button button--primary" disabled={saving}>
              {saving ? 'Salvando…' : 'Salvar metadados'}
            </button>
            <button
              type="button"
              className="button button--ghost"
              onClick={() => setEditing(false)}
              disabled={saving}
            >
              Cancelar
            </button>
          </div>
        </form>
      ) : (
        <div className="reference-detail__toolbar">
          <button type="button" className="button" onClick={() => setEditing(true)}>
            Editar metadados
          </button>
          {!confirmingDelete && (
            <button
              type="button"
              className="button button--danger"
              onClick={() => setConfirmingDelete(true)}
            >
              Excluir referência
            </button>
          )}
        </div>
      )}

      {confirmingDelete && (
        <div className="danger-confirm" role="alertdialog" aria-labelledby="delete-title">
          <p id="delete-title">
            Excluir <strong>{detail.title}</strong> e o áudio armazenado? Esta ação não pode ser
            desfeita.
          </p>
          <div className="danger-confirm__actions">
            <button
              type="button"
              className="button button--danger"
              onClick={remove}
              disabled={deleting}
            >
              {deleting ? 'Excluindo…' : 'Confirmar exclusão'}
            </button>
            <button
              type="button"
              className="button button--ghost"
              onClick={() => setConfirmingDelete(false)}
              disabled={deleting}
            >
              Cancelar
            </button>
          </div>
        </div>
      )}

      {error && (
        <p className="form-error" role="alert">
          {error}
        </p>
      )}

      <section className="detail-section" aria-labelledby="metadata-title">
        <h3 id="metadata-title">Informações musicais</h3>
        <dl className="metadata-grid">
          <div>
            <dt>Duração</dt>
            <dd>{formatDuration(detail.duration_seconds)}</dd>
          </div>
          <div>
            <dt>BPM</dt>
            <dd>{formatBpm(detail.bpm)}</dd>
          </div>
          <div>
            <dt>Tonalidade</dt>
            <dd>{detail.key_signature || '—'}</dd>
          </div>
          <div>
            <dt>Compasso</dt>
            <dd>{detail.time_signature || '—'}</dd>
          </div>
          <div>
            <dt>Origem</dt>
            <dd>{sourceLabel(detail.data_source)}</dd>
          </div>
          <div>
            <dt>Esquema</dt>
            <dd>v{detail.schema_version}</dd>
          </div>
          <div>
            <dt>Importada em</dt>
            <dd>{formatDateTime(detail.created_at)}</dd>
          </div>
          <div>
            <dt>Atualizada em</dt>
            <dd>{formatDateTime(detail.updated_at)}</dd>
          </div>
        </dl>
      </section>

      <section className="detail-section" aria-labelledby="audio-title">
        <h3 id="audio-title">Arquivo de áudio</h3>
        <dl className="metadata-grid">
          <div className="metadata-grid__wide">
            <dt>Nome original</dt>
            <dd>{detail.audio.original_name}</dd>
          </div>
          <div>
            <dt>Formato</dt>
            <dd>{detail.audio.format}</dd>
          </div>
          <div>
            <dt>Taxa de amostragem</dt>
            <dd>{detail.audio.sample_rate_hz.toLocaleString('pt-BR')} Hz</dd>
          </div>
          <div>
            <dt>Canais</dt>
            <dd>{formatChannels(detail.audio.channels)}</dd>
          </div>
          <div>
            <dt>Tamanho</dt>
            <dd>{formatFileSize(detail.audio.size_bytes)}</dd>
          </div>
        </dl>
        <ReferencePianoRoll
          key={detail.id}
          notes={rollNotes}
          trajectory={trajectory}
          durationSeconds={detail.duration_seconds}
          audioSrc={referenceAudioUrl(detail.id)}
          emptyMessage="Esta referência ainda não possui notas. Importe um MIDI ou extraia a melodia para vê-las aqui."
        />
        {sources.length > 0 && (
          <ul className="piano-roll-legend" aria-label="Cores por origem das notas">
            {sources.map((source) => (
              <li key={source}>
                <span
                  className={`piano-roll-legend__swatch piano-roll-legend__swatch--${source}`}
                  aria-hidden="true"
                />
                {sourceLabel(source)}
              </li>
            ))}
          </ul>
        )}
      </section>

      <ReferenceNotesEditor detail={detail} onUpdated={onUpdated} />
      <ReferenceComparison detail={detail} />
    </article>
  )
}
