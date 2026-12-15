/**
 * Avaliação musical explicável de uma execução vocal.
 *
 * O módulo é puro e determinístico: recebe a captura já alinhada à linha do
 * tempo da referência, as notas esperadas e a janela pedida. Não usa DTW, não
 * desloca oitavas e não inventa pitch onde a captura não existe. A
 * correspondência é feita por nota de referência, dentro do próprio intervalo
 * da nota, com cobertura, confiança e distância de altura explícitas.
 */

import {
  frequencyToPitch,
  midiToFrequency,
  midiToNoteLabel,
  STRONG_CONFIDENCE,
  type PianoRollNote,
} from '../library/pianoRollModel.ts'
import {
  collectExecutionData,
  type ExecutionData,
  type ExecutionInterval,
  type ExecutionSample,
} from './executionAnalysis.ts'
import type { TakeRegion } from './songTake.ts'

const DEFAULT_MATCH_TOLERANCE_SECONDS = 0.12
const DEFAULT_ONSET_TOLERANCE_MS = 80
const DEFAULT_EARLY_ONSET_WINDOW_SECONDS = 0.2
const DEFAULT_MAX_LATE_END_SECONDS = 0.5
const DEFAULT_MIN_COVERAGE_RATIO = 0.3
const DEFAULT_SAME_NOTE_CENTS = 250
const DEFAULT_OCTAVE_TOLERANCE_CENTS = 50
const DEFAULT_MIN_EXTRA_SECONDS = 0.12
const DEFAULT_MIN_SAMPLES = 3
const DEFAULT_SAMPLE_STEP_SECONDS = 0.012
const INTERRUPTION_SECONDS = 0.08
const VIBRATO_MIN_EXTENT_CENTS = 8
const VIBRATO_MIN_RATE_HZ = 3
const VIBRATO_MAX_RATE_HZ = 10
export const ABRUPT_CHANGE_CENTS = 150
const ABRUPT_CHANGE_WINDOW_SECONDS = 0.06
const UNSTABLE_DISPERSION_CENTS = 300

export type EvaluationStatus =
  'matched' | 'octave' | 'different_note' | 'omitted' | 'extra' | 'ambiguous' | 'not_evaluable'

export type EvaluationReason =
  | 'in_tune'
  | 'sharp'
  | 'flat'
  | 'octave_above'
  | 'octave_below'
  | 'different_pitch'
  | 'no_pitch'
  | 'insufficient_samples'
  | 'low_confidence'
  | 'capture_gap'
  | 'overlapping_reference'
  | 'unstable_pitch'
  | 'inconsistent_octave'
  | 'partial_coverage'
  | 'outside_reference'
  | 'no_reference_note'
  | 'no_reference_notes'
  | 'no_capture'

export type EvaluationTone =
  | 'in_tune'
  | 'above'
  | 'below'
  | 'octave'
  | 'different'
  | 'omitted'
  | 'extra'
  | 'ambiguous'
  | 'not_evaluable'

export interface EvaluationOptions {
  confidenceThreshold?: number
  matchToleranceSeconds?: number
  onsetToleranceMs?: number
  earlyOnsetWindowSeconds?: number
  maxLateEndSeconds?: number
  minCoverageRatio?: number
  sameNoteCents?: number
  octaveToleranceCents?: number
  minExtraSeconds?: number
  minSamples?: number
  bpm?: number | null
}

export interface EvaluationThresholds {
  confidenceThreshold: number
  matchToleranceSeconds: number
  onsetToleranceMs: number
  earlyOnsetWindowSeconds: number
  maxLateEndSeconds: number
  minCoverageRatio: number
  sameNoteCents: number
  octaveToleranceCents: number
  minExtraSeconds: number
  minSamples: number
  bpm: number | null
}

export interface EvaluationReference {
  id: string
  midi: number
  label: string
  startSeconds: number
  endSeconds: number
  durationSeconds: number
  frequencyHz: number
}

export interface EvaluationCaptured {
  startSeconds: number
  endSeconds: number
  durationSeconds: number
  medianHz: number
  medianPitch: number
  label: string
  confidence: number
  sampleCount: number
}

export interface EvaluationPitch {
  cents: number
  absCents: number
  direction: 'above' | 'below' | 'in_tune'
  octaveDifference: number | null
  p10Cents: number
  p90Cents: number
  octaveConsistency: number
}

export interface EvaluationRhythm {
  onsetOffsetMs: number
  onsetOffsetBeats: number | null
  onset: 'early' | 'late' | 'on_time'
  durationDeltaMs: number
  durationDeltaBeats: number | null
  durationRatio: number
  duration: 'short' | 'long' | 'similar'
  sustained: boolean
  interrupted: boolean
}

export interface EvaluationStability {
  stabilityCents: number
  medianDeviationCents: number
  dispersionCents: number
  vibrato: boolean
  vibratoRateHz: number | null
  vibratoExtentCents: number | null
  abruptChangeCents: number | null
  lowConfidenceRatio: number
}

export interface NoteEvaluation {
  id: string
  status: EvaluationStatus
  reason: EvaluationReason
  reference: EvaluationReference | null
  captured: EvaluationCaptured | null
  pitch: EvaluationPitch | null
  rhythm: EvaluationRhythm | null
  stability: EvaluationStability | null
  coverageRatio: number
  confidence: number | null
  explanation: string
}

export interface PitchEvaluation {
  matchedNotes: number
  octaveNotes: number
  differentNotes: number
  omittedNotes: number
  extraNotes: number
  ambiguousNotes: number
  notEvaluableNotes: number
  medianCents: number | null
  medianAbsCents: number | null
  p10Cents: number | null
  p90Cents: number | null
  aboveCount: number
  belowCount: number
  inTuneCount: number
  octaveAboveCount: number
  octaveBelowCount: number
}

