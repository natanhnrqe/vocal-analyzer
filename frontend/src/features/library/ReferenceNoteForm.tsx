import { useState, type FormEvent } from 'react'
import { updateReferenceNote } from '../../services/api/references'
import type { ReferenceNote, ReferenceTrackDetail } from '../../types/reference'
import { errorMessage } from '../../utils/errors'

const fields = [
  { name: 'midi', label: 'MIDI', max: 127 },
  { name: 'start', label: 'Início (s)', max: Infinity },
  { name: 'end', label: 'Fim (s)', max: Infinity },
  { name: 'confidence', label: 'Confiança', max: 1 },
] as const

interface ReferenceNoteFormProps {
  trackId: string
  note: ReferenceNote
  onSaved: (detail: ReferenceTrackDetail) => void
  onCancel: () => void
  onSaving?: (saving: boolean) => void
}

export function ReferenceNoteForm({
  trackId,
  note,
  onSaved,
  onCancel,
  onSaving,
}: ReferenceNoteFormProps) {
  const [values, setValues] = useState({
    midi: String(note.midi),
    start: String(note.start_seconds),
    end: String(note.end_seconds),
    confidence: String(note.confidence),
  })
  const [error, setError] = useState('')
  const [saving, setSaving] = useState(false)

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (saving) return
    const parsed = fields.map(({ name }) => Number(values[name].trim().replace(',', '.')))
    const invalid = fields.find(
      ({ name, max }, i) =>
        !values[name].trim() || !Number.isFinite(parsed[i]) || parsed[i] < 0 || parsed[i] > max,
    )
    if (invalid) {
      setError(`Confira o valor de ${invalid.label}.`)
      return
    }
    const [midi, start, end, confidence] = parsed
    if (end <= start) {
      setError('O fim da nota deve ser maior que o início.')
      return
    }
    setError('')
    setSaving(true)
    onSaving?.(true)
    try {
      onSaved(
        await updateReferenceNote(trackId, note.id, {
          midi: Math.round(midi),
          start_seconds: start,
          end_seconds: end,
          confidence,
        }),
      )
    } catch (failure) {
      setError(errorMessage(failure))
    } finally {
      setSaving(false)
      onSaving?.(false)
    }
  }

  return (
    <form className="note-edit-form" onSubmit={save}>
      {fields.map(({ name, label }) => (
        <label key={name} className="field">
          <span>{label}</span>
          <input
            inputMode="decimal"
            value={values[name]}
            disabled={saving}
            onChange={(event) => setValues({ ...values, [name]: event.currentTarget.value })}
          />
        </label>
      ))}
      {error && (
        <p className="form-error" role="alert">
          {error}
        </p>
      )}
      <div className="note-edit-form__actions">
        <button type="submit" className="button button--primary" disabled={saving}>
          {saving ? 'Salvando…' : 'Salvar'}
        </button>
        <button type="button" className="button button--ghost" onClick={onCancel} disabled={saving}>
          Cancelar
        </button>
      </div>
    </form>
  )
}
