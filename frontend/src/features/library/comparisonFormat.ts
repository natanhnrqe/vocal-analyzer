/** Rótulos, associação e camadas usadas no relatório de comparação. */

import type {
  ComparisonAssessment,
  ComparisonNote,
  ComparisonResult,
  NoteVerdict,
} from '../../types/comparison'
import type { PianoRollNote } from './pianoRollModel'

export const VERDICT_LABELS: Record<NoteVerdict, string> = {
  correct: 'Correta',
  sharp: 'Aguda',
  flat: 'Grave',
  octave: 'Oitava',
  wrong_note: 'Nota errada',
  missed: 'Faltou',
  extra: 'Sobrou',
}

export const VERDICT_CLASS: Record<NoteVerdict, string> = {
  correct: 'positive',
  sharp: 'neutral',
  flat: 'neutral',
  octave: 'negative',
  wrong_note: 'negative',
  missed: 'negative',
  extra: 'neutral',
}

/** Ordem estável usada nas legendas de veredicto. */
export const VERDICT_ORDER: NoteVerdict[] = [
  'correct',
  'sharp',
  'flat',
  'octave',
  'wrong_note',
  'missed',
  'extra',
]

export type ComparisonSelectionKind = 'reference' | 'identified'

/** Índices por ID, nunca por posição no array. */
export interface ComparisonIndex {
  referenceNotes: Map<string, ComparisonNote>
  executionNotes: Map<string, ComparisonNote>
  assessmentsByReference: Map<string, ComparisonAssessment>
  assessmentsByExecution: Map<string, ComparisonAssessment>
}

export interface ComparisonLayers {
  /** Notas esperadas, desenhadas atrás da execução. */
  referenceNotes: PianoRollNote[]
  /** Notas identificadas na execução, coloridas pelo veredicto real. */
  executionNotes: PianoRollNote[]
  index: ComparisonIndex
}

export interface ComparisonSelection {
  kind: ComparisonSelectionKind
  reference: ComparisonNote | null
  execution: ComparisonNote | null
  assessment: ComparisonAssessment | null
}

export function indexComparison(result: ComparisonResult): ComparisonIndex {
  const referenceNotes = new Map<string, ComparisonNote>()
  for (const note of result.reference_notes) referenceNotes.set(note.id, note)
  const executionNotes = new Map<string, ComparisonNote>()
  for (const note of result.user_notes) executionNotes.set(note.id, note)

  const assessmentsByReference = new Map<string, ComparisonAssessment>()
  const assessmentsByExecution = new Map<string, ComparisonAssessment>()
  for (const assessment of result.assessments) {
    if (assessment.reference_note_id !== null) {
      assessmentsByReference.set(assessment.reference_note_id, assessment)
    }
    if (assessment.user_note_id !== null) {
      assessmentsByExecution.set(assessment.user_note_id, assessment)
    }
  }

  return { referenceNotes, executionNotes, assessmentsByReference, assessmentsByExecution }
}

/**
 * Constrói as duas camadas discretas do piano roll de comparação. As notas da
 * execução já vêm na linha do tempo da referência (o backend aplicou o
 * alinhamento); por isso não há deslocamento adicional aqui.
 */
export function buildComparisonLayers(result: ComparisonResult): ComparisonLayers {
  const index = indexComparison(result)

  const referenceNotes: PianoRollNote[] = result.reference_notes.map((note) => {
    const verdict = index.assessmentsByReference.get(note.id)?.verdict
    return {
      id: `reference-${note.id}`,
      sourceId: note.id,
      midi: note.midi,
      startSeconds: note.start_seconds,
      endSeconds: note.end_seconds,
      tone: 'reference',
      label: note.name + note.octave,
      dashed: verdict === 'missed',
      layer: 'reference',
      verdict,
      confidence: note.confidence,
    }
  })

  const executionNotes: PianoRollNote[] = result.user_notes.map((note) => {
    const verdict = index.assessmentsByExecution.get(note.id)?.verdict
    return {
      id: `execution-${note.id}`,
      sourceId: note.id,
      midi: note.midi,
      startSeconds: note.start_seconds,
      endSeconds: note.end_seconds,
      tone: verdict ?? 'user',
      label: note.name + note.octave,
      layer: 'identified',
      verdict,
      confidence: note.confidence,
    }
  })

  return { referenceNotes, executionNotes, index }
}

/**
 * Monta o detalhe de uma seleção a partir dos IDs do contrato. Uma nota
 * esperada sem execução vira `missed`; uma execução sem referência vira
 * `extra` — os dois lados continuam identificáveis.
 */
export function describeSelection(
  index: ComparisonIndex,
  kind: ComparisonSelectionKind,
  sourceId: string,
): ComparisonSelection | null {
  if (kind === 'reference') {
    const reference = index.referenceNotes.get(sourceId)
    if (!reference) return null
    const assessment = index.assessmentsByReference.get(sourceId) ?? null
    const execution =
      assessment?.user_note_id === null || assessment?.user_note_id === undefined
        ? null
        : (index.executionNotes.get(assessment.user_note_id) ?? null)
    return { kind, reference, execution, assessment }
  }

  const execution = index.executionNotes.get(sourceId)
  if (!execution) return null
  const assessment = index.assessmentsByExecution.get(sourceId) ?? null
  const reference =
    assessment?.reference_note_id === null || assessment?.reference_note_id === undefined
      ? null
      : (index.referenceNotes.get(assessment.reference_note_id) ?? null)
  return { kind, reference, execution, assessment }
}

export function formatScore(score: number): string {
  if (!Number.isFinite(score)) return '—'
  return `${score.toFixed(1)}%`
}

export function formatPercent(ratio: number): string {
  if (!Number.isFinite(ratio)) return '—'
  return `${Math.round(ratio * 100)}%`
}

export function formatCents(cents: number | null): string {
  if (cents === null || !Number.isFinite(cents)) return '—'
  const rounded = Math.round(cents)
  return `${rounded > 0 ? '+' : ''}${rounded} ¢`
}

export function formatSignedSeconds(seconds: number | null): string {
  if (seconds === null || !Number.isFinite(seconds)) return '—'
  const sign = seconds > 0 ? '+' : ''
  return `${sign}${seconds.toFixed(2)} s`
}

/** Variação percentual da duração executada em relação à esperada. */
export function formatDurationDelta(ratio: number | null): string {
  if (ratio === null || !Number.isFinite(ratio)) return '—'
  const delta = Math.round((ratio - 1) * 100)
  return `${delta > 0 ? '+' : ''}${delta}%`
}

export function formatTimeRange(start: number | null, end: number | null): string {
  if (start === null || end === null || !Number.isFinite(start) || !Number.isFinite(end)) {
    return '—'
  }
  return `${start.toFixed(2)}–${end.toFixed(2)} s`
}

export function noteLabel(midi: number | null): string {
  if (midi === null) return '—'
  const names = ['C', 'C♯', 'D', 'D♯', 'E', 'F', 'F♯', 'G', 'G♯', 'A', 'A♯', 'B']
  return names[((midi % 12) + 12) % 12] + (Math.floor(midi / 12) - 1)
}
