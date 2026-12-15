import type { ExecutionRegionAnalysis } from './executionAnalysis'
import {
  compareExecutionEvaluations,
  type EvaluationDelta,
  type ExecutionEvaluation,
} from './musicalEvaluation'
import { formatStudioTime } from './studioRollCanvas'

export interface TakeComparisonEntry {
  id: string
  name: string
  color: string
  analysis: ExecutionRegionAnalysis
  evaluation?: ExecutionEvaluation | null
}

interface TakeComparisonProps {
  entries: readonly TakeComparisonEntry[]
  region: { startSeconds: number; endSeconds: number } | null
  onClose: () => void
}

const frequencyFormat = new Intl.NumberFormat('pt-BR', {
  minimumFractionDigits: 1,
  maximumFractionDigits: 1,
})
const secondsFormat = new Intl.NumberFormat('pt-BR', { maximumFractionDigits: 2 })

function percent(value: number) {
  return `${Math.round(value * 100)}%`
}

function cents(value: number) {
  return `${value > 0 ? '+' : ''}${Math.round(value)} ¢`
}

function gapSeconds(analysis: ExecutionRegionAnalysis) {
  return analysis.gaps.reduce((total, gap) => total + gap.endSeconds - gap.startSeconds, 0)
}

function valueLabel(value: number | null, unit: EvaluationDelta['unit']) {
  if (value === null) return '—'
  if (unit === 'cents') return cents(value)
  if (unit === 'ms') return `${value > 0 ? '+' : ''}${Math.round(value)} ms`
  if (unit === 'ratio') return `${value.toFixed(2)}×`
  return String(Math.round(value))
}

function deltaLabel(delta: EvaluationDelta) {
  if (delta.delta === null) return '—'
  const sign = delta.delta > 0 ? '+' : ''
  if (delta.unit === 'cents') return `${sign}${Math.round(delta.delta)} ¢`
  if (delta.unit === 'ms') return `${sign}${Math.round(delta.delta)} ms`
  if (delta.unit === 'ratio') return `${sign}${delta.delta.toFixed(2)}×`
  return `${sign}${Math.round(delta.delta)}`
}

function EvaluationCompact({ evaluation }: { evaluation: ExecutionEvaluation }) {
  const { pitch, rhythm, stability, summary } = evaluation
  return (
    <dl className="take-comparison__values">
      <div>
        <dt>Correspondência confiável</dt>
        <dd>
          {summary.reliableNotes} de {summary.referenceNotes} nota(s) ·{' '}
          {percent(summary.noteCoverageRatio)}
        </dd>
      </div>
      <div>
        <dt>Desvio absoluto mediano</dt>
        <dd>{pitch.medianAbsCents === null ? '—' : `${Math.round(pitch.medianAbsCents)} ¢`}</dd>
      </div>
      <div>
        <dt>Oitavas / notas diferentes</dt>
        <dd>
          {pitch.octaveNotes} oitava(s) · {pitch.differentNotes} diferente(s)
        </dd>
      </div>
      <div>
        <dt>Sem pitch / adicionais</dt>
        <dd>
          {pitch.omittedNotes} sem pitch · {pitch.extraNotes} adicional(is)
        </dd>
      </div>
      <div>
        <dt>Início mediano</dt>
        <dd>
          {rhythm.medianOnsetOffsetMs === null
            ? '—'
            : `${rhythm.medianOnsetOffsetMs > 0 ? '+' : ''}${Math.round(rhythm.medianOnsetOffsetMs)} ms`}
        </dd>
      </div>
      <div>
        <dt>Estabilidade mediana</dt>
        <dd>
          {stability.medianStabilityCents === null
            ? '—'
            : `± ${frequencyFormat.format(stability.medianStabilityCents)} ¢`}
        </dd>
      </div>
      <div>
        <dt>Ambíguas / não avaliáveis</dt>
        <dd>
          {pitch.ambiguousNotes} ambígua(s) · {pitch.notEvaluableNotes} não avaliável(is)
        </dd>
      </div>
      <div>
        <dt>Notas avaliadas</dt>
        <dd>{evaluation.notes.length}</dd>
      </div>
    </dl>
  )
}

