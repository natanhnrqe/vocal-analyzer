/** Rótulos e sobreposição de notas usados no relatório de comparação. */

import type { ComparisonResult, NoteVerdict } from '../../types/comparison'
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

/**
 * Constrói as notas do piano roll: a referência aparece ao fundo e a execução
 * por cima, colorida pelo veredito. Notas faltantes ficam tracejadas.
 */
export function buildComparisonOverlay(result: ComparisonResult): PianoRollNote[] {
  const referenceVerdicts = new Map<string, NoteVerdict>()
  const userVerdicts = new Map<string, NoteVerdict>()
  for (const assessment of result.assessments) {
    if (assessment.reference_note_id !== null) {
      referenceVerdicts.set(assessment.reference_note_id, assessment.verdict)
    }
    if (assessment.user_note_id !== null) {
      userVerdicts.set(assessment.user_note_id, assessment.verdict)
    }
  }

  const overlay: PianoRollNote[] = []
  for (const note of result.reference_notes) {
    const verdict = referenceVerdicts.get(note.id)
    overlay.push({
      id: `reference-${note.id}`,
      midi: note.midi,
      startSeconds: note.start_seconds,
      endSeconds: note.end_seconds,
      tone: verdict === 'missed' ? 'missed' : 'reference',
      dashed: verdict === 'missed',
    })
  }
  for (const note of result.user_notes) {
    const verdict = userVerdicts.get(note.id) ?? 'extra'
    overlay.push({
      id: `execution-${note.id}`,
      midi: note.midi,
      startSeconds: note.start_seconds,
      endSeconds: note.end_seconds,
      tone: verdict,
    })
  }
  return overlay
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

export function noteLabel(midi: number | null): string {
  if (midi === null) return '—'
  const names = ['C', 'C♯', 'D', 'D♯', 'E', 'F', 'F♯', 'G', 'G♯', 'A', 'A♯', 'B']
  return names[((midi % 12) + 12) % 12] + (Math.floor(midi / 12) - 1)
}
