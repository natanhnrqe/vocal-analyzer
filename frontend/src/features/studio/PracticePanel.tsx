import { useState } from 'react'
import {
  EVALUATION_REASON_LABELS,
  EVALUATION_STATUS_LABELS,
  EVALUATION_TONE_COLORS,
  evaluationTone,
  type ExecutionEvaluation,
  type NoteEvaluation,
} from './musicalEvaluation'
import {
  PRACTICE_SOURCE_LABELS,
  adjustPracticeBoundary,
  type PracticeConfig,
  type PracticeRegion,
} from './practiceModel'
import { formatStudioTime } from './studioRollCanvas'

interface PracticePanelProps {
  config: PracticeConfig | null
  duration: number
  active: boolean
  hasTake: boolean
  feedback: ExecutionEvaluation | null
  referenceAvailable: boolean
  practiceRanges: readonly PracticeRegion[]
  equivalentAttemptCount: number
  onConfig: (config: PracticeConfig) => void
  onStart: (config: PracticeConfig) => void
  onEnd: () => void
  onShowEvolution: () => void
  evolutionOpen: boolean
}

const secondsFormat = new Intl.NumberFormat('pt-BR', { maximumFractionDigits: 2 })
const centsFormat = new Intl.NumberFormat('pt-BR', { maximumFractionDigits: 0 })
const ratioFormat = new Intl.NumberFormat('pt-BR', { maximumFractionDigits: 2 })

function percent(value: number) {
  return `${Math.round(value * 100)}%`
}

function signed(value: number, suffix: string) {
  const rounded = Math.round(value)
  return `${rounded > 0 ? '+' : ''}${rounded}${suffix}`
}

function BoundInput({
  label,
  value,
  onCommit,
}: {
  label: string
  value: number
  onCommit: (seconds: number) => void
}) {
  const [draft, setDraft] = useState(() => value.toFixed(2))

  function commit() {
    const next = Number(draft.replace(',', '.'))
    if (Number.isFinite(next)) onCommit(next)
    else setDraft(value.toFixed(2))
  }

  return (
    <label className="practice-panel__bound">
      <span>{label}</span>
      <input
        type="text"
        inputMode="decimal"
        value={draft}
        onChange={(event) => setDraft(event.currentTarget.value)}
        onBlur={commit}
        onKeyDown={(event) => {
          if (event.key !== 'Enter') return
          event.preventDefault()
          commit()
          event.currentTarget.blur()
        }}
      />
    </label>
  )
}

function prioritizedNotes(evaluation: ExecutionEvaluation): NoteEvaluation[] {
  return evaluation.notes.filter((note) => evaluationTone(note) !== 'in_tune').slice(0, 3)
}

