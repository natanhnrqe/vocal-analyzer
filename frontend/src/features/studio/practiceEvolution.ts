import type { VocalTakeDetail, VocalTakeSummary } from '../../types/take.ts'
import type { PianoRollNote } from '../library/pianoRollModel.ts'
import { evaluateExecutionRegion, type ExecutionEvaluation } from './musicalEvaluation.ts'
import { practiceRangeOf, samePracticeRegion, type PracticeRegion } from './practiceModel.ts'
import { createSongTake } from './songTake.ts'
import { takePassesToLive } from './takeTransfer.ts'

/** Abaixo disto a tentativa não entra nos resumos agregados. */
export const MIN_EVOLUTION_CAPTURE_COVERAGE = 0.5

export interface PracticeEvolutionAttempt {
  id: string
  name: string
  createdAt: string
  evaluation: ExecutionEvaluation
  coverageSufficient: boolean
  insufficientReasons: string[]
}

export interface PracticeEvolutionRange {
  min: number | null
  max: number | null
}

export interface PracticeEvolution {
  region: PracticeRegion
  attempts: PracticeEvolutionAttempt[]
  attemptCount: number
  sufficientCount: number
  insufficientCount: number
  /** Ordem cronológica apenas; não indica que a última tentativa é melhor. */
  chronological: true
  coverage: PracticeEvolutionRange
  medianAbsCents: PracticeEvolutionRange
  p10Cents: PracticeEvolutionRange
  p90Cents: PracticeEvolutionRange
  onsetMs: PracticeEvolutionRange
  durationRatio: PracticeEvolutionRange
  stabilityCents: PracticeEvolutionRange
  octaveNotes: number
  omittedNotes: number
  extraNotes: number
  warning: string | null
}

function rangeOf(values: readonly (number | null)[]): PracticeEvolutionRange {
  const finite = values.filter((value): value is number => value !== null && Number.isFinite(value))
  if (finite.length === 0) return { min: null, max: null }
  return { min: Math.min(...finite), max: Math.max(...finite) }
}

/** Resumos que guardam o mesmo trecho praticado, dentro da tolerância. */
export function equivalentPracticeTakes(
  takes: readonly VocalTakeSummary[],
  region: PracticeRegion | null,
): VocalTakeSummary[] {
  if (!region) return []
  return takes.filter((take) => samePracticeRegion(practiceRangeOf(take), region))
}

export function buildPracticeEvolution(
  details: readonly VocalTakeDetail[],
  referenceNotes: readonly PianoRollNote[],
  region: PracticeRegion,
  options: { bpm?: number | null } = {},
): PracticeEvolution {
  const attempts = details
    .filter((detail) => samePracticeRegion(practiceRangeOf(detail), region))
    .map<PracticeEvolutionAttempt>((detail) => {
      const take = createSongTake()
      take.load(takePassesToLive(detail))
      const evaluation = evaluateExecutionRegion(
        take,
        referenceNotes,
        region.startSeconds,
        region.endSeconds,
        { bpm: options.bpm },
      )
      const insufficientReasons: string[] = []
      if (evaluation.summary.referenceNotes === 0) {
        insufficientReasons.push('sem notas de referência no trecho')
      }
      if (evaluation.summary.captureCoverageRatio < MIN_EVOLUTION_CAPTURE_COVERAGE) {
        insufficientReasons.push(
          `cobertura de pitch de ${Math.round(evaluation.summary.captureCoverageRatio * 100)}%`,
        )
      }
      if (evaluation.summary.reliableNotes === 0) {
        insufficientReasons.push('nenhuma nota com correspondência confiável')
      }
      return {
        id: detail.id,
        name: detail.name,
        createdAt: detail.created_at,
        evaluation,
        coverageSufficient: insufficientReasons.length === 0,
        insufficientReasons,
      }
    })
    .sort(
      (left, right) =>
        left.createdAt.localeCompare(right.createdAt) || left.id.localeCompare(right.id),
    )

  const sufficient = attempts.filter((attempt) => attempt.coverageSufficient)
  const insufficientCount = attempts.length - sufficient.length
  return {
    region,
    attempts,
    attemptCount: attempts.length,
    sufficientCount: sufficient.length,
    insufficientCount,
    chronological: true,
    coverage: rangeOf(attempts.map((attempt) => attempt.evaluation.summary.captureCoverageRatio)),
    medianAbsCents: rangeOf(sufficient.map((attempt) => attempt.evaluation.pitch.medianAbsCents)),
    p10Cents: rangeOf(sufficient.map((attempt) => attempt.evaluation.pitch.p10Cents)),
    p90Cents: rangeOf(sufficient.map((attempt) => attempt.evaluation.pitch.p90Cents)),
    onsetMs: rangeOf(sufficient.map((attempt) => attempt.evaluation.rhythm.medianOnsetOffsetMs)),
    durationRatio: rangeOf(
      sufficient.map((attempt) => attempt.evaluation.rhythm.medianDurationRatio),
    ),
    stabilityCents: rangeOf(
      sufficient.map((attempt) => attempt.evaluation.stability.medianStabilityCents),
    ),
    octaveNotes: sufficient.reduce(
      (total, attempt) => total + attempt.evaluation.pitch.octaveNotes,
      0,
    ),
    omittedNotes: sufficient.reduce(
      (total, attempt) => total + attempt.evaluation.pitch.omittedNotes,
      0,
    ),
    extraNotes: sufficient.reduce(
      (total, attempt) => total + attempt.evaluation.pitch.extraNotes,
      0,
    ),
    warning:
      attempts.length < 2
        ? 'São necessárias ao menos duas tentativas com cobertura suficiente para comparar o mesmo trecho.'
        : sufficient.length < 2
          ? 'Menos de duas tentativas têm cobertura suficiente neste trecho; não há resumo agregado confiável.'
          : insufficientCount > 0
            ? 'Algumas tentativas têm cobertura insuficiente e ficam fora do resumo agregado, mas continuam listadas.'
            : null,
  }
}
