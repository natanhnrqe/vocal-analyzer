import { useMemo, useState } from 'react'
import {
  EVALUATION_REASON_LABELS,
  EVALUATION_STATUS_LABELS,
  EVALUATION_TONE_COLORS,
  evaluationTone,
  type ExecutionEvaluation,
  type NoteEvaluation,
} from './musicalEvaluation'
import {
  PRACTICE_OCCURRENCE_LABELS,
  occurrenceCounts,
  practiceFeedbackAvailability,
  practiceOccurrences,
  type PracticeFeedbackAvailability,
  type PracticeOccurrence,
  type PracticeOccurrenceCategory,
} from './practiceNavigation'
import {
  PRACTICE_SOURCE_LABELS,
  adjustPracticeBoundary,
  type PracticeConfig,
  type PracticeRegion,
} from './practiceModel'
import {
  PRACTICE_SHORTCUT_HINTS,
  PRACTICE_SHORTCUT_LABELS,
  type PracticeShortcutAction,
} from './practiceShortcuts'
import { formatStudioTime } from './studioRollCanvas'

interface PracticePanelProps {
  config: PracticeConfig | null
  duration: number
  active: boolean
  playing: boolean
  hasTake: boolean
  feedback: ExecutionEvaluation | null
  referenceAvailable: boolean
  practiceRanges: readonly PracticeRegion[]
  equivalentAttemptCount: number
  occurrences: readonly PracticeOccurrence[]
  activeOccurrenceId: string | null
  onConfig: (config: PracticeConfig) => void
  onStart: (config: PracticeConfig) => void
  onEnd: () => void
  onNavigateOccurrence: (direction: -1 | 1) => void
  onPracticeOccurrence: (occurrence: PracticeOccurrence) => void
  onSelectExecution: () => void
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

function Shortcut({ action }: { action: PracticeShortcutAction }) {
  return (
    <kbd className="studio-shortcut" title={PRACTICE_SHORTCUT_HINTS[action]}>
      {PRACTICE_SHORTCUT_LABELS[action]}
    </kbd>
  )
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

function prioritizedNotes(
  evaluation: ExecutionEvaluation,
  categories: Map<string, PracticeOccurrenceCategory>,
): NoteEvaluation[] {
  return evaluation.notes.filter((note) => categories.has(note.id)).slice(0, 3)
}

function categoryMap(occurrences: readonly PracticeOccurrence[]) {
  return new Map(occurrences.map((occurrence) => [occurrence.noteId, occurrence.category]))
}

function FeedbackLimited({
  evaluation,
  availability,
}: {
  evaluation: ExecutionEvaluation | null
  availability: PracticeFeedbackAvailability
}) {
  if (availability === 'none' || !evaluation) {
    return (
      <p className="practice-panel__hint">
        Ainda não há captura suficiente para diagnosticar este trecho com segurança.
      </p>
    )
  }
  return (
    <div className="practice-panel__feedback practice-panel__feedback--limited" role="status">
      <strong>Dados insuficientes para diagnosticar este trecho</strong>
      <p>
        Cobertura de pitch: {percent(evaluation.summary.captureCoverageRatio)} · Notas confiáveis:{' '}
        {evaluation.summary.reliableNotes} de {evaluation.summary.referenceNotes}
      </p>
      <p className="practice-panel__hint">
        Sem cobertura suficiente não há diagnóstico definitivo. Repita o trecho ou ajuste os
        limites.
      </p>
    </div>
  )
}

function PracticeFeedback({
  evaluation,
  referenceAvailable,
  hasTake,
  live,
}: {
  evaluation: ExecutionEvaluation | null
  referenceAvailable: boolean
  hasTake: boolean
  live: boolean
}) {
  const availability = practiceFeedbackAvailability(evaluation, {
    hasTake,
    referenceAvailable,
  })
  // Derivado do diagnóstico já calculado; não roda de novo a cada playhead.
  const derived = useMemo(() => {
    if (!evaluation) {
      return {
        counts: null,
        categoryByNote: new Map<string, PracticeOccurrenceCategory>(),
        notes: [] as NoteEvaluation[],
      }
    }
    const occurrences = practiceOccurrences(evaluation)
    const categoryByNote = categoryMap(occurrences)
    return {
      counts: occurrenceCounts(occurrences),
      categoryByNote,
      notes: prioritizedNotes(evaluation, categoryByNote),
    }
  }, [evaluation])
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
  if (availability !== 'available') {
    return <FeedbackLimited evaluation={evaluation} availability={availability} />
  }
  if (!evaluation) return null

  const { summary, pitch, rhythm, stability } = evaluation
  const { counts, categoryByNote, notes } = derived
  const categories = counts
    ? (Object.entries(counts) as [PracticeOccurrenceCategory, number][]).filter(
        ([, count]) => count > 0,
      )
    : []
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
      {categories.length > 0 && (
        <p className="practice-panel__categories">
          <strong>Prioridades:</strong>{' '}
          {categories
            .map(([category, count]) => `${count} ${PRACTICE_OCCURRENCE_LABELS[category]}`)
            .join(' · ')}
        </p>
      )}
      {(pitch.octaveNotes > 0 || pitch.omittedNotes > 0 || pitch.extraNotes > 0) && (
        <p className="practice-panel__counts">
          {pitch.octaveNotes > 0 && `${pitch.octaveNotes} com diferença de oitava`}
          {pitch.octaveNotes > 0 && (pitch.omittedNotes > 0 || pitch.extraNotes > 0) && ' · '}
          {pitch.omittedNotes > 0 && `${pitch.omittedNotes} sem pitch`}
          {pitch.omittedNotes > 0 && pitch.extraNotes > 0 && ' · '}
          {pitch.extraNotes > 0 && `${pitch.extraNotes} adicional(is)`}
        </p>
      )}
      {notes.length > 0 ? (
        <div className="practice-panel__notes">
          <h4>Pontos a observar</h4>
          <ul>
            {notes.map((note) => {
              const category = categoryByNote.get(note.id)
              return (
                <li key={note.id}>
                  <span
                    className="practice-panel__note-dot"
                    style={{ background: EVALUATION_TONE_COLORS[evaluationTone(note)] }}
                    aria-hidden="true"
                  />
                  <strong>
                    {note.reference?.label ?? note.captured?.label ?? 'Sem referência'}
                  </strong>
                  <span>
                    {category ? `${PRACTICE_OCCURRENCE_LABELS[category]} · ` : ''}
                    {EVALUATION_STATUS_LABELS[note.status]} ·{' '}
                    {EVALUATION_REASON_LABELS[note.reason]}
                  </span>
                </li>
              )
            })}
          </ul>
          {evaluation.notes.length - notes.length > 0 && (
            <p className="practice-panel__hint">
              O detalhe completo das demais notas fica na revisão da execução.
            </p>
          )}
        </div>
      ) : (
        <p className="practice-panel__hint">
          Nenhum ponto prioritário neste trecho; o detalhe completo continua na revisão.
        </p>
      )}
      {stability.vibratoNotes > 0 && (
        <p className="practice-panel__hint">
          Vibrato foi identificado em {stability.vibratoNotes} nota(s) e não é tratado como erro.
        </p>
      )}
      <p className="practice-panel__hint">
        Diferenças de oitava são mostradas sem correção automática da frequência capturada.
      </p>
      {live && (
        <p className="practice-panel__hint practice-panel__live">
          O retorno acompanha a prática e é atualizado durante a reprodução, sem interromper o
          canto.
        </p>
      )}
    </div>
  )
}

function OccurrenceNavigation({
  occurrences,
  activeOccurrenceId,
  active,
  hasTake,
  playing,
  referenceAvailable,
  onNavigate,
  onPractice,
}: {
  occurrences: readonly PracticeOccurrence[]
  activeOccurrenceId: string | null
  active: boolean
  hasTake: boolean
  playing: boolean
  referenceAvailable: boolean
  onNavigate: (direction: -1 | 1) => void
  onPractice: (occurrence: PracticeOccurrence) => void
}) {
  const activeIndex = occurrences.findIndex((occurrence) => occurrence.id === activeOccurrenceId)
  const current = activeIndex >= 0 ? occurrences[activeIndex] : null
  const message = !hasTake
    ? 'Finalize uma execução para navegar pelas regiões que precisam de atenção.'
    : playing
      ? 'Pause a reprodução para atualizar as ocorrências sem recarregar o diagnóstico.'
      : !referenceAvailable
        ? 'A referência não tem notas analisadas para orientar a navegação.'
        : occurrences.length === 0
          ? 'Nenhuma região com diagnóstico relevante foi encontrada nesta execução.'
          : 'Use os botões ou as teclas [ e ] para destacar uma ocorrência no piano roll.'

  return (
    <section className="practice-panel__occurrences" aria-label="Regiões para praticar">
      <div className="practice-panel__occurrences-head">
        <h4>Regiões para praticar</h4>
        <span>
          {occurrences.length === 0
            ? 'sem ocorrências'
            : `${occurrences.length} ocorrência${occurrences.length === 1 ? '' : 's'}`}
        </span>
      </div>
      <div className="practice-panel__occurrence-nav">
        <button
          className="studio-icon-button"
          type="button"
          title={PRACTICE_SHORTCUT_HINTS.previousOccurrence}
          aria-label="Ocorrência anterior"
          disabled={occurrences.length === 0}
          onClick={() => onNavigate(-1)}
        >
          <Shortcut action="previousOccurrence" />
        </button>
        <div className="practice-panel__occurrence-current">
          {current ? (
            <>
              <strong>
                {activeIndex + 1} de {occurrences.length}
              </strong>
              <span>
                {PRACTICE_OCCURRENCE_LABELS[current.category]} · {current.label}
              </span>
              <span>
                {formatStudioTime(current.startSeconds, true)} –{' '}
                {formatStudioTime(current.endSeconds, true)}
              </span>
            </>
          ) : (
            <span>{message}</span>
          )}
        </div>
        <button
          className="studio-icon-button"
          type="button"
          title={PRACTICE_SHORTCUT_HINTS.nextOccurrence}
          aria-label="Próxima ocorrência"
          disabled={occurrences.length === 0}
          onClick={() => onNavigate(1)}
        >
          <Shortcut action="nextOccurrence" />
        </button>
      </div>
      {current && (
        <>
          <p className="practice-panel__occurrence-detail">{current.detail}</p>
          <button
            className="studio-action studio-action--minimal"
            type="button"
            onClick={() => onPractice(current)}
          >
            {active ? 'Reiniciar esta região' : 'Praticar esta região'}
            <Shortcut action="start" />
          </button>
        </>
      )}
    </section>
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
  playing,
  hasTake,
  feedback,
  referenceAvailable,
  practiceRanges,
  equivalentAttemptCount,
  occurrences,
  activeOccurrenceId,
  onConfig,
  onStart,
  onEnd,
  onNavigateOccurrence,
  onPracticeOccurrence,
  onSelectExecution,
  onShowEvolution,
  evolutionOpen,
}: PracticePanelProps) {
  const mixedRanges = practiceRanges.length > 1
  const singleRange = practiceRanges.length === 1
  return (
    <aside className="practice-panel" aria-label="Prática por trecho">
      <div className="practice-panel__header">
        <h2>Prática por trecho</h2>
        {config && (
          <span className="practice-panel__source">{PRACTICE_SOURCE_LABELS[config.source]}</span>
        )}
      </div>
      {config ? (
        <>
          <p className="practice-panel__bounds">
            {formatStudioTime(config.startSeconds, true)} –{' '}
            {formatStudioTime(config.endSeconds, true)}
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
              onCommit={(seconds) =>
                onConfig(adjustPracticeBoundary(config, 'end', seconds, duration))
              }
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
            <Shortcut action="toggleRepeat" />
          </label>
          <div className="practice-panel__actions">
            <button
              className="studio-action studio-action--primary"
              type="button"
              onClick={() => onStart(config)}
            >
              {active ? 'Reiniciar trecho' : hasTake ? 'Praticar de novo' : 'Iniciar prática'}
              <Shortcut action={active ? 'restart' : 'start'} />
            </button>
            {active && (
              <button className="studio-action" type="button" onClick={onEnd}>
                Encerrar prática
                <Shortcut action="end" />
              </button>
            )}
          </div>
          {config.repeat && (
            <p className="practice-panel__hint">
              A repetição recria a passagem a cada volta, sem ligar o fim ao início.
            </p>
          )}
        </>
      ) : (
        <p className="practice-panel__hint">
          Selecione uma nota, várias notas consecutivas (Shift+clique ou Shift+setas), arraste sobre
          a grade ou use um diagnóstico para praticar apenas esse trecho. Durante a prática, Espaço
          pausa ou retoma pelo transporte existente.
        </p>
      )}
      <OccurrenceNavigation
        occurrences={occurrences}
        activeOccurrenceId={activeOccurrenceId}
        active={active}
        hasTake={hasTake}
        playing={playing}
        referenceAvailable={referenceAvailable}
        onNavigate={onNavigateOccurrence}
        onPractice={onPracticeOccurrence}
      />
      {config && (
        <PracticeFeedback
          evaluation={feedback}
          hasTake={hasTake}
          referenceAvailable={referenceAvailable}
          live={active && playing}
        />
      )}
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
      {hasTake && !active && (
        <button
          className="studio-action studio-action--minimal"
          type="button"
          onClick={onSelectExecution}
        >
          Revisar execução inteira
        </button>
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
      <p className="practice-panel__shortcuts">
        Atalhos: <Shortcut action="start" /> iniciar/reiniciar ·{' '}
        <Shortcut action="togglePlayback" /> pausar/retomar · <Shortcut action="restart" />{' '}
        reiniciar · <Shortcut action="end" /> encerrar · <Shortcut action="toggleRepeat" />{' '}
        repetição
      </p>
    </aside>
  )
}
