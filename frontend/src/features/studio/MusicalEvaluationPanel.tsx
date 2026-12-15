import {
  EVALUATION_REASON_LABELS,
  EVALUATION_STATUS_LABELS,
  EVALUATION_TONE_COLORS,
  evaluationTone,
  type ExecutionEvaluation,
  type NoteEvaluation,
} from './musicalEvaluation'
import { formatStudioTime } from './studioRollCanvas'

interface MusicalEvaluationProps {
  evaluation: ExecutionEvaluation
  selectedNoteId?: string | null
  onSelectNote?: (noteId: string | null) => void
}

const centsFormat = new Intl.NumberFormat('pt-BR', { maximumFractionDigits: 0 })
const hzFormat = new Intl.NumberFormat('pt-BR', {
  minimumFractionDigits: 1,
  maximumFractionDigits: 1,
})
const msFormat = new Intl.NumberFormat('pt-BR', { maximumFractionDigits: 0 })
const ratioFormat = new Intl.NumberFormat('pt-BR', {
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
})
const secondsFormat = new Intl.NumberFormat('pt-BR', { maximumFractionDigits: 2 })

function signed(value: number, suffix: string, digits = 0) {
  const rounded = digits > 0 ? Number(value.toFixed(digits)) : Math.round(value)
  return `${rounded > 0 ? '+' : ''}${rounded}${suffix}`
}

function percent(value: number) {
  return `${Math.round(value * 100)}%`
}

function durationLabel(note: NoteEvaluation) {
  if (note.status === 'extra') {
    return note.captured
      ? `${formatStudioTime(note.captured.startSeconds, true)} – ${formatStudioTime(note.captured.endSeconds, true)}`
      : '—'
  }
  return note.reference
    ? `${formatStudioTime(note.reference.startSeconds, true)} – ${formatStudioTime(note.reference.endSeconds, true)}`
    : '—'
}

function noteTitle(note: NoteEvaluation) {
  if (note.status === 'extra') return note.captured?.label ?? 'Sem referência'
  return note.reference?.label ?? '—'
}

function SummaryCounts({ evaluation }: { evaluation: ExecutionEvaluation }) {
  const { pitch, summary } = evaluation
  const items = [
    ['Correspondentes', pitch.matchedNotes, 'in_tune'],
    ['Oitava', pitch.octaveNotes, 'octave'],
    ['Nota diferente', pitch.differentNotes, 'different'],
    ['Sem pitch', pitch.omittedNotes, 'omitted'],
    ['Adicionais', pitch.extraNotes, 'extra'],
    ['Ambíguas', pitch.ambiguousNotes, 'ambiguous'],
    ['Não avaliáveis', pitch.notEvaluableNotes, 'not_evaluable'],
  ] as const
  return (
    <div className="musical-evaluation__counts">
      {items.map(([label, count, tone]) => (
        <span
          key={label}
          className="musical-evaluation__count"
          style={{ borderInlineStartColor: EVALUATION_TONE_COLORS[tone] }}
        >
          <strong>{count}</strong>
          <span>{label}</span>
        </span>
      ))}
      <span className="musical-evaluation__coverage">
        {summary.referenceNotes} nota(s) de referência · {percent(summary.noteCoverageRatio)} com
        correspondência confiável
      </span>
    </div>
  )
}