function PracticeFeedback({
  evaluation,
  referenceAvailable,
  hasTake,
}: {
  evaluation: ExecutionEvaluation | null
  referenceAvailable: boolean
  hasTake: boolean
}) {
  if (!hasTake) {
    return (
      <p className="practice-panel__hint">
        Ative o microfone e cante junto para receber o retorno deste trecho. A gravação fica apenas
        em memória até você salvar.
      </p>
    )
  }
  if (!referenceAvailable) {
    return (
      <p className="practice-panel__hint">
        A referência não tem notas analisadas; não há retorno por nota neste trecho.
      </p>
    )
  }
  if (!evaluation) return null

  const { summary, pitch, rhythm, stability } = evaluation
  const unreliable =
    summary.referenceNotes === 0 ||
    summary.captureCoverageRatio < 0.5 ||
    summary.reliableNotes === 0
  if (unreliable) {
    return (
      <div className="practice-panel__feedback practice-panel__feedback--limited" role="status">
        <strong>Dados insuficientes para diagnosticar este trecho</strong>
        <p>
          Cobertura de pitch: {percent(summary.captureCoverageRatio)} · Notas confiáveis:{' '}
          {summary.reliableNotes} de {summary.referenceNotes}
        </p>
        <p className="practice-panel__hint">
          Sem cobertura suficiente não há diagnóstico definitivo. Repita o trecho ou ajuste os
          limites.
        </p>
      </div>
    )
  }

  const notes = prioritizedNotes(evaluation)
  return (
    <div className="practice-panel__feedback" role="status">
      <p className="practice-panel__feedback-title">
        <strong>Cobertura {percent(summary.captureCoverageRatio)}</strong>
        <span>
          {summary.reliableNotes} de {summary.referenceNotes} notas com correspondência confiável
        </span>
      </p>
      <dl className="practice-panel__feedback-values">
        <div>
          <dt>Desvio absoluto mediano</dt>
          <dd>
            {pitch.medianAbsCents === null ? '—' : `${centsFormat.format(pitch.medianAbsCents)} ¢`}
          </dd>
        </div>
        <div>
          <dt>Distribuição (p10–p90)</dt>
          <dd>
            {pitch.p10Cents === null || pitch.p90Cents === null
              ? '—'
              : `${signed(pitch.p10Cents, ' ¢')} a ${signed(pitch.p90Cents, ' ¢')}`}
          </dd>
        </div>
        <div>
          <dt>Início mediano</dt>
          <dd>
            {rhythm.medianOnsetOffsetMs === null ? '—' : signed(rhythm.medianOnsetOffsetMs, ' ms')}
          </dd>
        </div>
        <div>
          <dt>Duração mediana</dt>
          <dd>
            {rhythm.medianDurationRatio === null
              ? '—'
              : `${ratioFormat.format(rhythm.medianDurationRatio)}× da referência`}
          </dd>
        </div>
        <div>
          <dt>Estabilidade mediana</dt>
          <dd>
            {stability.medianStabilityCents === null
              ? '—'
              : `± ${centsFormat.format(stability.medianStabilityCents)} ¢`}
          </dd>
        </div>
      </dl>
      {(pitch.octaveNotes > 0 || pitch.omittedNotes > 0 || pitch.extraNotes > 0) && (
        <p className="practice-panel__counts">
          {pitch.octaveNotes > 0 && `${pitch.octaveNotes} com diferença de oitava`}
          {pitch.octaveNotes > 0 && (pitch.omittedNotes > 0 || pitch.extraNotes > 0) && ' · '}
          {pitch.omittedNotes > 0 && `${pitch.omittedNotes} sem pitch`}
          {pitch.omittedNotes > 0 && pitch.extraNotes > 0 && ' · '}
          {pitch.extraNotes > 0 && `${pitch.extraNotes} adicional(is)`}
        </p>
      )}
      {notes.length > 0 && (
        <div className="practice-panel__notes">
          <h4>Pontos a observar</h4>
          <ul>
            {notes.map((note) => (
              <li key={note.id}>
                <span
                  className="practice-panel__note-dot"
                  style={{ background: EVALUATION_TONE_COLORS[evaluationTone(note)] }}
                  aria-hidden="true"
                />
                <strong>{note.reference?.label ?? note.captured?.label ?? 'Sem referência'}</strong>
                <span>
                  {EVALUATION_STATUS_LABELS[note.status]} · {EVALUATION_REASON_LABELS[note.reason]}
                </span>
              </li>
            ))}
          </ul>
          {evaluation.notes.length - notes.length > 0 && (
            <p className="practice-panel__hint">
              + {evaluation.notes.length - notes.length} nota(s) no detalhe da revisão.
            </p>
          )}
        </div>
      )}
      {stability.vibratoNotes > 0 && (
        <p className="practice-panel__hint">
          Vibrato foi identificado em {stability.vibratoNotes} nota(s) e não é tratado como erro.
        </p>
      )}
      <p className="practice-panel__hint">
        Diferenças de oitava são mostradas sem correção automática da frequência capturada.
      </p>
    </div>
  )
}

