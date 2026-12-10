import { useState, type FormEvent } from 'react'
import {
  deleteReferenceNote,
  extractReferenceNotes,
  importReferenceMidi,
  reviewReferenceNotes,
  updateReferenceNote,
} from '../../services/api/references'
import type { ReferenceNote, ReferenceTrackDetail } from '../../types/reference'
import { errorMessage } from '../../utils/errors'
import { formatDuration, sourceLabel, validationLabel } from './referenceFormat'

interface ReferenceNotesEditorProps {
  detail: ReferenceTrackDetail
  onUpdated: (detail: ReferenceTrackDetail) => void
}

interface NoteEditState {
  id: string
  midi: string
  start: string
  end: string
  confidence: string
}

type BusyState = 'midi' | 'extract' | 'review' | 'note' | null

interface ParsedNumber {
  value: number | null
  error: string | null
}

function parseNumber(
  text: string,
  label: string,
  { min, max = Number.MAX_SAFE_INTEGER }: { min: number; max?: number },
): ParsedNumber {
  const trimmed = text.trim()
  if (!trimmed) return { value: null, error: `Informe ${label}.` }
  const value = Number(trimmed.replace(',', '.'))
  if (!Number.isFinite(value)) {
    return { value: null, error: `${label} deve ser numérico.` }
  }
  if (value < min || value > max) {
    return { value: null, error: `${label} deve estar entre ${min} e ${max}.` }
  }
  return { value, error: null }
}

export function ReferenceNotesEditor({ detail, onUpdated }: ReferenceNotesEditorProps) {
  const sequence = detail.note_sequence
  const [midiFile, setMidiFile] = useState<File | null>(null)
  const [busy, setBusy] = useState<BusyState>(null)
  const [error, setError] = useState<string | null>(null)
  const [editing, setEditing] = useState<NoteEditState | null>(null)
  const [confirmingExtract, setConfirmingExtract] = useState(false)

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

  async function extract() {
    if (busy !== null) return
    setConfirmingExtract(false)
    setError(null)
    setBusy('extract')
    try {
      onUpdated(await extractReferenceNotes(detail.id))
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

  function startEditing(note: ReferenceNote) {
    setError(null)
    setEditing({
      id: note.id,
      midi: String(note.midi),
      start: note.start_seconds.toFixed(3),
      end: note.end_seconds.toFixed(3),
      confidence: String(note.confidence),
    })
  }

  async function saveNote(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!editing || busy !== null) return

    const midi = parseNumber(editing.midi, 'a nota MIDI', { min: 0, max: 127 })
    const start = parseNumber(editing.start, 'o início', { min: 0 })
    const end = parseNumber(editing.end, 'o fim', { min: 0 })
    const confidence = parseNumber(editing.confidence, 'a confiança', { min: 0, max: 1 })
    const validation = midi.error ?? start.error ?? end.error ?? confidence.error ?? null
    if (validation) {
      setError(validation)
      return
    }
    if (
      midi.value === null ||
      start.value === null ||
      end.value === null ||
      confidence.value === null
    ) {
      setError('Preencha todos os campos da nota.')
      return
    }
    if (end.value <= start.value) {
      setError('O fim da nota deve ser maior que o início.')
      return
    }

    setError(null)
    setBusy('note')
    try {
      onUpdated(
        await updateReferenceNote(detail.id, editing.id, {
          midi: Math.round(midi.value),
          start_seconds: start.value,
          end_seconds: end.value,
          confidence: confidence.value,
        }),
      )
      setEditing(null)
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
      if (editing?.id === noteId) setEditing(null)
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

        <button
          type="button"
          className="button"
          onClick={() => setConfirmingExtract(true)}
          disabled={disabled}
        >
          {busy === 'extract' ? 'Extraindo…' : 'Extrair melodia do áudio'}
        </button>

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

      {confirmingExtract && (
        <div className="note-confirm" role="alertdialog" aria-labelledby="extract-title">
          <p id="extract-title">
            Extrair a melodia do áudio armazenado? A análise usa pYIN e pode levar alguns minutos em
            músicas longas. As notas atuais serão substituídas.
          </p>
          <div className="note-confirm__actions">
            <button type="button" className="button button--primary" onClick={extract}>
              Iniciar extração
            </button>
            <button
              type="button"
              className="button button--ghost"
              onClick={() => setConfirmingExtract(false)}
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
                    editing?.id === note.id ? (
                      <tr key={note.id} className="note-table__editing">
                        <td colSpan={7}>
                          <form className="note-edit-form" onSubmit={saveNote}>
                            <label className="field">
                              <span>MIDI</span>
                              <input
                                type="number"
                                min={0}
                                max={127}
                                value={editing.midi}
                                onChange={(event) =>
                                  setEditing({ ...editing, midi: event.currentTarget.value })
                                }
                                disabled={disabled}
                              />
                            </label>
                            <label className="field">
                              <span>Início (s)</span>
                              <input
                                type="text"
                                inputMode="decimal"
                                value={editing.start}
                                onChange={(event) =>
                                  setEditing({ ...editing, start: event.currentTarget.value })
                                }
                                disabled={disabled}
                              />
                            </label>
                            <label className="field">
                              <span>Fim (s)</span>
                              <input
                                type="text"
                                inputMode="decimal"
                                value={editing.end}
                                onChange={(event) =>
                                  setEditing({ ...editing, end: event.currentTarget.value })
                                }
                                disabled={disabled}
                              />
                            </label>
                            <label className="field">
                              <span>Confiança</span>
                              <input
                                type="text"
                                inputMode="decimal"
                                value={editing.confidence}
                                onChange={(event) =>
                                  setEditing({ ...editing, confidence: event.currentTarget.value })
                                }
                                disabled={disabled}
                              />
                            </label>
                            <div className="note-edit-form__actions">
                              <button
                                type="submit"
                                className="button button--primary"
                                disabled={disabled}
                              >
                                Salvar
                              </button>
                              <button
                                type="button"
                                className="button button--ghost"
                                onClick={() => setEditing(null)}
                                disabled={disabled}
                              >
                                Cancelar
                              </button>
                            </div>
                          </form>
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
                              onClick={() => startEditing(note)}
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
