import {
  ABRUPT_CHANGE_CENTS,
  EVALUATION_REASON_LABELS,
  evaluationTone,
  type EvaluationThresholds,
  type EvaluationTone,
  type ExecutionEvaluation,
  type NoteEvaluation,
} from './musicalEvaluation.ts'
import type { PracticeRegion } from './practiceModel.ts'

/** Abaixo disto o retorno não permite uma conclusão confiável. */
export const MIN_FEEDBACK_CAPTURE_COVERAGE = 0.5

/** Categorias derivadas dos estados já produzidos pelo Marco 2.11. */
export type PracticeOccurrenceCategory =
  'pitch' | 'octave' | 'rhythm' | 'duration' | 'stability' | 'confidence' | 'coverage' | 'extra'

export interface PracticeOccurrence {
  id: string
  noteId: string
  category: PracticeOccurrenceCategory
  startSeconds: number
  endSeconds: number
  midi: number | null
  label: string
  detail: string
  tone: EvaluationTone
}

export type PracticeFeedbackAvailability = 'none' | 'limited' | 'available'

export const PRACTICE_OCCURRENCE_LABELS: Record<PracticeOccurrenceCategory, string> = {
  pitch: 'afinação',
  octave: 'oitava',
  rhythm: 'ritmo',
  duration: 'duração',
  stability: 'estabilidade',
  confidence: 'baixa confiança',
  coverage: 'cobertura',
  extra: 'nota adicional',
}

function signed(value: number, suffix: string) {
  const rounded = Math.round(value)
  return `${rounded > 0 ? '+' : ''}${rounded}${suffix}`
}

function percent(value: number) {
  return `${Math.round(value * 100)}%`
}

function noteRegion(note: NoteEvaluation): PracticeRegion | null {
  const startSeconds = note.reference?.startSeconds ?? note.captured?.startSeconds
  const endSeconds = note.reference?.endSeconds ?? note.captured?.endSeconds
  if (startSeconds === undefined || endSeconds === undefined || endSeconds <= startSeconds) {
    return null
  }
  return { startSeconds, endSeconds }
}

/**
 * Classifica uma nota usando somente os estados e limiares do Marco 2.11.
 * Notas correspondentes dentro da tolerância não viram ocorrência apenas por
 * estarem acima ou abaixo do centro; vibrato também não é tratado como erro.
 */
export function practiceOccurrenceCategory(
  note: NoteEvaluation,
  thresholds: EvaluationThresholds,
): PracticeOccurrenceCategory | null {
  if (
    note.status === 'octave' ||
    note.reason === 'octave_above' ||
    note.reason === 'octave_below' ||
    note.reason === 'inconsistent_octave' ||
    (note.pitch?.octaveDifference ?? 0) !== 0
  ) {
    return 'octave'
  }
  if (note.status === 'extra') return 'extra'
  if (
    note.status === 'different_note' ||
    note.reason === 'different_pitch' ||
    note.reason === 'outside_reference'
  ) {
    return 'pitch'
  }
  if (note.status === 'omitted' || note.reason === 'no_pitch') return 'coverage'
  if (
    note.status === 'ambiguous' ||
    note.status === 'not_evaluable' ||
    note.reason === 'low_confidence' ||
    note.reason === 'insufficient_samples' ||
    note.reason === 'partial_coverage' ||
    note.reason === 'capture_gap' ||
    note.reason === 'no_capture' ||
    (note.confidence !== null && note.confidence < thresholds.confidenceThreshold) ||
    (note.stability?.lowConfidenceRatio ?? 0) > 0.5
  ) {
    return 'confidence'
  }
  if (
    note.reason === 'unstable_pitch' ||
    (note.stability?.abruptChangeCents ?? 0) > ABRUPT_CHANGE_CENTS
  ) {
    return 'stability'
  }
  if (note.rhythm && (note.rhythm.onset !== 'on_time' || note.rhythm.interrupted)) {
    return 'rhythm'
  }
  if (note.rhythm && note.rhythm.duration !== 'similar') return 'duration'
  return null
}