export interface RhythmEvaluation {
  measuredNotes: number
  medianOnsetOffsetMs: number | null
  medianAbsOnsetOffsetMs: number | null
  earlyCount: number
  lateCount: number
  onTimeCount: number
  medianDurationRatio: number | null
  shortCount: number
  longCount: number
  sustainedCount: number
  interruptedCount: number
  beatMs: number | null
  medianOnsetOffsetBeats: number | null
}

export interface StabilityEvaluation {
  measuredNotes: number
  medianStabilityCents: number | null
  medianDeviationCents: number | null
  medianDispersionCents: number | null
  vibratoNotes: number
  abruptChangeNotes: number
  lowConfidenceNotes: number
}

export interface EvaluationSummary {
  referenceNotes: number
  evaluatedNotes: number
  reliableNotes: number
  captureSeconds: number
  voicedSeconds: number
  gapSeconds: number
  durationSeconds: number
  captureCoverageRatio: number
  analyzedCoverageRatio: number
  noteCoverageRatio: number
}

export interface ExecutionEvaluation {
  startSeconds: number
  endSeconds: number
  durationSeconds: number
  notes: NoteEvaluation[]
  summary: EvaluationSummary
  pitch: PitchEvaluation
  rhythm: RhythmEvaluation
  stability: StabilityEvaluation
  warnings: string[]
  thresholds: EvaluationThresholds
}

export interface NamedEvaluation {
  id: string
  name: string
  evaluation: ExecutionEvaluation
}

export interface EvaluationDelta {
  id: string
  label: string
  before: number | null
  after: number | null
  delta: number | null
  unit: 'cents' | 'ms' | 'ratio' | 'count'
}

export interface ExecutionEvolution {
  comparable: boolean
  sameRegion: boolean
  region: { startSeconds: number; endSeconds: number } | null
  before: NamedEvaluation
  after: NamedEvaluation
  deltas: EvaluationDelta[]
  warnings: string[]
}

interface ExecutionRun {
  startSeconds: number
  endSeconds: number
  stepSeconds: number
  samples: ExecutionSample[]
}

interface PitchMetrics extends EvaluationPitch {}

interface StabilityMetrics extends EvaluationStability {}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value))
}

function clamp01(value: number): number {
  return clamp(Number.isFinite(value) ? value : 0, 0, 1)
}

function median(values: readonly number[]): number {
  if (values.length === 0) return Number.NaN
  const sorted = [...values].sort((left, right) => left - right)
  const middle = sorted.length >> 1
  return sorted.length % 2 === 1 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2
}

function medianOrNull(values: readonly number[]): number | null {
  const finite = values.filter((value) => Number.isFinite(value))
  return finite.length > 0 ? median(finite) : null
}

function quantile(values: readonly number[], fraction: number): number {
  if (values.length === 0) return Number.NaN
  const sorted = [...values].sort((left, right) => left - right)
  const position = (sorted.length - 1) * fraction
  const lower = Math.floor(position)
  const upper = Math.ceil(position)
  if (lower === upper) return sorted[lower]
  const weight = position - lower
  return sorted[lower] * (1 - weight) + sorted[upper] * weight
}

function standardDeviation(values: readonly number[]): number {
  if (values.length < 2) return Number.NaN
  const mean = values.reduce((sum, value) => sum + value, 0) / values.length
  return Math.sqrt(values.reduce((sum, value) => sum + (value - mean) ** 2, 0) / values.length)
}

function lowerBound(samples: readonly ExecutionSample[], seconds: number): number {
  let low = 0
  let high = samples.length
  while (low < high) {
    const middle = (low + high) >> 1
    if (samples[middle].timeSeconds < seconds) low = middle + 1
    else high = middle
  }
  return low
}

function samplesBetween(
  samples: readonly ExecutionSample[],
  startSeconds: number,
  endSeconds: number,
): ExecutionSample[] {
  const from = lowerBound(samples, startSeconds)
  const result: ExecutionSample[] = []
  for (let index = from; index < samples.length; index++) {
    const sample = samples[index]
    if (sample.timeSeconds >= endSeconds) break
    result.push(sample)
  }
  return result
}

function overlapSeconds(
  firstStart: number,
  firstEnd: number,
  secondStart: number,
  secondEnd: number,
): number {
  return Math.max(0, Math.min(firstEnd, secondEnd) - Math.max(firstStart, secondStart))
}

function unionCoverage(
  intervals: readonly ExecutionInterval[],
  startSeconds: number,
  endSeconds: number,
  predicate: (interval: ExecutionInterval) => boolean,
): number {
  const selected = intervals
    .filter(predicate)
    .map((interval) => ({
      startSeconds: Math.max(interval.startSeconds, startSeconds),
      endSeconds: Math.min(interval.endSeconds, endSeconds),
    }))
    .filter((interval) => interval.endSeconds > interval.startSeconds)
    .sort((left, right) => left.startSeconds - right.startSeconds)
  let total = 0
  let start = Number.NaN
  let end = Number.NaN
  for (const interval of selected) {
    if (!Number.isFinite(start)) {
      start = interval.startSeconds
      end = interval.endSeconds
    } else if (interval.startSeconds <= end + 1e-9) {
      end = Math.max(end, interval.endSeconds)
    } else {
      total += end - start
      start = interval.startSeconds
      end = interval.endSeconds
    }
  }
  if (Number.isFinite(start)) total += end - start
  return total
}

