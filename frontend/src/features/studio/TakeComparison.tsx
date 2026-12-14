import type { ExecutionRegionAnalysis } from './executionAnalysis'
import { formatStudioTime } from './studioRollCanvas'

export interface TakeComparisonEntry {
  id: string
  name: string
  color: string
  analysis: ExecutionRegionAnalysis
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

function TakeCard({ entry }: { entry: TakeComparisonEntry }) {
  const { analysis } = entry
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
      <p className="execution-review__hint">
        Cada execução é medida no próprio instante dentro do mesmo intervalo. Não há alinhamento
        elástico, deslocamento de oitava, ranking ou nota final. Quando uma execução não tem pitch
        confiável no trecho, a leitura comparativa fica limitada.
      </p>
    </aside>
  )
}
