import type { VocalTakeDetail, VocalTakeSummary } from '../../types/take.ts'
import { formatDuration } from '../library/referenceFormat.ts'
import { practiceRangeOf } from './practiceModel.ts'
import { formatStudioTime } from './studioRollCanvas.ts'

const dateFormat = new Intl.DateTimeFormat('pt-BR', {
  dateStyle: 'short',
  timeStyle: 'short',
})

export function formatTakeDate(createdAt: string): string {
  const date = new Date(createdAt)
  return Number.isNaN(date.getTime()) ? 'Data desconhecida' : dateFormat.format(date)
}

export function formatTakeSummary(take: VocalTakeSummary): string {
  const passes = take.pass_count === 1 ? '1 passagem' : `${take.pass_count} passagens`
  const parts = [
    formatDuration(take.duration_seconds),
    passes,
    `${take.voiced_sample_count} de ${take.sample_count} amostras com pitch`,
  ]
  if (take.gap_count > 0) {
    parts.push(take.gap_count === 1 ? '1 lacuna' : `${take.gap_count} lacunas`)
  }
  const practice = practiceRangeOf(take)
  if (practice) {
    parts.push(
      `trecho ${formatStudioTime(practice.startSeconds, true)} – ${formatStudioTime(practice.endSeconds, true)}`,
    )
  }
  return parts.join(' · ')
}

export function addTakeSummary(
  takes: readonly VocalTakeSummary[],
  detail: VocalTakeDetail,
): VocalTakeSummary[] {
  const summary: VocalTakeSummary = {
    id: detail.id,
    reference_id: detail.reference_id,
    name: detail.name,
    created_at: detail.created_at,
    duration_seconds: detail.duration_seconds,
    pass_count: detail.pass_count,
    sample_count: detail.sample_count,
    voiced_sample_count: detail.voiced_sample_count,
    gap_count: detail.gap_count,
    schema_version: detail.schema_version,
    practice_start_seconds: detail.practice_start_seconds,
    practice_end_seconds: detail.practice_end_seconds,
  }
  return [summary, ...takes.filter((take) => take.id !== detail.id)]
}

export function removeTakeSummary(
  takes: readonly VocalTakeSummary[],
  takeId: string,
): VocalTakeSummary[] {
  return takes.filter((take) => take.id !== takeId)
}

/** Mantém no máximo duas execuções selecionadas para comparação. */
export function toggleTakeComparison(selected: readonly string[], takeId: string): string[] {
  if (selected.includes(takeId)) return selected.filter((id) => id !== takeId)
  return [...selected, takeId].slice(-2)
}

export function comparisonPair(selected: readonly string[]): [string, string] | null {
  return selected.length === 2 ? [selected[0], selected[1]] : null
}