function runStep(samples: readonly ExecutionSample[]): number {
  if (samples.length < 2) return DEFAULT_SAMPLE_STEP_SECONDS
  const steps: number[] = []
  for (let index = 1; index < samples.length; index++) {
    const step = samples[index].timeSeconds - samples[index - 1].timeSeconds
    if (step > 0 && step < 0.25) steps.push(step)
  }
  return steps.length > 0 ? median(steps) : DEFAULT_SAMPLE_STEP_SECONDS
}

function buildRuns(samples: readonly ExecutionSample[]): ExecutionRun[] {
  const runs: ExecutionRun[] = []
  let current: ExecutionSample[] = []
  const flush = () => {
    if (current.length === 0) return
    const step = runStep(current)
    runs.push({
      startSeconds: current[0].timeSeconds,
      endSeconds: current[current.length - 1].timeSeconds + step,
      stepSeconds: step,
      samples: current,
    })
    current = []
  }
  for (const sample of samples) {
    const previous = current.at(-1)
    if (previous && sample.timeSeconds - previous.timeSeconds > INTERRUPTION_SECONDS + 1e-9) {
      flush()
    }
    current.push(sample)
  }
  flush()
  return runs
}

function bestOverlappingRun(
  runs: readonly ExecutionRun[],
  startSeconds: number,
  endSeconds: number,
): ExecutionRun | null {
  let best: ExecutionRun | null = null
  let bestOverlap = 0
  for (const run of runs) {
    const overlap = overlapSeconds(run.startSeconds, run.endSeconds, startSeconds, endSeconds)
    if (overlap > bestOverlap + 1e-9) {
      best = run
      bestOverlap = overlap
    }
  }
  return bestOverlap > 0 ? best : null
}

function octaveConsistency(
  cents: readonly number[],
  toleranceCents: number,
): { difference: number | null; ratio: number } {
  if (cents.length === 0) return { difference: null, ratio: 0 }
  const counts = new Map<number, number>()
  for (const value of cents) {
    const octave = Math.round(value / 1200)
    if (Math.abs(value - octave * 1200) <= toleranceCents) {
      counts.set(octave, (counts.get(octave) ?? 0) + 1)
    }
  }
  let bestOctave: number | null = null
  let bestCount = 0
  for (const [octave, count] of counts) {
    if (count > bestCount || (count === bestCount && bestOctave !== null && octave < bestOctave)) {
      bestOctave = octave
      bestCount = count
    }
  }
  const ratio = bestCount / cents.length
  const difference = ratio >= 0.8 ? bestOctave : null
  return { difference, ratio }
}

function pitchMetrics(
  samples: readonly ExecutionSample[],
  referenceHz: number,
  octaveToleranceCents: number,
): PitchMetrics {
  const cents = samples.map((sample) => 1200 * Math.log2(sample.frequencyHz / referenceHz))
  const medianCents = median(cents)
  const absCents = Math.abs(medianCents)
  const consistency = octaveConsistency(cents, octaveToleranceCents)
  return {
    cents: medianCents,
    absCents,
    direction: absCents <= 50 ? 'in_tune' : medianCents > 0 ? 'above' : 'below',
    octaveDifference: consistency.difference,
    p10Cents: quantile(cents, 0.1),
    p90Cents: quantile(cents, 0.9),
    octaveConsistency: consistency.ratio,
  }
}

function detectVibrato(
  samples: readonly ExecutionSample[],
  detrendedCents: readonly number[],
): { vibrato: boolean; rateHz: number | null; extentCents: number | null } {
  if (samples.length < 8) return { vibrato: false, rateHz: null, extentCents: null }
  const duration = samples[samples.length - 1].timeSeconds - samples[0].timeSeconds
  if (!(duration > 0.15)) return { vibrato: false, rateHz: null, extentCents: null }
  const low = quantile(detrendedCents, 0.1)
  const high = quantile(detrendedCents, 0.9)
  const extent = (high - low) / 2
  if (extent < VIBRATO_MIN_EXTENT_CENTS || extent > 200) {
    return { vibrato: false, rateHz: null, extentCents: extent }
  }
  const threshold = Math.max(2, extent * 0.2)
  let state = 0
  let crossings = 0
  for (const value of detrendedCents) {
    if (value > threshold && state !== 1) {
      if (state === -1) crossings += 1
      state = 1
    } else if (value < -threshold && state !== -1) {
      if (state === 1) crossings += 1
      state = -1
    }
  }
  const rateHz = crossings / (2 * duration)
  return {
    vibrato: rateHz >= VIBRATO_MIN_RATE_HZ && rateHz <= VIBRATO_MAX_RATE_HZ,
    rateHz,
    extentCents: extent,
  }
}

function stabilityMetrics(
  samples: readonly ExecutionSample[],
  referenceHz: number,
  lowConfidenceRatio: number,
): StabilityMetrics {
  const cents = samples.map((sample) => 1200 * Math.log2(sample.frequencyHz / referenceHz))
  const center = median(cents)
  const detrended = cents.map((value) => value - center)
  const stability = standardDeviation(detrended)
  const deviation = median(detrended.map((value) => Math.abs(value)))
  const dispersion = quantile(detrended, 0.9) - quantile(detrended, 0.1)
  const vibrato = detectVibrato(samples, detrended)
  let abruptChangeCents: number | null = null
  for (let index = 1; index < samples.length; index++) {
    const step = samples[index].timeSeconds - samples[index - 1].timeSeconds
    if (step <= 0 || step > ABRUPT_CHANGE_WINDOW_SECONDS) continue
    const change = Math.abs(detrended[index] - detrended[index - 1])
    abruptChangeCents = Math.max(abruptChangeCents ?? 0, change)
  }
  return {
    stabilityCents: Number.isFinite(stability) ? stability : 0,
    medianDeviationCents: Number.isFinite(deviation) ? deviation : 0,
    dispersionCents: Number.isFinite(dispersion) ? dispersion : 0,
    vibrato: vibrato.vibrato,
    vibratoRateHz: vibrato.rateHz,
    vibratoExtentCents: vibrato.extentCents,
    abruptChangeCents,
    lowConfidenceRatio: clamp01(lowConfidenceRatio),
  }
}

