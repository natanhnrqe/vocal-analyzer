import { StudioIcon } from './StudioIcon'
import { formatStudioTime } from './studioRollCanvas'
import type { ExecutionGap, ExecutionRegionAnalysis } from './executionAnalysis'
import type { ExecutionEvaluation } from './musicalEvaluation'
import { MusicalEvaluation } from './MusicalEvaluationPanel'

export interface ExecutionSelection {
  startSeconds: number
  endSeconds: number
}

interface ExecutionReviewProps {
  analysis: ExecutionRegionAnalysis | null
  evaluation?: ExecutionEvaluation | null
  selectedNoteId?: string | null
  selection: ExecutionSelection | null
  referenceAvailable: boolean
  hasTake: boolean
  onClear: () => void
  onSelectExecution: () => void
  onSelectNote?: (noteId: string | null) => void
}

const frequencyFormat = new Intl.NumberFormat('pt-BR', {
  minimumFractionDigits: 1,
  maximumFractionDigits: 1,
})
const secondsFormat = new Intl.NumberFormat('pt-BR', { maximumFractionDigits: 2 })

const gapLabels: Record<ExecutionGap['reason'], string> = {
  capture: 'captura indisponível',
  low_confidence: 'baixa confiança',
  silence: 'sem pitch',
}

function cents(value: number) {
  return `${value > 0 ? '+' : ''}${Math.round(value)} ¢`
}

function percent(value: number) {
  return `${Math.round(value * 100)}%`
}

function SelectionBounds({ selection }: { selection: ExecutionSelection }) {
  return (
    <p className="execution-review__bounds">
      {formatStudioTime(selection.startSeconds, true)} –{' '}
      {formatStudioTime(selection.endSeconds, true)}
      <span>·</span>
      {secondsFormat.format(selection.endSeconds - selection.startSeconds)} s
    </p>
  )
}

function GapList({ gaps }: { gaps: readonly ExecutionGap[] }) {
  if (gaps.length === 0) return null
  return (
    <div className="execution-review__gaps">
      <h4>Lacunas no trecho</h4>
      <ul>
        {gaps.slice(0, 4).map((gap) => (
          <li key={`${gap.startSeconds}:${gap.endSeconds}`}>
            <span>
              {formatStudioTime(gap.startSeconds, true)} – {formatStudioTime(gap.endSeconds, true)}
            </span>
            <span>{gapLabels[gap.reason]}</span>
          </li>
        ))}
      </ul>
      {gaps.length > 4 && <p>+ {gaps.length - 4} lacuna(s)</p>}
    </div>
  )
}

function Insufficient({ analysis }: { analysis: ExecutionRegionAnalysis }) {
  const message =
    analysis.insufficientReason === 'no_capture'
      ? 'Sem captura da sua voz dentro do trecho selecionado.'
      : analysis.insufficientReason === 'no_pitch'
        ? 'Nenhuma amostra de pitch confiável dentro do trecho selecionado.'
        : 'Poucas amostras de pitch confiável para resumir o trecho.'
  return (
    <div className="execution-review__insufficient" role="status">
      <p>{message}</p>
      <dl className="execution-review__values">
        <div>
          <dt>Duração analisável</dt>
          <dd>{secondsFormat.format(analysis.analyzedSeconds)} s</dd>
        </div>
        <div>
          <dt>Pitch válido</dt>
          <dd>{percent(analysis.validRatio)}</dd>
        </div>
        <div>
          <dt>Amostras válidas</dt>
          <dd>{analysis.validSampleCount}</dd>
        </div>
      </dl>
      <GapList gaps={analysis.gaps} />
      <p className="execution-review__hint">
        Não há valores estimados para este trecho. Selecione uma região com voz detectada.
      </p>
    </div>
  )
}