function MetricGrid({ evaluation }: { evaluation: ExecutionEvaluation }) {
  const { pitch, rhythm, stability } = evaluation
  return (
    <dl className="musical-evaluation__metrics">
      <div>
        <dt>Desvio mediano</dt>
        <dd>{pitch.medianCents === null ? '—' : signed(pitch.medianCents, ' ¢')}</dd>
      </div>
      <div>
        <dt>Desvio absoluto</dt>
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
        <dt>Tendência</dt>
        <dd>
          {pitch.matchedNotes === 0
            ? '—'
            : `${pitch.aboveCount} acima · ${pitch.belowCount} abaixo · ${pitch.inTuneCount} dentro`}
        </dd>
      </div>
      <div>
        <dt>Início mediano</dt>
        <dd>
          {rhythm.medianOnsetOffsetMs === null
            ? '—'
            : `${signed(rhythm.medianOnsetOffsetMs, ' ms')}${
                rhythm.medianOnsetOffsetBeats === null
                  ? ''
                  : ` · ${signed(rhythm.medianOnsetOffsetBeats, ' bat', 2)}`
              }`}
        </dd>
      </div>
      <div>
        <dt>Início (antecipado/atrasado)</dt>
        <dd>
          {rhythm.measuredNotes === 0
            ? '—'
            : `${rhythm.earlyCount} antecipado(s) · ${rhythm.lateCount} atrasado(s) · ${rhythm.onTimeCount} no tempo`}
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
        <dt>Sustentação</dt>
        <dd>
          {rhythm.measuredNotes === 0
            ? '—'
            : `${rhythm.sustainedCount} sustentada(s) · ${rhythm.interruptedCount} interrompida(s)`}
        </dd>
      </div>
      <div>
        <dt>Estabilidade mediana</dt>
        <dd>
          {stability.medianStabilityCents === null
            ? '—'
            : `± ${hzFormat.format(stability.medianStabilityCents)} ¢`}
        </dd>
      </div>
      <div>
        <dt>Vibrato / mudanças bruscas</dt>
        <dd>
          {stability.measuredNotes === 0
            ? '—'
            : `${stability.vibratoNotes} com vibrato · ${stability.abruptChangeNotes} com salto`}
        </dd>
      </div>
      <div>
        <dt>Duração analisável</dt>
        <dd>
          {secondsFormat.format(evaluation.summary.captureSeconds)} s de captura ·{' '}
          {percent(evaluation.summary.captureCoverageRatio)} do trecho
        </dd>
      </div>
      <div>
        <dt>BPM</dt>
        <dd>
          {rhythm.beatMs === null
            ? 'não informado'
            : `${msFormat.format(rhythm.beatMs)} ms por batida`}
        </dd>
      </div>
    </dl>
  )
}

function NoteDetails({ note }: { note: NoteEvaluation }) {
  const { reference, captured, pitch, rhythm, stability } = note
  return (
    <dl className="musical-evaluation__note-values">
      <div>
        <dt>Correspondência</dt>
        <dd>
          {reference
            ? `${reference.label} · ${hzFormat.format(reference.frequencyHz)} Hz`
            : 'sem nota de referência'}
          {captured ? ` → ${captured.label} · ${hzFormat.format(captured.medianHz)} Hz` : ''}
        </dd>
      </div>
      {pitch ? (
        <>
          <div>
            <dt>Afinação</dt>
            <dd>
              {signed(pitch.cents, ' ¢')} ({signed(pitch.p10Cents, ' ¢')} a{' '}
              {signed(pitch.p90Cents, ' ¢')})
            </dd>
          </div>
          <div>
            <dt>Oitava</dt>
            <dd>
              {pitch.octaveDifference === null
                ? 'não consistente'
                : pitch.octaveDifference === 0
                  ? 'mesma oitava'
                  : `${pitch.octaveDifference > 0 ? '+' : ''}${pitch.octaveDifference} oitava(s)`}
            </dd>
          </div>
        </>
      ) : null}
      {rhythm ? (
        <>
          <div>
            <dt>Início</dt>
            <dd>
              {signed(rhythm.onsetOffsetMs, ' ms')}
              {rhythm.onsetOffsetBeats === null
                ? ''
                : ` · ${signed(rhythm.onsetOffsetBeats, ' bat', 2)}`}{' '}
              (
              {rhythm.onset === 'early'
                ? 'antecipado'
                : rhythm.onset === 'late'
                  ? 'atrasado'
                  : 'no tempo'}
              )
            </dd>
          </div>
          <div>
            <dt>Duração</dt>
            <dd>
              {signed(rhythm.durationDeltaMs, ' ms')} · {ratioFormat.format(rhythm.durationRatio)}×
              {rhythm.interrupted ? ' · interrompida' : rhythm.sustained ? ' · sustentada' : ''}
            </dd>
          </div>
        </>
      ) : null}
      {stability ? (
        <div>
          <dt>Estabilidade</dt>
          <dd>
            ± {hzFormat.format(stability.stabilityCents)} ¢ · desvio mediano{' '}
            {hzFormat.format(stability.medianDeviationCents)} ¢ · dispersão{' '}
            {hzFormat.format(stability.dispersionCents)} ¢{stability.vibrato ? ' · vibrato' : ''}
            {stability.abruptChangeCents !== null
              ? ` · salto de ${hzFormat.format(stability.abruptChangeCents)} ¢`
              : ''}
          </dd>
        </div>
      ) : null}
      <div>
        <dt>Confiança</dt>
        <dd>{note.confidence === null ? '—' : percent(note.confidence)}</dd>
      </div>
      <div>
        <dt>Cobertura da nota</dt>
        <dd>{percent(note.coverageRatio)}</dd>
      </div>
      <div>
        <dt>Justificativa</dt>
        <dd>{note.explanation}</dd>
      </div>
    </dl>
  )
}