function rhythmMetrics(
  note: PianoRollNote,
  run: ExecutionRun,
  noteSamples: readonly ExecutionSample[],
  allNotes: readonly PianoRollNote[],
  thresholds: EvaluationThresholds,
): EvaluationRhythm | null {
  if (noteSamples.length === 0) return null
  const referenceDuration = note.endSeconds - note.startSeconds
  if (!(referenceDuration > 0)) return null

  let capturedOnset = run.startSeconds
  if (capturedOnset < note.startSeconds - thresholds.earlyOnsetWindowSeconds) {
    capturedOnset = note.startSeconds
  }
  if (
    capturedOnset < note.startSeconds &&
    allNotes.some(
      (other) =>
        other.id !== note.id &&
        overlapSeconds(capturedOnset, note.startSeconds, other.startSeconds, other.endSeconds) >
          0.01,
    )
  ) {
    capturedOnset = note.startSeconds
  }

  let capturedEnd = run.endSeconds
  if (capturedEnd > note.endSeconds + thresholds.maxLateEndSeconds) {
    capturedEnd = note.endSeconds + thresholds.maxLateEndSeconds
  }
  const nextStart = allNotes
    .filter((other) => other.id !== note.id && other.startSeconds >= note.endSeconds - 1e-9)
    .reduce<number | null>(
      (best, other) => (best === null ? other.startSeconds : Math.min(best, other.startSeconds)),
      null,
    )
  if (nextStart !== null && capturedEnd > nextStart) capturedEnd = nextStart
  if (capturedEnd < capturedOnset) capturedEnd = capturedOnset

  const capturedDuration = capturedEnd - capturedOnset
  const onsetOffsetMs = (capturedOnset - note.startSeconds) * 1000
  const durationDeltaMs = (capturedDuration - referenceDuration) * 1000
  const durationRatio = capturedDuration / referenceDuration
  const beatMs = thresholds.bpm && thresholds.bpm > 0 ? 60_000 / thresholds.bpm : null
  const interrupted = noteSamples.some(
    (sample, index) =>
      index > 0 && sample.timeSeconds - noteSamples[index - 1].timeSeconds > INTERRUPTION_SECONDS,
  )
  return {
    onsetOffsetMs,
    onsetOffsetBeats: beatMs ? onsetOffsetMs / beatMs : null,
    onset:
      Math.abs(onsetOffsetMs) <= thresholds.onsetToleranceMs
        ? 'on_time'
        : onsetOffsetMs < 0
          ? 'early'
          : 'late',
    durationDeltaMs,
    durationDeltaBeats: beatMs ? durationDeltaMs / beatMs : null,
    durationRatio,
    duration: durationRatio < 0.6 ? 'short' : durationRatio > 1.5 ? 'long' : 'similar',
    sustained: !interrupted && durationRatio >= 0.6,
    interrupted,
  }
}

function referenceNote(note: PianoRollNote): EvaluationReference {
  return {
    id: note.id,
    midi: note.midi,
    label: midiToNoteLabel(note.midi),
    startSeconds: note.startSeconds,
    endSeconds: note.endSeconds,
    durationSeconds: note.endSeconds - note.startSeconds,
    frequencyHz: midiToFrequency(note.midi),
  }
}

function capturedNote(
  samples: readonly ExecutionSample[],
  startSeconds: number,
  endSeconds: number,
): EvaluationCaptured {
  const medianHz = median(samples.map((sample) => sample.frequencyHz))
  const medianPitch = frequencyToPitch(medianHz)
  return {
    startSeconds,
    endSeconds,
    durationSeconds: Math.max(0, endSeconds - startSeconds),
    medianHz,
    medianPitch,
    label: midiToNoteLabel(Math.round(medianPitch)),
    confidence: median(samples.map((sample) => sample.confidence)),
    sampleCount: samples.length,
  }
}

