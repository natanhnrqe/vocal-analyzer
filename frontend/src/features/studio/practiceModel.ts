import type { PianoRollNote } from '../library/pianoRollModel.ts'
import type { ExecutionEvaluation } from './musicalEvaluation.ts'
import type { PlaybackExcerpt } from './sessionTiming.ts'

/** Menor trecho que ainda permite uma passagem e avaliação confiável. */
export const MIN_PRACTICE_SECONDS = 0.12

/** Duas tentativas são do mesmo trecho quando os limites coincidem dentro disto. */
export const PRACTICE_REGION_TOLERANCE_SECONDS = 0.05

export type PracticeSource = 'note' | 'notes' | 'selection' | 'diagnostic' | 'manual'

export interface PracticeRegion {
  startSeconds: number
  endSeconds: number
}

export interface PracticeConfig extends PracticeRegion {
  repeat: boolean
  source: PracticeSource
}

export interface PracticeConfigOptions {
  repeat?: boolean
  source?: PracticeSource
}

export const PRACTICE_SOURCE_LABELS: Record<PracticeSource, string> = {
  note: 'nota selecionada',
  notes: 'notas consecutivas',
  selection: 'seleção na grade',
  diagnostic: 'diagnóstico da nota',
  manual: 'limites ajustados',
}

function finite(value: number) {
  return Number.isFinite(value) ? value : 0
}

/** Recorta um trecho aos limites da referência, sem aceitar duração vazia. */
export function normalizePracticeRegion(
  region: PracticeRegion,
  duration: number,
  minimumSeconds = MIN_PRACTICE_SECONDS,
): PracticeRegion | null {
  if (!Number.isFinite(region.startSeconds) || !Number.isFinite(region.endSeconds)) return null
  const total = Math.max(0, finite(duration))
  const startSeconds = Math.min(total, Math.max(0, region.startSeconds))
  const endSeconds = Math.min(total, Math.max(0, region.endSeconds))
  if (endSeconds - startSeconds < minimumSeconds) return null
  return { startSeconds, endSeconds }
}

export function regionFromNote(note: Pick<PianoRollNote, 'startSeconds' | 'endSeconds'>) {
  return { startSeconds: note.startSeconds, endSeconds: note.endSeconds }
}

type NoteLike = Pick<PianoRollNote, 'id' | 'startSeconds' | 'endSeconds'>

/** Intervalo que cobre uma nota ou várias notas selecionadas. */
export function regionFromNotes(
  notes: readonly NoteLike[],
  noteIds?: readonly string[],
): PracticeRegion | null {
  const ids = noteIds ? new Set(noteIds) : null
  const selected = ids ? notes.filter((note) => ids.has(note.id)) : [...notes]
  if (selected.length === 0) return null
  return {
    startSeconds: Math.min(...selected.map((note) => note.startSeconds)),
    endSeconds: Math.max(...selected.map((note) => note.endSeconds)),
  }
}

/** Notas entre dois IDs na ordem da referência; não inclui notas fora do intervalo. */
export function consecutiveNoteRegion(
  notes: readonly NoteLike[],
  firstId: string,
  lastId: string,
): PracticeRegion | null {
  const first = notes.findIndex((note) => note.id === firstId)
  const last = notes.findIndex((note) => note.id === lastId)
  if (first < 0 || last < 0) return null
  const from = Math.min(first, last)
  const to = Math.max(first, last)
  return regionFromNotes(notes.slice(from, to + 1))
}

/** IDs das notas entre duas pontas, na ordem em que aparecem na referência. */
export function consecutiveNoteIds(
  notes: readonly Pick<PianoRollNote, 'id'>[],
  firstId: string,
  lastId: string,
): string[] {
  const first = notes.findIndex((note) => note.id === firstId)
  const last = notes.findIndex((note) => note.id === lastId)
  if (first < 0 || last < 0) return []
  const from = Math.min(first, last)
  const to = Math.max(first, last)
  return notes.slice(from, to + 1).map((note) => note.id)
}

/** O trecho diagnosticado; uma nota específica tem prioridade sobre a janela. */
export function regionFromEvaluation(
  evaluation: Pick<ExecutionEvaluation, 'startSeconds' | 'endSeconds' | 'notes'>,
  noteId?: string | null,
): PracticeRegion {
  const note = noteId ? evaluation.notes.find((item) => item.id === noteId) : undefined
  if (note?.reference) {
    return { startSeconds: note.reference.startSeconds, endSeconds: note.reference.endSeconds }
  }
  if (note?.captured) {
    return { startSeconds: note.captured.startSeconds, endSeconds: note.captured.endSeconds }
  }
  return { startSeconds: evaluation.startSeconds, endSeconds: evaluation.endSeconds }
}

export function createPracticeConfig(
  region: PracticeRegion,
  duration: number,
  options: PracticeConfigOptions = {},
): PracticeConfig | null {
  const normalized = normalizePracticeRegion(region, duration)
  if (!normalized) return null
  return {
    ...normalized,
    repeat: options.repeat ?? false,
    source: options.source ?? 'manual',
  }
}

/** Move um limite sem cruzar o outro nem sair da referência. */
export function adjustPracticeBoundary(
  config: PracticeConfig,
  edge: 'start' | 'end',
  seconds: number,
  duration: number,
): PracticeConfig {
  const total = Math.max(0, finite(duration))
  if (edge === 'start') {
    const startSeconds = Math.min(
      Math.max(0, finite(seconds)),
      Math.max(0, Math.min(total, config.endSeconds) - MIN_PRACTICE_SECONDS),
    )
    return { ...config, startSeconds }
  }
  const endSeconds = Math.max(
    Math.min(total, finite(seconds)),
    Math.min(total, config.startSeconds + MIN_PRACTICE_SECONDS),
  )
  return { ...config, endSeconds }
}

/** Configuração que o transporte e a captura recebem, sem alterar frequências. */
export function practiceExcerpt(config: PracticeConfig): PlaybackExcerpt {
  return {
    start: config.startSeconds,
    end: config.endSeconds,
    repeat: config.repeat,
  }
}

export function samePracticeRegion(
  first: PracticeRegion | null | undefined,
  second: PracticeRegion | null | undefined,
  tolerance = PRACTICE_REGION_TOLERANCE_SECONDS,
): boolean {
  if (!first || !second) return false
  return (
    Math.abs(first.startSeconds - second.startSeconds) <= tolerance &&
    Math.abs(first.endSeconds - second.endSeconds) <= tolerance
  )
}

/**
 * Um valor só é associado à execução quando todos os usos do trecho são
 * equivalentes. Tentativas com trechos misturados ficam sem associação em vez
 * de receberem um rótulo falso.
 */
export function singlePracticeRange(
  ranges: readonly PracticeRegion[],
  tolerance = PRACTICE_REGION_TOLERANCE_SECONDS,
): PracticeRegion | null {
  if (ranges.length === 0) return null
  const first = ranges[0]
  return ranges.every((region) => samePracticeRegion(first, region, tolerance))
    ? { startSeconds: first.startSeconds, endSeconds: first.endSeconds }
    : null
}

export function practiceRangeOf(take: {
  practice_start_seconds?: number | null
  practice_end_seconds?: number | null
}): PracticeRegion | null {
  const startSeconds = take.practice_start_seconds
  const endSeconds = take.practice_end_seconds
  if (startSeconds === null || startSeconds === undefined) return null
  if (endSeconds === null || endSeconds === undefined) return null
  if (!Number.isFinite(startSeconds) || !Number.isFinite(endSeconds)) return null
  if (endSeconds <= startSeconds) return null
  return { startSeconds, endSeconds }
}