function occurrenceDetail(note: NoteEvaluation, category: PracticeOccurrenceCategory) {
  switch (category) {
    case 'pitch':
      return note.pitch
        ? `${signed(note.pitch.cents, ' ¢')} da nota`
        : EVALUATION_REASON_LABELS[note.reason]
    case 'octave':
      return note.pitch?.octaveDifference === null || note.pitch?.octaveDifference === undefined
        ? EVALUATION_REASON_LABELS[note.reason]
        : `${note.pitch.octaveDifference > 0 ? '+' : ''}${note.pitch.octaveDifference} oitava(s), sem correção`
    case 'rhythm':
      return note.rhythm
        ? `${signed(note.rhythm.onsetOffsetMs, ' ms')} de início${note.rhythm.interrupted ? ' · interrompida' : ''}`
        : EVALUATION_REASON_LABELS[note.reason]
    case 'duration':
      return note.rhythm
        ? `${note.rhythm.durationRatio.toFixed(2)}× da duração de referência`
        : EVALUATION_REASON_LABELS[note.reason]
    case 'stability':
      return note.stability
        ? note.stability.abruptChangeCents !== null
          ? `mudança de ${Math.round(note.stability.abruptChangeCents)} ¢`
          : `oscilação de ± ${Math.round(note.stability.stabilityCents)} ¢`
        : EVALUATION_REASON_LABELS[note.reason]
    case 'confidence':
      return note.confidence === null
        ? EVALUATION_REASON_LABELS[note.reason]
        : `${percent(note.confidence)} de confiança`
    default:
      return EVALUATION_REASON_LABELS[note.reason]
  }
}

/** Ocorrências em ordem cronológica, sem ranking e sem novo cálculo de notas. */
export function practiceOccurrences(evaluation: ExecutionEvaluation): PracticeOccurrence[] {
  const occurrences: PracticeOccurrence[] = []
  for (const note of evaluation.notes) {
    const category = practiceOccurrenceCategory(note, evaluation.thresholds)
    if (!category) continue
    const region = noteRegion(note)
    if (!region) continue
    occurrences.push({
      id: `${note.id}:${category}`,
      noteId: note.id,
      category,
      startSeconds: region.startSeconds,
      endSeconds: region.endSeconds,
      midi: note.reference?.midi ?? (note.captured ? Math.round(note.captured.medianPitch) : null),
      label: note.reference?.label ?? note.captured?.label ?? 'sem referência',
      detail: occurrenceDetail(note, category),
      tone: evaluationTone(note),
    })
  }
  return occurrences.sort(
    (left, right) =>
      left.startSeconds - right.startSeconds ||
      left.endSeconds - right.endSeconds ||
      left.id.localeCompare(right.id),
  )
}

export function occurrenceRegion(occurrence: PracticeOccurrence): PracticeRegion {
  return { startSeconds: occurrence.startSeconds, endSeconds: occurrence.endSeconds }
}

/** Avança ou recua com volta ao início/fim, sem depender de ordenação externa. */
export function occurrenceStep(
  occurrences: readonly PracticeOccurrence[],
  currentId: string | null,
  direction: -1 | 1,
): { occurrence: PracticeOccurrence; index: number } | null {
  if (occurrences.length === 0) return null
  const current = currentId
    ? occurrences.findIndex((occurrence) => occurrence.id === currentId)
    : -1
  const index =
    current < 0
      ? direction > 0
        ? 0
        : occurrences.length - 1
      : (current + direction + occurrences.length) % occurrences.length
  return { occurrence: occurrences[index], index }
}

export function occurrenceCounts(
  occurrences: readonly PracticeOccurrence[],
): Record<PracticeOccurrenceCategory, number> {
  const counts: Record<PracticeOccurrenceCategory, number> = {
    pitch: 0,
    octave: 0,
    rhythm: 0,
    duration: 0,
    stability: 0,
    confidence: 0,
    coverage: 0,
    extra: 0,
  }
  for (const occurrence of occurrences) counts[occurrence.category]++
  return counts
}

/** Mesmo critério de suficiência usado no painel e na evolução. */
export function practiceFeedbackAvailability(
  evaluation: ExecutionEvaluation | null,
  options: { hasTake: boolean; referenceAvailable: boolean },
): PracticeFeedbackAvailability {
  if (!options.hasTake) return 'none'
  if (!options.referenceAvailable || !evaluation) return 'limited'
  if (
    evaluation.summary.referenceNotes === 0 ||
    evaluation.summary.captureCoverageRatio <
      (evaluation.thresholds.minCoverageRatio ?? MIN_FEEDBACK_CAPTURE_COVERAGE) ||
    evaluation.summary.reliableNotes === 0
  ) {
    return 'limited'
  }
  return 'available'
}
