import type { PianoRollPitchSample } from '../library/pianoRollModel.ts'
import type { VocalTakeDetail } from '../../types/take.ts'
import { analyzeExecutionRegion, type ExecutionRegionAnalysis } from './executionAnalysis.ts'
import { createSongTake } from './songTake.ts'
import { takePassesToLive } from './takeTransfer.ts'

/** Cores das duas execuções comparadas; não são usadas para ranquear. */
export const COMPARISON_COLORS = ['#1f63b5', '#a21caf'] as const

export interface ComparisonTake {
  id: string
  name: string
  color: string
  take: ReturnType<typeof createSongTake>
}

export interface ComparisonAnalysis {
  id: string
  name: string
  color: string
  analysis: ExecutionRegionAnalysis
}

export interface ComparisonRegion {
  startSeconds: number
  endSeconds: number
}

export interface ComparisonGap {
  startSeconds: number
  endSeconds: number
}

/**
 * Reconstrói as duas execuções persistidas para o mesmo piano roll. Nenhuma
 * amostra é descartada, deslocada de oitava ou realinhada por elasticidade.
 */
export function buildComparisonTakes(
  details: readonly [VocalTakeDetail, VocalTakeDetail],
): ComparisonTake[] {
  return details.map((detail, index) => {
    const take = createSongTake()
    take.load(takePassesToLive(detail))
    return {
      id: detail.id,
      name: detail.name,
      color: COMPARISON_COLORS[index],
      take,
    }
  })
}

/** Maior intervalo em que as duas execuções têm captura, sem alinhamento elástico. */
export function comparisonRegion(takes: readonly ComparisonTake[]): ComparisonRegion | null {
  if (takes.length !== 2) return null
  const ranges = takes.map((item) => item.take.passRanges())
  if (ranges.some((list) => list.length === 0)) return null
  const startSeconds = Math.max(...ranges.map((list) => list[0].startSeconds))
  const endSeconds = Math.min(...ranges.map((list) => list[list.length - 1].endSeconds))
  return endSeconds > startSeconds ? { startSeconds, endSeconds } : null
}

/** Métricas independentes para cada execução na mesma janela temporal. */
export function analyzeComparison(
  takes: readonly ComparisonTake[],
  startSeconds: number,
  endSeconds: number,
  reference: readonly PianoRollPitchSample[] = [],
): ComparisonAnalysis[] {
  return takes.map((item) => ({
    id: item.id,
    name: item.name,
    color: item.color,
    analysis: analyzeExecutionRegion(item.take, startSeconds, endSeconds, reference),
  }))
}

/** Lacunas de captura visíveis, usadas apenas para marcar o rodapé do roll. */
export function comparisonGaps(
  take: ComparisonTake,
  startSeconds: number,
  endSeconds: number,
): ComparisonGap[] {
  const gaps: ComparisonGap[] = []
  for (const region of take.take.region(startSeconds, endSeconds)) {
    for (const event of region.events) {
      if (event.type !== 'gap') continue
      const start = Math.max(event.startSeconds, startSeconds)
      const end = Math.min(event.endSeconds, endSeconds)
      if (end > start) gaps.push({ startSeconds: start, endSeconds: end })
    }
  }
  return gaps
}