function explanationFor(
  status: EvaluationStatus,
  reason: EvaluationReason,
  pitch: EvaluationPitch | null,
): string {
  switch (reason) {
    case 'in_tune':
      return 'Nota correspondente; a mediana está dentro de ±50 ¢ da referência.'
    case 'sharp':
      return `Nota correspondente; a mediana está ${Math.round(pitch?.cents ?? 0)} ¢ acima da referência.`
    case 'flat':
      return `Nota correspondente; a mediana está ${Math.round(Math.abs(pitch?.cents ?? 0))} ¢ abaixo da referência.`
    case 'octave_above':
      return 'A altura capturada é consistente com uma ou mais oitavas acima; a frequência não foi corrigida.'
    case 'octave_below':
      return 'A altura capturada é consistente com uma ou mais oitavas abaixo; a frequência não foi corrigida.'
    case 'different_pitch':
      return 'A altura capturada está fora da nota esperada; isso não foi tratado como desafinação desta nota.'
    case 'no_pitch':
      return 'Sem pitch capturado nesta nota; pode ser pausa, respiração ou escolha de não cantar.'
    case 'insufficient_samples':
      return 'Poucas amostras de pitch para avaliar esta nota com segurança.'
    case 'low_confidence':
      return 'A maior parte desta nota tem baixa confiança; não há diagnóstico confiável.'
    case 'capture_gap':
      return 'Há uma lacuna de captura nesta nota; não é possível avaliar.'
    case 'overlapping_reference':
      return 'Há mais de uma nota de referência sobreposta neste instante; a correspondência não é confiável.'
    case 'unstable_pitch':
      return 'A altura oscilou além do esperado para uma nota estável; a leitura é ambígua.'
    case 'inconsistent_octave':
      return 'A relação de oitava não é consistente em todas as amostras; nenhuma oitava foi corrigida.'
    case 'partial_coverage':
      return 'A captura cobre apenas parte desta nota; a avaliação fica limitada.'
    case 'outside_reference':
      return 'O trecho está fora das notas da referência.'
    case 'no_reference_note':
      return 'Há pitch capturado sem nota de referência correspondente neste instante.'
    case 'no_reference_notes':
      return 'A referência não tem notas neste trecho; a avaliação por nota fica indisponível.'
    case 'no_capture':
      return 'Sem captura da voz neste trecho; não há avaliação.'
    default:
      return status === 'ambiguous'
        ? 'A correspondência não é confiável neste ponto.'
        : 'Não há dados suficientes para uma avaliação confiável.'
  }
}

function evaluateNote(
  note: PianoRollNote,
  allNotes: readonly PianoRollNote[],
  data: ExecutionData,
  runs: readonly ExecutionRun[],
  thresholds: EvaluationThresholds,
): NoteEvaluation {
  const reference = referenceNote(note)
  const duration = reference.durationSeconds
  const noteSamples = samplesBetween(data.samples, note.startSeconds, note.endSeconds)
  const validCoverage = unionCoverage(
    data.intervals,
    note.startSeconds,
    note.endSeconds,
    (interval) => interval.valid,
  )
  const captureCoverage = unionCoverage(
    data.intervals,
    note.startSeconds,
    note.endSeconds,
    (interval) => !interval.valid && interval.reason === 'capture',
  )
  const lowConfidenceCoverage = unionCoverage(
    data.intervals,
    note.startSeconds,
    note.endSeconds,
    (interval) => !interval.valid && interval.reason === 'low_confidence',
  )
  const silenceCoverage = unionCoverage(
    data.intervals,
    note.startSeconds,
    note.endSeconds,
    (interval) => !interval.valid && interval.reason === 'silence',
  )
  const coverageRatio = duration > 0 ? clamp01(validCoverage / duration) : 0
  const lowConfidenceRatio = duration > 0 ? clamp01(lowConfidenceCoverage / duration) : 0
  const overlapping = allNotes.some(
    (other) =>
      other.id !== note.id &&
      overlapSeconds(note.startSeconds, note.endSeconds, other.startSeconds, other.endSeconds) >
        0.05,
  )
  const run = bestOverlappingRun(runs, note.startSeconds, note.endSeconds)

  const make = (
    status: EvaluationStatus,
    reason: EvaluationReason,
    captured: EvaluationCaptured | null = null,
    pitch: EvaluationPitch | null = null,
    rhythm: EvaluationRhythm | null = null,
    stability: EvaluationStability | null = null,
  ): NoteEvaluation => ({
    id: note.id,
    status,
    reason,
    reference,
    captured,
    pitch,
    rhythm,
    stability,
    coverageRatio,
    confidence: captured?.confidence ?? null,
    explanation: explanationFor(status, reason, pitch),
  })

  if (overlapping) return make('ambiguous', 'overlapping_reference')
  if (captureCoverage >= duration * 0.5) return make('not_evaluable', 'capture_gap')
  if (lowConfidenceRatio >= 0.5) return make('not_evaluable', 'low_confidence')

  if (noteSamples.length === 0) {
    if (silenceCoverage >= duration * 0.5) return make('omitted', 'no_pitch')
    return make('not_evaluable', 'no_pitch')
  }
  if (noteSamples.length < thresholds.minSamples) {
    return make('not_evaluable', 'insufficient_samples')
  }
  if (coverageRatio < thresholds.minCoverageRatio) {
    return make('not_evaluable', 'partial_coverage')
  }

  const pitch = pitchMetrics(noteSamples, reference.frequencyHz, thresholds.octaveToleranceCents)
  const stability = stabilityMetrics(noteSamples, reference.frequencyHz, lowConfidenceRatio)
  const rhythm = run ? rhythmMetrics(note, run, noteSamples, allNotes, thresholds) : null
  const capturedStart = rhythm ? note.startSeconds + rhythm.onsetOffsetMs / 1000 : note.startSeconds
  const capturedEnd = rhythm
    ? capturedStart + duration + rhythm.durationDeltaMs / 1000
    : note.endSeconds
  const captured = capturedNote(noteSamples, capturedStart, capturedEnd)

  if (stability.dispersionCents > UNSTABLE_DISPERSION_CENTS) {
    return make('ambiguous', 'unstable_pitch', captured, pitch, rhythm, stability)
  }
  if (pitch.octaveDifference !== null && pitch.octaveDifference !== 0) {
    return make(
      'octave',
      pitch.octaveDifference > 0 ? 'octave_above' : 'octave_below',
      captured,
      pitch,
      rhythm,
      stability,
    )
  }
  if (pitch.absCents <= 50) {
    return make('matched', 'in_tune', captured, pitch, rhythm, stability)
  }
  if (pitch.absCents <= thresholds.sameNoteCents) {
    return make('matched', pitch.cents > 0 ? 'sharp' : 'flat', captured, pitch, rhythm, stability)
  }
  if (pitch.octaveConsistency >= 0.5) {
    return make('ambiguous', 'inconsistent_octave', captured, pitch, rhythm, stability)
  }
  return make('different_note', 'different_pitch', captured, pitch, rhythm, stability)
}

