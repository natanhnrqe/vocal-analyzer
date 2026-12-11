import {
  VERDICT_CLASS,
  VERDICT_LABELS,
  formatCents,
  formatDurationDelta,
  formatPercent,
  formatSignedSeconds,
  formatTimeRange,
  noteLabel,
  type ComparisonSelection,
} from './comparisonFormat'

interface ComparisonNoteDetailsProps {
  selection: ComparisonSelection
  onClose: () => void
}

export function ComparisonNoteDetails({ selection, onClose }: ComparisonNoteDetailsProps) {
  const { reference, execution, assessment, kind } = selection
  const verdict = assessment?.verdict ?? null
  const highlighted = kind === 'reference' ? reference : execution

  return (
    <aside
      className="comparison-note-details"
      aria-live="polite"
      aria-label="Detalhes da nota selecionada"
    >
      <div className="comparison-note-details__header">
        <div>
          <p className="comparison-note-details__eyebrow">Nota selecionada</p>
          <h4>
            {noteLabel(highlighted?.midi ?? null)}
            <span>{kind === 'reference' ? 'referência' : 'execução'}</span>
          </h4>
        </div>
        <div className="comparison-note-details__actions">
          {verdict && (
            <span className={`comparison-chip comparison-chip--${VERDICT_CLASS[verdict]}`}>
              {VERDICT_LABELS[verdict]}
            </span>
          )}
          <button type="button" className="button button--ghost button--small" onClick={onClose}>
            Fechar
          </button>
        </div>
      </div>

      <dl className="comparison-note-details__grid">
        <div>
          <dt>Referência</dt>
          <dd>{noteLabel(reference?.midi ?? null)}</dd>
          <dd className="comparison-note-details__time">
            {formatTimeRange(reference?.start_seconds ?? null, reference?.end_seconds ?? null)}
          </dd>
        </div>
        <div>
          <dt>Execução</dt>
          <dd>{noteLabel(execution?.midi ?? null)}</dd>
          <dd className="comparison-note-details__time">
            {formatTimeRange(execution?.start_seconds ?? null, execution?.end_seconds ?? null)}
          </dd>
        </div>
        <div>
          <dt>Desvio de afinação</dt>
          <dd>{formatCents(assessment?.cents_offset ?? null)}</dd>
        </div>
        <div>
          <dt>Erro de tempo</dt>
          <dd>{formatSignedSeconds(assessment?.timing_offset_seconds ?? null)}</dd>
        </div>
        <div>
          <dt>Duração</dt>
          <dd>{formatDurationDelta(assessment?.duration_ratio ?? null)}</dd>
        </div>
        <div>
          <dt>Contribuição</dt>
          <dd>{formatPercent(assessment?.score ?? Number.NaN)}</dd>
        </div>
      </dl>

      {assessment === null && (
        <p className="comparison-note-details__hint">
          {kind === 'reference'
            ? 'Esta nota esperada está fora do trecho executado comparado.'
            : 'Esta nota executada não recebeu uma avaliação correspondente.'}
        </p>
      )}
      {assessment?.verdict === 'missed' && (
        <p className="comparison-note-details__hint">
          A nota esperada não teve execução correspondente.
        </p>
      )}
      {assessment?.verdict === 'extra' && (
        <p className="comparison-note-details__hint">
          Esta nota foi cantada fora das notas esperadas da referência.
        </p>
      )}
    </aside>
  )
}
