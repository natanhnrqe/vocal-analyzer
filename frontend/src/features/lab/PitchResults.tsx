import type { PitchAnalysis } from '../../types/analysis'
import { formatCents, formatNumber } from './format'
import { MidiExport } from './MidiExport'
import { PitchGraph } from './PitchGraph'
import { centsFromReference, summarizePitch } from './pitchSummary'

interface PitchResultsProps {
  analysis: PitchAnalysis | null
  referenceHz: number | null
  analyzing: boolean
  audioName: string | null
}

export function PitchResults({ analysis, referenceHz, analyzing, audioName }: PitchResultsProps) {
  const summary = analysis ? summarizePitch(analysis.frames) : null
  const frequency = summary?.frequencyHz ?? null
  const comparison =
    frequency !== null && referenceHz !== null ? centsFromReference(frequency, referenceHz) : null
  const hasVoicing = Boolean(summary?.voicedCount)

  return (
    <div className="lab-results" aria-busy={analyzing}>
      <section className="lab-panel" aria-labelledby="results-title">
        <div className="lab-panel-heading">
          <h2 id="results-title">Resultados</h2>
          {analysis && <span className="lab-engine">{analysis.algorithm.name}</span>}
        </div>
        {analysis && summary ? (
          <>
            <dl className="lab-metrics">
              <div className="lab-metric lab-metric-primary">
                <dt>Frequência fundamental</dt>
                <dd>
                  {frequency === null ? (
                    '—'
                  ) : (
                    <>
                      {formatNumber(frequency)} <small>Hz</small>
                    </>
                  )}
                </dd>
              </div>
              <div className="lab-metric lab-metric-primary">
                <dt>Nota mais próxima</dt>
                <dd>{summary.note ? summary.note.name + summary.note.octave : '—'}</dd>
              </div>
              <div className="lab-metric">
                <dt>Oitava</dt>
                <dd>{summary.note?.octave ?? '—'}</dd>
              </div>
              <div className="lab-metric">
                <dt>MIDI</dt>
                <dd>{summary.note?.midi ?? '—'}</dd>
              </div>
              <div className="lab-metric">
                <dt>Desvio da nota</dt>
                <dd>{formatCents(summary.note?.cents ?? null)}</dd>
              </div>
              <div className="lab-metric">
                <dt>Frames vozeados</dt>
                <dd>
                  {summary.voicedPercent === null ? '—' : formatNumber(summary.voicedPercent) + '%'}
                </dd>
              </div>
              <div className="lab-metric">
                <dt>Confiança média</dt>
                <dd>
                  {summary.meanConfidence === null
                    ? '—'
                    : formatNumber(100 * summary.meanConfidence) + '%'}
                </dd>
              </div>
              <div className="lab-metric">
                <dt>Erro frente à referência</dt>
                <dd>{formatCents(comparison)}</dd>
              </div>
            </dl>
            {!hasVoicing && (
              <p className="lab-result-notice">Nenhum frame com pitch foi detectado.</p>
            )}
            <p className="lab-hint">
              A F0 é a mediana dos {summary.voicedCount} frames vozeados de um total de{' '}
              {analysis.frames.length}. A nota e os desvios usam essa mediana. A confiança é a média
              da probabilidade de vozeamento nos frames vozeados e mede a presença de voz periódica.
            </p>
            <p className="lab-hint">
              Faixa analisada {String(analysis.algorithm.parameters.fmin_hz)}–
              {String(analysis.algorithm.parameters.fmax_hz)} Hz
            </p>
            <MidiExport notes={analysis.notes} audioName={audioName} />
          </>
        ) : (
          <p className="lab-empty">
            {analyzing
              ? 'O pYIN está estimando a frequência fundamental.'
              : 'Analise um áudio para ver as estimativas.'}
          </p>
        )}
      </section>
      <section className="lab-panel" aria-labelledby="plot-title">
        <div className="lab-panel-heading">
          <h2 id="plot-title">Curva de pitch</h2>
        </div>
        {analysis ? (
          <PitchGraph analysis={analysis} referenceHz={referenceHz} />
        ) : (
          <p className="lab-empty">A curva mostra a frequência ao longo do áudio.</p>
        )}
      </section>
    </div>
  )
}