function evaluateExtra(run: ExecutionRun, index: number): NoteEvaluation {
  const samples = run.samples
  const captured = capturedNote(samples, run.startSeconds, run.endSeconds)
  const stability = stabilityMetrics(samples, captured.medianHz, 0)
  return {
    id: `extra-${index}`,
    status: 'extra',
    reason: 'no_reference_note',
    reference: null,
    captured,
    pitch: null,
    rhythm: null,
    stability,
    coverageRatio: 1,
    confidence: captured.confidence,
    explanation: explanationFor('extra', 'no_reference_note', null),
  }
}

function summarizePitch(notes: readonly NoteEvaluation[]): PitchEvaluation {
  const matched = notes.filter((note) => note.status === 'matched' && note.pitch)
  const octaves = notes.filter((note) => note.status === 'octave' && note.pitch)
  const cents = matched.map((note) => note.pitch!.cents)
  return {
    matchedNotes: matched.length,
    octaveNotes: octaves.length,
    differentNotes: notes.filter((note) => note.status === 'different_note').length,
    omittedNotes: notes.filter((note) => note.status === 'omitted').length,
    extraNotes: notes.filter((note) => note.status === 'extra').length,
    ambiguousNotes: notes.filter((note) => note.status === 'ambiguous').length,
    notEvaluableNotes: notes.filter((note) => note.status === 'not_evaluable').length,
    medianCents: medianOrNull(cents),
    medianAbsCents: medianOrNull(cents.map((value) => Math.abs(value))),
    p10Cents: cents.length > 0 ? quantile(cents, 0.1) : null,
    p90Cents: cents.length > 0 ? quantile(cents, 0.9) : null,
    aboveCount: matched.filter((note) => note.pitch!.direction === 'above').length,
    belowCount: matched.filter((note) => note.pitch!.direction === 'below').length,
    inTuneCount: matched.filter((note) => note.pitch!.absCents <= 50).length,
    octaveAboveCount: octaves.filter((note) => (note.pitch!.octaveDifference ?? 0) > 0).length,
    octaveBelowCount: octaves.filter((note) => (note.pitch!.octaveDifference ?? 0) < 0).length,
  }
}

function summarizeRhythm(notes: readonly NoteEvaluation[], bpm: number | null): RhythmEvaluation {
  const measured = notes.filter((note) => note.rhythm !== null)
  const onsets = measured.map((note) => note.rhythm!.onsetOffsetMs)
  const ratios = measured.map((note) => note.rhythm!.durationRatio)
  const beatMs = bpm && bpm > 0 ? 60_000 / bpm : null
  return {
    measuredNotes: measured.length,
    medianOnsetOffsetMs: medianOrNull(onsets),
    medianAbsOnsetOffsetMs: medianOrNull(onsets.map((value) => Math.abs(value))),
    earlyCount: measured.filter((note) => note.rhythm!.onset === 'early').length,
    lateCount: measured.filter((note) => note.rhythm!.onset === 'late').length,
    onTimeCount: measured.filter((note) => note.rhythm!.onset === 'on_time').length,
    medianDurationRatio: medianOrNull(ratios),
    shortCount: measured.filter((note) => note.rhythm!.duration === 'short').length,
    longCount: measured.filter((note) => note.rhythm!.duration === 'long').length,
    sustainedCount: measured.filter((note) => note.rhythm!.sustained).length,
    interruptedCount: measured.filter((note) => note.rhythm!.interrupted).length,
    beatMs,
    medianOnsetOffsetBeats: beatMs ? medianOrNull(onsets.map((value) => value / beatMs)) : null,
  }
}

function summarizeStability(notes: readonly NoteEvaluation[]): StabilityEvaluation {
  const measured = notes.filter((note) => note.stability !== null)
  return {
    measuredNotes: measured.length,
    medianStabilityCents: medianOrNull(measured.map((note) => note.stability!.stabilityCents)),
    medianDeviationCents: medianOrNull(
      measured.map((note) => note.stability!.medianDeviationCents),
    ),
    medianDispersionCents: medianOrNull(measured.map((note) => note.stability!.dispersionCents)),
    vibratoNotes: measured.filter((note) => note.stability!.vibrato).length,
    abruptChangeNotes: measured.filter(
      (note) => (note.stability!.abruptChangeCents ?? 0) > ABRUPT_CHANGE_CENTS,
    ).length,
    lowConfidenceNotes: measured.filter((note) => note.stability!.lowConfidenceRatio > 0.5).length,
  }
}

function effectiveThresholds(options: EvaluationOptions): EvaluationThresholds {
  return {
    confidenceThreshold: options.confidenceThreshold ?? STRONG_CONFIDENCE,
    matchToleranceSeconds: options.matchToleranceSeconds ?? DEFAULT_MATCH_TOLERANCE_SECONDS,
    onsetToleranceMs: options.onsetToleranceMs ?? DEFAULT_ONSET_TOLERANCE_MS,
    earlyOnsetWindowSeconds: options.earlyOnsetWindowSeconds ?? DEFAULT_EARLY_ONSET_WINDOW_SECONDS,
    maxLateEndSeconds: options.maxLateEndSeconds ?? DEFAULT_MAX_LATE_END_SECONDS,
    minCoverageRatio: options.minCoverageRatio ?? DEFAULT_MIN_COVERAGE_RATIO,
    sameNoteCents: options.sameNoteCents ?? DEFAULT_SAME_NOTE_CENTS,
    octaveToleranceCents: options.octaveToleranceCents ?? DEFAULT_OCTAVE_TOLERANCE_CENTS,
    minExtraSeconds: options.minExtraSeconds ?? DEFAULT_MIN_EXTRA_SECONDS,
    minSamples: options.minSamples ?? DEFAULT_MIN_SAMPLES,
    bpm: options.bpm && options.bpm > 0 ? options.bpm : null,
  }
}

