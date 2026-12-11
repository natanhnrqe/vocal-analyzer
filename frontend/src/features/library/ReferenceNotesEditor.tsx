import { useState, type FormEvent } from 'react'
import {
  deleteReferenceNote,
  importReferenceMidi,
  reviewReferenceNotes,
} from '../../services/api/references'
import type { ReferenceTrackDetail } from '../../types/reference'
import { errorMessage } from '../../utils/errors'
import { formatDuration, sourceLabel, validationLabel } from './referenceFormat'
import { ReferenceNoteForm } from './ReferenceNoteForm'

interface ReferenceNotesEditorProps {
  detail: ReferenceTrackDetail
  onUpdated: (detail: ReferenceTrackDetail) => void
}

type BusyState = 'midi' | 'review' | 'note' | null

export function ReferenceNotesEditor({ detail, onUpdated }: ReferenceNotesEditorProps) {
  const sequence = detail.note_sequence
  const [midiFile, setMidiFile] = useState<File | null>(null)
  const [busy, setBusy] = useState<BusyState>(null)
  const [error, setError] = useState<string | null>(null)
  const [editing, setEditing] = useState<string | null>(null)

  async function importMidi(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!midiFile || busy !== null) return
    setError(null)
    setBusy('midi')
    try {
      onUpdated(await importReferenceMidi(detail.id, midiFile))
      setMidiFile(null)
    } catch (failure) {
      setError(errorMessage(failure))
    } finally {
      setBusy(null)
    }
  }

  async function review() {
    if (busy !== null) return
    setError(null)
    setBusy('review')
    try {
      onUpdated(await reviewReferenceNotes(detail.id))
    } catch (failure) {
      setError(errorMessage(failure))
    } finally {
      setBusy(null)
    }
  }

  async function removeNote(noteId: string) {
    if (busy !== null) return
    setError(null)
    setBusy('note')
    try {
      onUpdated(await deleteReferenceNote(detail.id, noteId))
      if (editing === noteId) setEditing(null)
    } catch (failure) {
      setError(errorMessage(failure))
    } finally {
      setBusy(null)
    }
  }

  const disabled = busy !== null
  const reviewed = sequence?.validation_state === 'reviewed'

  return (
    <section className="detail-section" aria-labelledby="notes-title">
      <div className="detail-section__header">
        <h3 id="notes-title">Sequência de notas esperadas</h3>
        <span className="detail-section__tag">
          {sequence
            ? `${sequence.notes.length} ${sequence.notes.length === 1 ? 'nota' : 'notas'}`
            : 'Ainda não definida'}
        </span>
      </div>

      <div className="notes-toolbar">
        <form className="notes-toolbar__group" onSubmit={importMidi}>
          <input
            type="file"
            accept=".mid,.midi,audio/midi,audio/x-midi"
            onChange={(event) => setMidiFile(event.currentTarget.files?.[0] ?? null)}
            disabled={disabled}
            aria-label="Arquivo MIDI com as notas esperadas"
          />
          <button type="submit" className="button" disabled={disabled || !midiFile}>
            {busy === 'midi' ? 'Importando…' : 'Importar MIDI'}
          </button>
        </form>

        {sequence && sequence.notes.length > 0 && (
          <button
            type="button"
            className="button button--primary"
            onClick={review}
            disabled={disabled || reviewed}
          >
            {busy === 'review' ? 'Salvando…' : reviewed ? 'Revisada' : 'Marcar como revisada'}
          </button>
        )}
      </div>

      {error && (
        <p className="form-error" role="alert">
          {error}
        </p>
      )}

      {sequence ? (
        <>
          <dl className="metadata-grid">
            <div>
              <dt>Origem</dt>
              <dd>{sourceLabel(sequence.source)}</dd>
            </div>
            <div>
              <dt>Método</dt>
              <dd>{sequence.extraction_method || '—'}</dd>
            </div>
            <div>
              <dt>Validação</dt>
              <dd>{validationLabel(sequence.validation_state)}</dd>
            </div>
            <div>
              <dt>Duração</dt>
              <dd>{formatDuration(sequence.duration_seconds)}</dd>
            </div>
          </dl>

          {sequence.notes.length > 0 && (
            <div className="note-table__scroll">
              <table className="note-table">
                <thead>
                  <tr>
                    <th scope="col">Nota</th>
                    <th scope="col">Início</th>
                    <th scope="col">Fim</th>
                    <th scope="col">Voz</th>
                    <th scope="col">Confiança</th>
                    <th scope="col">Origem</th>
                    <th scope="col">Ações</th>
                  </tr>
                </thead>
                <tbody>
                  {sequence.notes.map((note) =>
                    editing === note.id ? (
                      <tr key={note.id} className="note-table__editing">
                        <td colSpan={7}>
                          <ReferenceNoteForm
                            trackId={detail.id}
                            note={note}
                            onCancel={() => setEditing(null)}
                            onSaving={(saving) => setBusy(saving ? 'note' : null)}
                            onSaved={(updated) => {
                              onUpdated(updated)
                              setEditing(null)
                            }}
                          />
                        </td>
                      </tr>
                    ) : (
                      <tr key={note.id}>
                        <td>
                          {note.name}
                          {note.octave}
                        </td>
                        <td>{note.start_seconds.toFixed(3)} s</td>
                        <td>{note.end_seconds.toFixed(3)} s</td>
                        <td>{note.voice}</td>
                        <td>{note.confidence.toFixed(2)}</td>
                        <td>{sourceLabel(note.source)}</td>
                        <td>
                          <div className="note-table__actions">
                            <button
                              type="button"
                              className="button button--ghost button--small"
                              onClick={() => setEditing(note.id)}
                              disabled={disabled}
                            >
                              Editar
                            </button>
                            <button
                              type="button"
                              className="button button--danger button--small"
                              onClick={() => removeNote(note.id)}
                              disabled={disabled}
                            >
                              Remover
                            </button>
                          </div>
                        </td>
                      </tr>
                    ),
                  )}
                </tbody>
              </table>
            </div>
          )}
        </>
      ) : (
        <p className="detail-section__empty">
          A sequência ainda não foi definida. Importe um arquivo MIDI ou extraia a melodia do áudio.
          Depois, edite as notas e marque a sequência como revisada antes de usá-la no treino.
        </p>
      )}
    </section>
  )
}
