import { StatusBadge } from '../../components/StatusBadge'
import type { ReferenceTrackSummary } from '../../types/reference'
import {
  formatDuration,
  sourceLabel,
  statusLabel,
  statusTone,
} from './referenceFormat'

interface ReferenceListProps {
  tracks: ReferenceTrackSummary[]
  selectedId: string | null
  onSelect: (id: string) => void
}

export function ReferenceList({ tracks, selectedId, onSelect }: ReferenceListProps) {
  if (tracks.length === 0) {
    return (
      <p className="library-empty">
        Nenhuma música de referência ainda. Importe um áudio para começar a biblioteca.
      </p>
    )
  }

  return (
    <ul className="reference-list">
      {tracks.map((track) => {
        const selected = track.id === selectedId
        return (
          <li key={track.id}>
            <button
              type="button"
              className="reference-list__item"
              aria-current={selected ? 'true' : undefined}
              onClick={() => onSelect(track.id)}
            >
              <span className="reference-list__top">
                <span className="reference-list__title">{track.title}</span>
                <StatusBadge
                  tone={statusTone(track.processing_status)}
                  label={statusLabel(track.processing_status)}
                />
              </span>
              <span className="reference-list__meta">
                {track.artist || 'Artista não informado'} · {formatDuration(track.duration_seconds)} ·{' '}
                {sourceLabel(track.data_source)}
              </span>
              <span className="reference-list__file">{track.audio.original_name}</span>
            </button>
          </li>
        )
      })}
    </ul>
  )
}