function ReferenceComparison({
  analysis,
  referenceAvailable,
}: {
  analysis: ExecutionRegionAnalysis
  referenceAvailable: boolean
}) {
  const comparison = analysis.reference
  if (!referenceAvailable) {
    return (
      <section className="execution-review__section" aria-label="Comparação com a referência">
        <h4>Referência correspondente</h4>
        <p className="execution-review__hint">
          A referência não tem contorno analisado; a comparação de afinação fica indisponível.
        </p>
      </section>
    )
  }
  if (!comparison) {
    return (
      <section className="execution-review__section" aria-label="Comparação com a referência">
        <h4>Referência correspondente</h4>
        <p className="execution-review__hint">
          Não há amostras de referência válidas nos mesmos instantes deste trecho.
        </p>
      </section>
    )
  }
  return (
    <section className="execution-review__section" aria-label="Comparação com a referência">
      <h4>Referência correspondente</h4>
      <dl className="execution-review__values">
        <div>
          <dt>Nota de referência</dt>
          <dd>
            {comparison.note} · {frequencyFormat.format(comparison.medianHz)} Hz
          </dd>
        </div>
        <div>
          <dt>Frequência capturada</dt>
          <dd>{frequencyFormat.format(comparison.executionMedianHz)} Hz</dd>
        </div>
        <div>
          <dt>Diferença (execução − referência)</dt>
          <dd className="execution-review__emphasis">{cents(comparison.cents)}</dd>
        </div>
        <div>
          <dt>Diferença de oitava</dt>
          <dd>
            {comparison.octaveDifference === null
              ? 'não consistente'
              : comparison.octaveDifference === 0
                ? 'mesma oitava'
                : `${comparison.octaveDifference > 0 ? '+' : ''}${comparison.octaveDifference} oitava(s)`}
          </dd>
        </div>
        <div>
          <dt>Amostras emparelhadas</dt>
          <dd>
            {comparison.matchedSamples} ({percent(comparison.matchedRatio)} do pitch válido)
          </dd>
        </div>
      </dl>
      <p className="execution-review__hint">
        A diferença em cents é bruta, sem correção automática de oitava. Ela não é a mesma medida
        dos cents em relação à nota mais próxima.
      </p>
    </section>
  )
}

export function ExecutionReview({
  analysis,
  evaluation = null,
  selectedNoteId = null,
  selection,
  referenceAvailable,
  hasTake,
  onClear,
  onSelectExecution,
  onSelectNote,
}: ExecutionReviewProps) {
  const evaluationPanel = evaluation ? (
    <MusicalEvaluation
      evaluation={evaluation}
      selectedNoteId={selectedNoteId}
      onSelectNote={onSelectNote}
    />
  ) : null
  return (
    <aside className="execution-review" aria-label="Revisão da execução">
      <div className="execution-review__header">
        <h2>Revisão da execução</h2>
        {selection && (
          <button
            className="studio-action studio-action--minimal"
            type="button"
            onClick={onClear}
            title="Limpar seleção"
          >
            <StudioIcon name="reset" size={14} /> Limpar
          </button>
        )}
      </div>
      {!hasTake ? (
        <p className="execution-review__hint">
          Cante junto com a referência para revisar sua execução neste mesmo piano roll.
        </p>
      ) : !selection ? (
        <>
          <p className="execution-review__hint">
            Arraste sobre a grade para selecionar um trecho da sua voz e consultar as métricas.
          </p>
          <button className="studio-action" type="button" onClick={onSelectExecution}>
            <StudioIcon name="timeline" size={15} /> Selecionar execução inteira
          </button>
        </>
      ) : (
        <>
          <SelectionBounds selection={selection} />
          {analysis && !analysis.enoughData ? (
            <>
              <Insufficient analysis={analysis} />
              {evaluationPanel}
            </>
          ) : analysis ? (
            <>
              <dl className="execution-review__values">
                <div>
                  <dt>Nota predominante</dt>
                  <dd>
                    {analysis.note ?? '—'}
                    {analysis.octave !== null ? ` · oitava ${analysis.octave}` : ''}
                  </dd>
                </div>
                <div>
                  <dt>Frequência mediana</dt>
                  <dd>
                    {analysis.medianHz === null
                      ? '—'
                      : `${frequencyFormat.format(analysis.medianHz)} Hz`}
                  </dd>
                </div>
                <div>
                  <dt>Cents vs. nota mais próxima</dt>
                  <dd className="execution-review__emphasis">
                    {analysis.cents === null ? '—' : cents(analysis.cents)}
                  </dd>
                </div>
                <div>
                  <dt>Hz mínimo / máximo</dt>
                  <dd>
                    {analysis.minHz === null
                      ? '—'
                      : `${frequencyFormat.format(analysis.minHz)} – ${frequencyFormat.format(analysis.maxHz!)} Hz`}
                  </dd>
                </div>
                <div>
                  <dt>Estabilidade</dt>
                  <dd>
                    {analysis.stabilityCents === null
                      ? '—'
                      : `± ${frequencyFormat.format(analysis.stabilityCents)} ¢`}
                  </dd>
                </div>
                <div>
                  <dt>Duração analisável</dt>
                  <dd>{secondsFormat.format(analysis.analyzedSeconds)} s</dd>
                </div>
                <div>
                  <dt>Pitch válido</dt>
                  <dd>{percent(analysis.validRatio)}</dd>
                </div>
              </dl>
              <GapList gaps={analysis.gaps} />
              <ReferenceComparison analysis={analysis} referenceAvailable={referenceAvailable} />
              {evaluationPanel}
            </>
          ) : null}
        </>
      )}
    </aside>
  )
}