function NoteRow({
  note,
  selected,
  onSelectNote,
}: {
  note: NoteEvaluation
  selected: boolean
  onSelectNote?: (noteId: string | null) => void
}) {
  const tone = evaluationTone(note)
  return (
    <li className={selected ? 'musical-evaluation__note is-selected' : 'musical-evaluation__note'}>
      <details open={selected}>
        <summary>
          <span
            className="musical-evaluation__note-dot"
            style={{ background: EVALUATION_TONE_COLORS[tone] }}
            aria-hidden="true"
          />
          <strong>{noteTitle(note)}</strong>
          <span className="musical-evaluation__note-status">
            {EVALUATION_STATUS_LABELS[note.status]} · {EVALUATION_REASON_LABELS[note.reason]}
          </span>
          <span className="musical-evaluation__note-time">{durationLabel(note)}</span>
        </summary>
        <NoteDetails note={note} />
        {note.reference && onSelectNote && (
          <button
            className="studio-action studio-action--minimal"
            type="button"
            onClick={() => onSelectNote(selected ? null : note.reference!.id)}
          >
            {selected ? 'Limpar seleção da nota' : 'Selecionar nota no piano roll'}
          </button>
        )}
      </details>
    </li>
  )
}

/**
 * Diagnóstico musical explicável da região selecionada. Cada nota tem status e
 * justificativa próprios; o painel não produz nota final, ranking ou medalha.
 */
export function MusicalEvaluation({
  evaluation,
  selectedNoteId = null,
  onSelectNote,
}: MusicalEvaluationProps) {
  return (
    <section className="musical-evaluation" aria-label="Avaliação musical da execução">
      <h4>Avaliação musical</h4>
      <SummaryCounts evaluation={evaluation} />
      {evaluation.warnings.length > 0 && (
        <ul className="musical-evaluation__warnings">
          {evaluation.warnings.map((warning) => (
            <li key={warning}>{warning}</li>
          ))}
        </ul>
      )}
      <MetricGrid evaluation={evaluation} />
      {evaluation.notes.length === 0 ? (
        <p className="execution-review__hint">
          Nenhuma nota de referência neste trecho; não há diagnóstico por nota.
        </p>
      ) : (
        <ul className="musical-evaluation__notes">
          {evaluation.notes.map((note) => (
            <NoteRow
              key={note.id}
              note={note}
              selected={note.reference?.id === selectedNoteId}
              onSelectNote={onSelectNote}
            />
          ))}
        </ul>
      )}
      <p className="execution-review__hint">
        Diagnósticos descritivos, sem nota final. Silêncio, baixa confiança e falha de captura não
        são tratados como erro; a frequência capturada nunca é corrigida ou deslocada de oitava.
      </p>
    </section>
  )
}