/**
 * Avalia a execução nota a nota dentro da janela. Não há nota final, ranking ou
 * classificação: cada nota recebe um status descritivo e a justificativa
 * correspondente. Regiões sem captura, com baixa confiança ou sobreposição de
 * referência ficam explicitamente não avaliáveis.
 */
export function evaluateExecutionRegion(
  take: { region: (startSeconds: number, endSeconds: number) => readonly TakeRegion[] },
  referenceNotes: readonly PianoRollNote[],
  startSeconds: number,
  endSeconds: number,
  options: EvaluationOptions = {},
): ExecutionEvaluation {
  const start = Math.max(0, Math.min(startSeconds, endSeconds))
  const end = Math.max(start, Math.max(startSeconds, endSeconds))
  const thresholds = effectiveThresholds(options)
  const data = collectExecutionData(take, start, end, {
    confidenceThreshold: thresholds.confidenceThreshold,
  })
  const durationSeconds = end - start
  const notesInWindow = referenceNotes
    .filter(
      (note) =>
        note.endSeconds >= start - thresholds.matchToleranceSeconds &&
        note.startSeconds <= end + thresholds.matchToleranceSeconds,
    )
    .sort((left, right) => left.startSeconds - right.startSeconds || left.midi - right.midi)
  const runs = buildRuns(data.samples)
  const notes = notesInWindow.map((note) =>
    evaluateNote(note, notesInWindow, data, runs, thresholds),
  )

  const firstReference = notesInWindow[0] ?? null
  const lastReference = notesInWindow[notesInWindow.length - 1] ?? null
  const extraRuns =
    firstReference && lastReference
      ? runs.filter((run) => {
          if (run.endSeconds - run.startSeconds < thresholds.minExtraSeconds) return false
          if (run.samples.length < thresholds.minSamples) return false
          if (run.startSeconds < firstReference.startSeconds - thresholds.matchToleranceSeconds)
            return false
          if (run.endSeconds > lastReference.endSeconds + thresholds.matchToleranceSeconds)
            return false
          return !notesInWindow.some(
            (note) =>
              overlapSeconds(run.startSeconds, run.endSeconds, note.startSeconds, note.endSeconds) >
              0.02,
          )
        })
      : []
  const extras = extraRuns.map((run, index) => evaluateExtra(run, index))
  const allNotes = [...notes, ...extras]

  const captureSeconds = unionCoverage(data.intervals, start, end, () => true)
  const voicedSeconds = unionCoverage(data.intervals, start, end, (interval) => interval.valid)
  const gapSeconds = Math.max(0, captureSeconds - voicedSeconds)
  const reliableNotes = notes.filter(
    (note) => note.status === 'matched' || note.status === 'octave',
  ).length
  const evaluatedNotes = notes.filter(
    (note) =>
      note.status === 'matched' || note.status === 'octave' || note.status === 'different_note',
  ).length
  const summary: EvaluationSummary = {
    referenceNotes: notesInWindow.length,
    evaluatedNotes,
    reliableNotes,
    captureSeconds,
    voicedSeconds,
    gapSeconds,
    durationSeconds,
    captureCoverageRatio: durationSeconds > 0 ? clamp01(voicedSeconds / durationSeconds) : 0,
    analyzedCoverageRatio: durationSeconds > 0 ? clamp01(captureSeconds / durationSeconds) : 0,
    noteCoverageRatio: notesInWindow.length > 0 ? clamp01(reliableNotes / notesInWindow.length) : 0,
  }

  const warnings: string[] = []
  if (notesInWindow.length === 0) {
    warnings.push(
      'A referência não tem notas neste trecho; a avaliação por nota fica indisponível.',
    )
  }
  if (captureSeconds <= 0) warnings.push('Sem captura da voz neste trecho; não há avaliação.')
  else if (voicedSeconds <= 0) warnings.push('Sem pitch confiável neste trecho; não há avaliação.')
  else if (summary.captureCoverageRatio < 0.5) {
    warnings.push('Menos da metade do trecho tem pitch válido; leia as métricas com cautela.')
  }
  if (notes.some((note) => note.status === 'ambiguous')) {
    warnings.push(
      'Há notas ambíguas ou sobrepostas; a correspondência não é confiável nesses pontos.',
    )
  }
  if (notes.some((note) => note.status === 'different_note')) {
    warnings.push(
      'Algumas alturas não correspondem à nota esperada; elas não foram tratadas como desafinação.',
    )
  }
  if (notes.some((note) => note.status === 'octave')) {
    warnings.push('Há diferença de oitava consistente; a frequência capturada não foi corrigida.')
  }
  if (notes.some((note) => note.status === 'not_evaluable' || note.status === 'omitted')) {
    warnings.push(
      'Algumas notas não puderam ser avaliadas por falta de pitch, confiança ou cobertura.',
    )
  }
  if (thresholds.bpm === null) {
    warnings.push('BPM não informado; o ritmo é exibido apenas em milissegundos.')
  }

  return {
    startSeconds: start,
    endSeconds: end,
    durationSeconds,
    notes: allNotes,
    summary,
    pitch: summarizePitch(allNotes),
    rhythm: summarizeRhythm(notes, thresholds.bpm),
    stability: summarizeStability(notes),
    warnings,
    thresholds,
  }
}