/**
 * Configuração e retorno da prática de um trecho. Fica no painel lateral para
 * não duplicar o transporte: reproduzir, pausar e encerrar continuam nos
 * controles já existentes.
 */
export function PracticePanel({
  config,
  duration,
  active,
  hasTake,
  feedback,
  referenceAvailable,
  practiceRanges,
  equivalentAttemptCount,
  onConfig,
  onStart,
  onEnd,
  onShowEvolution,
  evolutionOpen,
}: PracticePanelProps) {
  if (!config) {
    return (
      <aside className="practice-panel" aria-label="Prática por trecho">
        <h2>Prática por trecho</h2>
        <p className="practice-panel__hint">
          Selecione uma nota, várias notas consecutivas (Shift+clique ou Shift+setas), arraste sobre
          a grade ou use um diagnóstico para praticar apenas esse trecho.
        </p>
      </aside>
    )
  }

  const mixedRanges = practiceRanges.length > 1
  const singleRange = practiceRanges.length === 1
  return (
    <aside className="practice-panel" aria-label="Prática por trecho">
      <div className="practice-panel__header">
        <h2>Prática por trecho</h2>
        <span className="practice-panel__source">{PRACTICE_SOURCE_LABELS[config.source]}</span>
      </div>
      <p className="practice-panel__bounds">
        {formatStudioTime(config.startSeconds, true)} – {formatStudioTime(config.endSeconds, true)}
        <span>·</span>
        {secondsFormat.format(config.endSeconds - config.startSeconds)} s
      </p>
      <div className="practice-panel__bounds-inputs">
        <BoundInput
          key={`start-${config.startSeconds}`}
          label="Início (s)"
          value={config.startSeconds}
          onCommit={(seconds) =>
            onConfig(adjustPracticeBoundary(config, 'start', seconds, duration))
          }
        />
        <BoundInput
          key={`end-${config.endSeconds}`}
          label="Fim (s)"
          value={config.endSeconds}
          onCommit={(seconds) => onConfig(adjustPracticeBoundary(config, 'end', seconds, duration))}
        />
      </div>
      <label className="practice-panel__repeat">
        <input
          type="checkbox"
          checked={config.repeat}
          onChange={(event) => {
            const next = { ...config, repeat: event.currentTarget.checked }
            onConfig(next)
            if (active) onStart(next)
          }}
        />
        Repetir automaticamente
      </label>
      <div className="practice-panel__actions">
        <button
          className="studio-action studio-action--primary"
          type="button"
          onClick={() => onStart(config)}
        >
          {active ? 'Reiniciar trecho' : hasTake ? 'Praticar de novo' : 'Iniciar prática'}
        </button>
        {active && (
          <button className="studio-action" type="button" onClick={onEnd}>
            Encerrar prática
          </button>
        )}
      </div>
      {config.repeat && (
        <p className="practice-panel__hint">
          A repetição recria a passagem a cada volta, sem ligar o fim ao início.
        </p>
      )}
      <PracticeFeedback
        evaluation={feedback}
        hasTake={hasTake}
        referenceAvailable={referenceAvailable}
      />
      {mixedRanges ? (
        <p className="practice-panel__hint practice-panel__hint--warning">
          Esta execução usou mais de um trecho. Ao salvar, ela não será associada a um único trecho.
        </p>
      ) : (
        singleRange && (
          <p className="practice-panel__hint">
            Ao salvar, a tentativa será associada ao trecho praticado.
          </p>
        )
      )}
      {equivalentAttemptCount > 0 && (
        <button
          className="studio-action studio-action--minimal"
          type="button"
          aria-expanded={evolutionOpen}
          onClick={onShowEvolution}
        >
          {evolutionOpen ? 'Ocultar evolução' : `Evolução neste trecho (${equivalentAttemptCount})`}
        </button>
      )}
    </aside>
  )
}
