import { useState } from 'react'
import type { ReferenceNote, ReferenceTrackDetail } from '../../types/reference'
import { StudioIcon } from '../studio/StudioIcon'
import type { PlaybackExcerpt } from '../studio/sessionTiming'
import { formatStudioTime } from '../studio/studioRollCanvas'
import type { PitchReading } from './pianoRollModel'
import { sourceLabel } from './referenceFormat'
import { ReferenceNoteForm } from './ReferenceNoteForm'

interface ReferenceNoteInspectorProps {
  trackId: string
  note: ReferenceNote | null
  emptyReading: string
  reading: PitchReading | null
  time: number
  inspecting: boolean
  duration: number
  loading: boolean
  onAudition: (excerpt: PlaybackExcerpt) => void
  onUpdated: (detail: ReferenceTrackDetail) => void
}

const frequencyFormat = new Intl.NumberFormat('pt-BR', {
  minimumFractionDigits: 1,
  maximumFractionDigits: 1,
})
const durationFormat = new Intl.NumberFormat('pt-BR', { maximumFractionDigits: 3 })

function inspectTime(seconds: number) {
  const milliseconds = Math.round(seconds * 1000)
  return `${formatStudioTime(Math.floor(milliseconds / 1000))}.${String(milliseconds % 1000).padStart(3, '0')}`
}

function NoteAudition({
  note,
  duration,
  loading,
  onAudition,
}: Pick<ReferenceNoteInspectorProps, 'duration' | 'loading' | 'onAudition'> & {
  note: ReferenceNote
}) {
  const [start, setStart] = useState(Math.max(0, note.start_seconds - 0.3).toFixed(2))
  const [end, setEnd] = useState(Math.min(duration, note.end_seconds + 0.3).toFixed(2))
  const [repeat, setRepeat] = useState(false)
  const excerpt = { start: Number(start), end: Math.min(duration, Number(end)), repeat }
  const canPlay = start !== '' && end !== '' && excerpt.start >= 0 && excerpt.end > excerpt.start

  return (
    <section className="note-inspector__section" aria-label="Reprodução do trecho">
      <h3>Trecho de escuta</h3>
      <div className="note-inspector__bounds">
        <label className="field">
          <span>Início (s)</span>
          <input
            type="number"
            min={0}
            max={duration}
            step="any"
            value={start}
            onChange={(event) => setStart(event.currentTarget.value)}
          />
        </label>
        <label className="field">
          <span>Fim (s)</span>
          <input
            type="number"
            min={0}
            max={duration}
            step="any"
            value={end}
            onChange={(event) => setEnd(event.currentTarget.value)}
          />
        </label>
      </div>
      <label className="note-inspector__repeat">
        <input
          type="checkbox"
          checked={repeat}
          onChange={(event) => setRepeat(event.currentTarget.checked)}
        />{' '}
        Repetir trecho
      </label>
      <button
        className="studio-action studio-action--primary"
        type="button"
        disabled={!canPlay || loading}
        onClick={() => onAudition(excerpt)}
      >
        <StudioIcon name="play" size={15} /> Ouvir trecho
      </button>
    </section>
  )
}

export function ReferenceNoteInspector({
  trackId,
  note,
  emptyReading,
  reading,
  time,
  inspecting,
  duration,
  loading,
  onAudition,
  onUpdated,
}: ReferenceNoteInspectorProps) {
  const [editing, setEditing] = useState(false)
  const name = note ? `${note.name}${note.octave}` : null

  return (
    <aside className="note-inspector" aria-label="Inspetor de notas">
      <div className="note-inspector__header">
        <h2>Inspetor de notas</h2>
        {note ? (
          <div className="note-inspector__name">
            <strong>{name}</strong>
            <span>{sourceLabel(note.source)}</span>
          </div>
        ) : (
          <p>Selecione uma nota na grade.</p>
        )}
      </div>
      {note && (
        <div className="note-inspector__section">
          <dl className="note-inspector__values">
            <div>
              <dt>Frequência nominal</dt>
              <dd>{frequencyFormat.format(note.frequency_hz)} Hz</dd>
            </div>
            <div>
              <dt>Início</dt>
              <dd>{inspectTime(note.start_seconds)}</dd>
            </div>
            <div>
              <dt>Duração</dt>
              <dd>{durationFormat.format(note.duration_seconds)} s</dd>
            </div>
          </dl>
          {editing ? (
            <ReferenceNoteForm
              trackId={trackId}
              note={note}
              onCancel={() => setEditing(false)}
              onSaved={(updated) => {
                onUpdated(updated)
                setEditing(false)
              }}
            />
          ) : (
            <button className="studio-action" type="button" onClick={() => setEditing(true)}>
              Editar nota
            </button>
          )}
        </div>
      )}
      <section className="note-inspector__section" aria-label="Leitura da curva">
        <h3>
          {inspecting ? 'Ponto na curva' : 'Pitch no playhead'} <time>{inspectTime(time)}</time>
        </h3>
        {reading ? (
          <>
            <div className="note-inspector__measured">
              <strong>{frequencyFormat.format(reading.frequencyHz)} Hz</strong>
              <span>{reading.label}</span>
            </div>
            <p>
              {Math.round(reading.cents) > 0 ? '+' : ''}
              {Math.round(reading.cents)} cents{' '}
              {name ? `em relação a ${name}` : 'em relação à nota mais próxima'}
            </p>
          </>
        ) : (
          <p>{emptyReading}</p>
        )}
      </section>
      {note && (
        <NoteAudition
          key={`${note.id}:${note.start_seconds}:${note.end_seconds}`}
          note={note}
          duration={duration}
          loading={loading}
          onAudition={onAudition}
        />
      )}
    </aside>
  )
}