function delta(
  id: string,
  label: string,
  before: number | null,
  after: number | null,
  unit: EvaluationDelta['unit'],
): EvaluationDelta {
  return {
    id,
    label,
    before,
    after,
    delta: before !== null && after !== null ? after - before : null,
    unit,
  }
}

/**
 * Evolução descritiva entre duas execuções. Só compara regiões idênticas; não
 * elege a melhor tentativa nem transforma as diferenças em nota final.
 */
export function compareExecutionEvaluations(
  before: NamedEvaluation,
  after: NamedEvaluation,
): ExecutionEvolution {
  const sameRegion =
    Math.abs(before.evaluation.startSeconds - after.evaluation.startSeconds) < 1e-6 &&
    Math.abs(before.evaluation.endSeconds - after.evaluation.endSeconds) < 1e-6
  const warnings: string[] = []
  if (!sameRegion) {
    warnings.push(
      'As execuções foram avaliadas em regiões diferentes; a evolução não é comparável.',
    )
  }
  if (
    before.evaluation.summary.referenceNotes === 0 ||
    after.evaluation.summary.referenceNotes === 0
  ) {
    warnings.push('Uma das execuções não tem notas de referência no trecho avaliado.')
  }
  const deltas = sameRegion
    ? [
        delta(
          'median-abs-cents',
          'Desvio absoluto mediano',
          before.evaluation.pitch.medianAbsCents,
          after.evaluation.pitch.medianAbsCents,
          'cents',
        ),
        delta(
          'median-onset-ms',
          'Início mediano',
          before.evaluation.rhythm.medianOnsetOffsetMs,
          after.evaluation.rhythm.medianOnsetOffsetMs,
          'ms',
        ),
        delta(
          'median-duration-ratio',
          'Razão de duração mediana',
          before.evaluation.rhythm.medianDurationRatio,
          after.evaluation.rhythm.medianDurationRatio,
          'ratio',
        ),
        delta(
          'median-stability-cents',
          'Estabilidade mediana',
          before.evaluation.stability.medianStabilityCents,
          after.evaluation.stability.medianStabilityCents,
          'cents',
        ),
        delta(
          'reliable-notes',
          'Notas com correspondência confiável',
          before.evaluation.summary.reliableNotes,
          after.evaluation.summary.reliableNotes,
          'count',
        ),
        delta(
          'omitted-notes',
          'Notas sem pitch capturado',
          before.evaluation.pitch.omittedNotes,
          after.evaluation.pitch.omittedNotes,
          'count',
        ),
        delta(
          'extra-notes',
          'Notas adicionais',
          before.evaluation.pitch.extraNotes,
          after.evaluation.pitch.extraNotes,
          'count',
        ),
        delta(
          'octave-notes',
          'Notas com diferença de oitava',
          before.evaluation.pitch.octaveNotes,
          after.evaluation.pitch.octaveNotes,
          'count',
        ),
      ]
    : []
  return {
    comparable: sameRegion,
    sameRegion,
    region: sameRegion
      ? {
          startSeconds: before.evaluation.startSeconds,
          endSeconds: before.evaluation.endSeconds,
        }
      : null,
    before,
    after,
    deltas,
    warnings,
  }
}

/** Tom visual discreto derivado do status; não é um veredito de qualidade. */
export function evaluationTone(note: NoteEvaluation): EvaluationTone {
  switch (note.status) {
    case 'matched':
      return note.pitch?.direction === 'above'
        ? 'above'
        : note.pitch?.direction === 'below'
          ? 'below'
          : 'in_tune'
    case 'octave':
      return 'octave'
    case 'different_note':
      return 'different'
    case 'omitted':
      return 'omitted'
    case 'extra':
      return 'extra'
    case 'ambiguous':
      return 'ambiguous'
    default:
      return 'not_evaluable'
  }
}

export const EVALUATION_STATUS_LABELS: Record<EvaluationStatus, string> = {
  matched: 'correspondente',
  octave: 'diferença de oitava',
  different_note: 'nota diferente',
  omitted: 'sem pitch capturado',
  extra: 'nota adicional',
  ambiguous: 'ambígua',
  not_evaluable: 'não avaliável',
}

/** Cores discretas por tom; a camada é auxiliar, não um semáforo de qualidade. */
export const EVALUATION_TONE_COLORS: Record<EvaluationTone, string> = {
  in_tune: '#2f7d62',
  above: '#b06a1f',
  below: '#3a6ea5',
  octave: '#7a5aa6',
  different: '#a5483f',
  omitted: '#8a6a2f',
  extra: '#2f7f86',
  ambiguous: '#9a5a35',
  not_evaluable: '#7b7168',
}

export const EVALUATION_REASON_LABELS: Record<EvaluationReason, string> = {
  in_tune: 'dentro da tolerância',
  sharp: 'acima da referência',
  flat: 'abaixo da referência',
  octave_above: 'oitava acima',
  octave_below: 'oitava abaixo',
  different_pitch: 'altura fora da nota esperada',
  no_pitch: 'sem pitch capturado',
  insufficient_samples: 'poucas amostras',
  low_confidence: 'baixa confiança',
  capture_gap: 'lacuna de captura',
  overlapping_reference: 'referência sobreposta',
  unstable_pitch: 'altura instável',
  inconsistent_octave: 'oitava inconsistente',
  partial_coverage: 'cobertura parcial',
  outside_reference: 'fora da referência',
  no_reference_note: 'sem nota de referência',
  no_reference_notes: 'sem notas de referência',
  no_capture: 'sem captura',
}
