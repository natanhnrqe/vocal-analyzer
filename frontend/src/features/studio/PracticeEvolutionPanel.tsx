import type { PracticeEvolution, PracticeEvolutionRange } from './practiceEvolution'
import { formatTakeDate } from './takeFormat'
import { formatStudioTime } from './studioRollCanvas'

interface PracticeEvolutionPanelProps {
  evolution: PracticeEvolution | null
  loading: boolean
  error: string
  onClose: () => void
}

const centsFormat = new Intl.NumberFormat('pt-BR', { maximumFractionDigits: 0 })
const ratioFormat = new Intl.NumberFormat('pt-BR', { maximumFractionDigits: 2 })

function percent(value: number) {
  return `${Math.round(value * 100)}%`
}

function range(values: PracticeEvolutionRange, format: (value: number) => string): string {
  if (values.min === null || values.max === null) return '—'
  if (Math.abs(values.max - values.min) < 1e-9) return format(values.min)
  return `${format(values.min)} a ${format(values.max)}`
}

function cents(value: number) {
  const rounded = Math.round(value)
  return `${rounded > 0 ? '+' : ''}${rounded} ¢`
}

function milliseconds(value: number) {
  const rounded = Math.round(value)
  return `${rounded > 0 ? '+' : ''}${rounded} ms`
}

/**
 * Evolução descritiva apenas entre tentativas que guardam o mesmo trecho.
 * Ordem cronológica não é ranking; nenhuma tentativa é eleita a melhor.
 */
export function PracticeEvolutionPanel({
  evolution,
  loading,
  error,
  onClose,
}: PracticeEvolutionPanelProps) {
  return (
    <aside className="practice-evolution" aria-label="Evolução no trecho praticado">
      <div className="practice-evolution__header">
        <h2>Evolução no mesmo trecho</h2>
        <button className="studio-action studio-action--minimal" type="button" onClick={onClose}>
          Fechar
        </button>
      </div>
      {loading ? (
        <p className="practice-panel__hint" role="status">
          Carregando tentativas do trecho…
        </p>
      ) : error ? (
        <p className="practice-panel__hint practice-panel__hint--warning" role="alert">
          {error}
        </p>
      ) : !evolution ? null : (
        <>
          <p className="practice-panel__bounds">
            {formatStudioTime(evolution.region.startSeconds, true)} –{' '}
            {formatStudioTime(evolution.region.endSeconds, true)}
            <span>·</span>
            {evolution.attemptCount} tentativa(s)
          </p>
          <p className="practice-panel__hint">
            Somente tentativas salvas com este mesmo trecho entram aqui. A ordem é cronológica e não
            indica que a mais recente é melhor.
          </p>
          {evolution.warning && (
            <p className="practice-panel__hint practice-panel__hint--warning" role="status">
              {evolution.warning}
            </p>
          )}
          <dl className="practice-evolution__summary">
            <div>
              <dt>Cobertura de pitch</dt>
              <dd>{range(evolution.coverage, percent)}</dd>
            </div>
            <div>
              <dt>Desvio absoluto mediano</dt>
              <dd>
                {range(evolution.medianAbsCents, (value) => `${centsFormat.format(value)} ¢`)}
              </dd>
            </div>
            <div>
              <dt>Distribuição (p10–p90)</dt>
              <dd>
                {range(evolution.p10Cents, cents)} a {range(evolution.p90Cents, cents)}
              </dd>
            </div>
            <div>
              <dt>Início mediano</dt>
              <dd>{range(evolution.onsetMs, milliseconds)}</dd>
            </div>
            <div>
              <dt>Duração mediana</dt>
              <dd>{range(evolution.durationRatio, (value) => `${ratioFormat.format(value)}×`)}</dd>
            </div>
            <div>
              <dt>Estabilidade mediana</dt>
              <dd>
                {range(evolution.stabilityCents, (value) => `± ${centsFormat.format(value)} ¢`)}
              </dd>
            </div>
            <div>
              <dt>Oitavas / sem pitch / adicionais</dt>
              <dd>
                {evolution.octaveNotes} / {evolution.omittedNotes} / {evolution.extraNotes}
              </dd>
            </div>
            <div>
              <dt>Cobertura suficiente</dt>
              <dd>
                {evolution.sufficientCount} de {evolution.attemptCount}
              </dd>
            </div>
          </dl>
          <ul className="practice-evolution__attempts">
            {evolution.attempts.map((attempt) => {
              const { evaluation } = attempt
              return (
                <li
                  key={attempt.id}
                  className={
                    attempt.coverageSufficient
                      ? 'practice-evolution__attempt'
                      : 'practice-evolution__attempt is-limited'
                  }
                >
                  <details>
                    <summary>
                      <strong>{formatTakeDate(attempt.createdAt)}</strong>
                      <span>{percent(evaluation.summary.captureCoverageRatio)} de cobertura</span>
                      <span>
                        {evaluation.pitch.medianAbsCents === null
                          ? 'sem desvio'
                          : `${centsFormat.format(evaluation.pitch.medianAbsCents)} ¢`}
                      </span>
                    </summary>
                    {!attempt.coverageSufficient && (
                      <p className="practice-panel__hint practice-panel__hint--warning">
                        Cobertura insuficiente: {attempt.insufficientReasons.join(' · ')}.
                      </p>
                    )}
                    <dl className="practice-evolution__values">
                      <div>
                        <dt>Distribuição (p10–p90)</dt>
                        <dd>
                          {evaluation.pitch.p10Cents === null || evaluation.pitch.p90Cents === null
                            ? '—'
                            : `${cents(evaluation.pitch.p10Cents)} a ${cents(evaluation.pitch.p90Cents)}`}
                        </dd>
                      </div>
                      <div>
                        <dt>Início mediano</dt>
                        <dd>
                          {evaluation.rhythm.medianOnsetOffsetMs === null
                            ? '—'
                            : milliseconds(evaluation.rhythm.medianOnsetOffsetMs)}
                        </dd>
                      </div>
                      <div>
                        <dt>Duração mediana</dt>
                        <dd>
                          {evaluation.rhythm.medianDurationRatio === null
                            ? '—'
                            : `${ratioFormat.format(evaluation.rhythm.medianDurationRatio)}×`}
                        </dd>
                      </div>
                      <div>
                        <dt>Estabilidade mediana</dt>
                        <dd>
                          {evaluation.stability.medianStabilityCents === null
                            ? '—'
                            : `± ${centsFormat.format(evaluation.stability.medianStabilityCents)} ¢`}
                        </dd>
                      </div>
                      <div>
                        <dt>Oitava / sem pitch / adicionais</dt>
                        <dd>
                          {evaluation.pitch.octaveNotes} / {evaluation.pitch.omittedNotes} /{' '}
                          {evaluation.pitch.extraNotes}
                        </dd>
                      </div>
                      <div>
                        <dt>Notas confiáveis</dt>
                        <dd>
                          {evaluation.summary.reliableNotes} de {evaluation.summary.referenceNotes}
                        </dd>
                      </div>
                    </dl>
                  </details>
                </li>
              )
            })}
          </ul>
          <p className="practice-panel__hint">
            O resumo agregado usa apenas tentativas com cobertura suficiente. Vibrato não é
            penalizado e nenhuma oitava é corrigida.
          </p>
        </>
      )}
    </aside>
  )
}