function Evolution({ before, after }: { before: TakeComparisonEntry; after: TakeComparisonEntry }) {
  if (!before.evaluation || !after.evaluation) {
    return (
      <section className="take-comparison__evolution" aria-label="Evolução entre execuções">
        <h3>Evolução entre as execuções</h3>
        <p className="take-comparison__limited">
          Uma das execuções não tem avaliação musical disponível; não há evolução comparável.
        </p>
      </section>
    )
  }
  const evolution = compareExecutionEvaluations(
    { id: before.id, name: before.name, evaluation: before.evaluation },
    { id: after.id, name: after.name, evaluation: after.evaluation },
  )
  return (
    <section className="take-comparison__evolution" aria-label="Evolução entre execuções">
      <h3>Evolução entre as execuções</h3>
      <p className="execution-review__hint">
        {before.name} → {after.name}. As diferenças são descritivas; valores menores ou maiores não
        indicam automaticamente qual execução é melhor.
      </p>
      {evolution.warnings.length > 0 && (
        <ul className="take-comparison__warnings">
          {evolution.warnings.map((warning) => (
            <li key={warning}>{warning}</li>
          ))}
        </ul>
      )}
      {evolution.deltas.length > 0 ? (
        <dl className="take-comparison__deltas">
          {evolution.deltas.map((item) => (
            <div key={item.id}>
              <dt>{item.label}</dt>
              <dd>
                {valueLabel(item.before, item.unit)} → {valueLabel(item.after, item.unit)}
                <strong>{deltaLabel(item)}</strong>
              </dd>
            </div>
          ))}
        </dl>
      ) : (
        <p className="take-comparison__limited">
          As duas execuções não foram avaliadas na mesma região temporal. A evolução fica
          indisponível sem comparar trechos diferentes.
        </p>
      )}
      <p className="execution-review__hint">
        A avaliação reutiliza o histórico salvo, mas não elege a tentativa mais recente como melhor.
        Regiões diferentes não são comparadas como se fossem o mesmo trecho.
      </p>
    </section>
  )
}

function TakeCard({ entry }: { entry: TakeComparisonEntry }) {
  const { analysis, evaluation } = entry
  return (
    <section
      className="take-comparison__card"
      style={{ borderInlineStartColor: entry.color }}
      aria-label={`Métricas de ${entry.name}`}
    >
      <h3>
        <span className="take-comparison__swatch" style={{ background: entry.color }} />
        {entry.name}
      </h3>
      {!analysis.enoughData ? (
        <p className="take-comparison__limited" role="status">
          {analysis.insufficientReason === 'no_capture'
            ? 'Sem captura desta execução no trecho.'
            : analysis.insufficientReason === 'no_pitch'
              ? 'Sem pitch confiável desta execução no trecho.'
              : 'Poucas amostras de pitch confiável para resumir o trecho.'}{' '}
          {percent(analysis.validRatio)} do trecho tem pitch válido.
        </p>
      ) : (
        <dl className="take-comparison__values">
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
              {analysis.medianHz === null ? '—' : `${frequencyFormat.format(analysis.medianHz)} Hz`}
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
            <dt>Cents vs. nota mais próxima</dt>
            <dd>{analysis.cents === null ? '—' : cents(analysis.cents)}</dd>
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
            <dt>Pitch válido</dt>
            <dd>
              {percent(analysis.validRatio)} ({analysis.validSampleCount} amostras)
            </dd>
          </div>
          <div>
            <dt>Lacunas no trecho</dt>
            <dd>
              {analysis.gaps.length === 0
                ? 'nenhuma'
                : `${analysis.gaps.length} · ${secondsFormat.format(gapSeconds(analysis))} s`}
            </dd>
          </div>
        </dl>
      )}
      {evaluation && (
        <>
          <h4 className="take-comparison__subhead">Avaliação musical</h4>
          <EvaluationCompact evaluation={evaluation} />
        </>
      )}
    </section>
  )
}

/**
 * Comparação posicional: as duas execuções usam o mesmo eixo temporal e a
 * mesma referência. Não há ranking, nota final, correção de oitava ou
 * alinhamento elástico entre as execuções.
 */
export function TakeComparison({ entries, region, onClose }: TakeComparisonProps) {
  return (
    <aside className="take-comparison" aria-label="Comparação de execuções salvas">
      <div className="execution-review__header">
        <h2>Comparação de execuções</h2>
        <button className="studio-action studio-action--minimal" type="button" onClick={onClose}>
          Encerrar
        </button>
      </div>
      {region ? (
        <p className="execution-review__bounds">
          {formatStudioTime(region.startSeconds, true)} –{' '}
          {formatStudioTime(region.endSeconds, true)}
          <span>·</span>
          {secondsFormat.format(region.endSeconds - region.startSeconds)} s
        </p>
      ) : (
        <p className="execution-review__hint">
          As execuções não têm um trecho temporal em comum. A comparação por posição fica
          indisponível.
        </p>
      )}
      {entries.map((entry) => (
        <TakeCard key={entry.id} entry={entry} />
      ))}
      {entries.length === 2 && <Evolution before={entries[0]} after={entries[1]} />}
      <p className="execution-review__hint">
        Cada execução é medida no próprio instante dentro do mesmo intervalo. Não há alinhamento
        elástico, deslocamento de oitava, ranking ou nota final. Quando uma execução não tem pitch
        confiável no trecho, a leitura comparativa fica limitada.
      </p>
    </aside>
  )
}
