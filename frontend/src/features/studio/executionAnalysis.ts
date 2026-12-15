import type { LiveEvent } from '../../audio/live/protocol.ts'
import {
  frequencyToPitch,
  midiToNoteLabel,
  STRONG_CONFIDENCE,
  type PianoRollPitchSample,
} from '../library/pianoRollModel.ts'
import { eventTime, type TakeRegion } from './songTake.ts'

export type GapReason = 'capture' | 'silence' | 'low_confidence'

export interface ExecutionGap {
  startSeconds: number
  endSeconds: number
  reason: GapReason
}

/** Amostra de pitch válida, já sem correção de oitava e sem interpolação. */
export interface ExecutionSample {
  timeSeconds: number
  frequencyHz: number
  confidence: number
}

/** Intervalo classificado dentro do trecho; `valid` separa pitch de lacuna. */
export interface ExecutionInterval {
  startSeconds: number
  endSeconds: number
  valid: boolean
  reason: GapReason | null
}

export interface ExecutionData {
  samples: ExecutionSample[]
  intervals: ExecutionInterval[]
  /** Observações tocadas pelo trecho, incluindo as inválidas. */
  sampleCount: number
}

export interface ExecutionReferenceComparison {
  note: string
  medianHz: number
  executionMedianHz: number
  /** Diferença bruta em cents; não corrige oitava. */
  cents: number
  absCents: number
  /** Só é preenchido quando há uma relação de oitava consistente. */
  octaveDifference: number | null
  matchedSamples: number
  matchedRatio: number
}

export interface ExecutionRegionAnalysis {
  startSeconds: number
  endSeconds: number
  durationSeconds: number
  /** Tempo coberto por amostras ou lacunas explícitas dentro do trecho. */
  analyzedSeconds: number
  validSeconds: number
  validRatio: number
  sampleCount: number
  validSampleCount: number
  note: string | null
  octave: number | null
  medianHz: number | null
  minHz: number | null
  maxHz: number | null
  /** Mediana dos desvios de cada amostra para a nota mais próxima. */
  cents: number | null
  /** Desvio-padrão do pitch contínuo em cents. */
  stabilityCents: number | null
  gaps: ExecutionGap[]
  reference: ExecutionReferenceComparison | null
  enoughData: boolean
  insufficientReason: 'no_capture' | 'no_pitch' | 'too_short' | null
}

interface ReferencePair {
  cents: number
  executionHz: number
  referenceHz: number
}

const DEFAULT_MATCH_TOLERANCE_SECONDS = 0.12
const DEFAULT_SAMPLE_STEP_SECONDS = 0.012
const MIN_VALID_SAMPLES = 3

function median(values: readonly number[]): number {
  if (values.length === 0) return Number.NaN
  const sorted = [...values].sort((left, right) => left - right)
  const middle = sorted.length >> 1
  return sorted.length % 2 === 1 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2
}

function mode(values: readonly number[]): number | null {
  if (values.length === 0) return null
  const counts = new Map<number, number>()
  for (const value of values) counts.set(value, (counts.get(value) ?? 0) + 1)
  let best = values[0]
  let bestCount = 0
  for (const [value, count] of counts) {
    if (count > bestCount || (count === bestCount && value > best)) {
      best = value
      bestCount = count
    }
  }
  return best
}

function unionSeconds(intervals: readonly ExecutionInterval[], validOnly = false): number {
  const selected = intervals
    .filter((interval) => !validOnly || interval.valid)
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

function mergeGaps(intervals: readonly ExecutionInterval[]): ExecutionGap[] {
  const invalid = intervals
    .filter((interval) => !interval.valid && interval.endSeconds > interval.startSeconds)
    .sort((left, right) => left.startSeconds - right.startSeconds)
  const merged: ExecutionGap[] = []
  const priority: Record<GapReason, number> = { capture: 3, low_confidence: 2, silence: 1 }
  for (const interval of invalid) {
    const last = merged.at(-1)
    if (last && interval.startSeconds <= last.endSeconds + 1e-9) {
      last.endSeconds = Math.max(last.endSeconds, interval.endSeconds)
      if (interval.reason && priority[interval.reason] > priority[last.reason]) {
        last.reason = interval.reason
      }
    } else {
      merged.push({
        startSeconds: interval.startSeconds,
        endSeconds: interval.endSeconds,
        reason: interval.reason ?? 'silence',
      })
    }
  }
  return merged
}

function estimateStep(
  events: readonly LiveEvent[],
  startSeconds: number,
  endSeconds: number,
): number {
  let previous = Number.NaN
  const steps: number[] = []
  for (const event of events) {
    if (event.type === 'gap') continue
    const time = event.frame.timeSeconds
    if (time < startSeconds || time > endSeconds) continue
    if (Number.isFinite(previous)) {
      const step = time - previous
      if (step > 0 && step < 0.25) steps.push(step)
    }
    previous = time
  }
  return steps.length > 0 ? median(steps) : DEFAULT_SAMPLE_STEP_SECONDS
}

function nearestReference(
  reference: readonly PianoRollPitchSample[],
  seconds: number,
  toleranceSeconds: number,
  confidenceThreshold: number,
): PianoRollPitchSample | null {
  let low = 0
  let high = reference.length
  while (low < high) {
    const middle = (low + high) >> 1
    if (reference[middle].timeSeconds < seconds) low = middle + 1
    else high = middle
  }
  let best: PianoRollPitchSample | null = null
  let bestDistance = Number.POSITIVE_INFINITY
  for (
    let index = Math.max(0, low - 2);
    index <= Math.min(reference.length - 1, low + 2);
    index++
  ) {
    const sample = reference[index]
    if (
      sample.frequencyHz === null ||
      !Number.isFinite(sample.frequencyHz) ||
      sample.confidence < confidenceThreshold
    ) {
      continue
    }
    const distance = Math.abs(sample.timeSeconds - seconds)
    if (distance <= toleranceSeconds && distance < bestDistance) {
      best = sample
      bestDistance = distance
    }
  }
  return best
}

function collectPass(
  events: readonly LiveEvent[],
  startSeconds: number,
  endSeconds: number,
  confidenceThreshold: number,
  data: ExecutionData,
): void {
  const step = estimateStep(events, startSeconds - 0.5, endSeconds)
  for (let index = 0; index < events.length; index++) {
    const event = events[index]
    if (event.type === 'gap') {
      const start = Math.max(event.startSeconds, startSeconds)
      const end = Math.min(event.endSeconds, endSeconds)
      if (end > start) {
        data.intervals.push({
          startSeconds: start,
          endSeconds: end,
          valid: false,
          reason: 'capture',
        })
      }
      continue
    }
    const time = event.frame.timeSeconds
    if (time > endSeconds) continue
    const next = events[index + 1]
    const nextTime = next
      ? Math.min(eventTime(next), endSeconds)
      : Math.min(time + step, endSeconds)
    const end = nextTime > time ? nextTime : Math.min(time + step, endSeconds)
    const start = Math.max(time, startSeconds)
    if (!(end > start)) continue
    data.sampleCount += 1
    const confidence = Number.isFinite(event.frame.confidence)
      ? Math.min(1, Math.max(0, event.frame.confidence))
      : 0
    const valid =
      event.frame.voiced &&
      event.state === 'tracking' &&
      event.frame.frequencyHz !== null &&
      confidence >= confidenceThreshold
    const frequencyHz = valid ? (event.rawHz ?? event.frame.frequencyHz) : null
    if (valid && frequencyHz !== null && time >= startSeconds) {
      data.samples.push({ timeSeconds: time, frequencyHz, confidence })
    }
    data.intervals.push({
      startSeconds: start,
      endSeconds: end,
      valid: valid && frequencyHz !== null,
      reason: valid ? null : confidence < confidenceThreshold ? 'low_confidence' : 'silence',
    })
  }
}

/**
 * Coleta amostras válidas e intervalos classificados de um trecho. É a base
 * comum da revisão de região e da avaliação musical por nota, para que as duas
 * leiam exatamente os mesmos eventos e a mesma confiança.
 */
export function collectExecutionData(
  take: { region: (startSeconds: number, endSeconds: number) => readonly TakeRegion[] },
  startSeconds: number,
  endSeconds: number,
  options: { confidenceThreshold?: number } = {},
): ExecutionData {
  const start = Math.max(0, Math.min(startSeconds, endSeconds))
  const end = Math.max(start, Math.max(startSeconds, endSeconds))
  const confidenceThreshold = options.confidenceThreshold ?? STRONG_CONFIDENCE
  const data: ExecutionData = { samples: [], intervals: [], sampleCount: 0 }
  for (const region of take.region(start, end)) {
    collectPass(region.events, start, end, confidenceThreshold, data)
  }
  return data
}

function referenceComparison(
  validSamples: readonly ExecutionSample[],
  reference: readonly PianoRollPitchSample[],
  confidenceThreshold: number,
  toleranceSeconds: number,
): ExecutionReferenceComparison | null {
  const pairs: ReferencePair[] = []
  for (const sample of validSamples) {
    const match = nearestReference(
      reference,
      sample.timeSeconds,
      toleranceSeconds,
      confidenceThreshold,
    )
    if (!match || match.frequencyHz === null) continue
    pairs.push({
      cents: 1200 * Math.log2(sample.frequencyHz / match.frequencyHz),
      executionHz: sample.frequencyHz,
      referenceHz: match.frequencyHz,
    })
  }
  if (pairs.length === 0) return null

  const referenceHz = median(pairs.map((pair) => pair.referenceHz))
  const octaves: number[] = []
  for (const pair of pairs) {
    const octave = Math.round(pair.cents / 1200)
    const residual = pair.cents - octave * 1200
    if (Math.abs(residual) <= 50) octaves.push(octave)
  }
  const octaveMode = mode(octaves)
  const octaveDifference =
    octaveMode !== null && octaves.length >= Math.ceil(pairs.length * 0.8) ? octaveMode : null

  return {
    note: midiToNoteLabel(Math.round(frequencyToPitch(referenceHz))),
    medianHz: referenceHz,
    executionMedianHz: median(pairs.map((pair) => pair.executionHz)),
    cents: median(pairs.map((pair) => pair.cents)),
    absCents: median(pairs.map((pair) => Math.abs(pair.cents))),
    octaveDifference,
    matchedSamples: pairs.length,
    matchedRatio: pairs.length / validSamples.length,
  }
}

/**
 * Resume um trecho da execução sem alterar a trajetória original. A leitura é
 * limitada à janela pedida: o chamador não precisa reconstruir a captura inteira.
 */
export function analyzeExecutionRegion(
  take: { region: (startSeconds: number, endSeconds: number) => readonly TakeRegion[] },
  startSeconds: number,
  endSeconds: number,
  reference: readonly PianoRollPitchSample[] = [],
  options: { confidenceThreshold?: number; matchToleranceSeconds?: number } = {},
): ExecutionRegionAnalysis {
  const start = Math.max(0, Math.min(startSeconds, endSeconds))
  const end = Math.max(start, Math.max(startSeconds, endSeconds))
  const confidenceThreshold = options.confidenceThreshold ?? STRONG_CONFIDENCE
  const toleranceSeconds = options.matchToleranceSeconds ?? DEFAULT_MATCH_TOLERANCE_SECONDS
  const data = collectExecutionData(take, start, end, { confidenceThreshold })
  const validSamples = data.samples

  const analyzedSeconds = unionSeconds(data.intervals)
  const validSeconds = unionSeconds(data.intervals, true)
  const frequencies = validSamples.map((sample) => sample.frequencyHz)
  const pitches = frequencies.map((frequencyHz) => frequencyToPitch(frequencyHz))
  const nearestMidi = pitches.map((pitch) => Math.round(pitch))
  const medianHz = frequencies.length > 0 ? median(frequencies) : null
  const predominant = mode(nearestMidi)
  const meanPitch =
    pitches.length > 0 ? pitches.reduce((sum, pitch) => sum + pitch, 0) / pitches.length : null
  const stabilityCents =
    pitches.length >= 2 && meanPitch !== null
      ? Math.sqrt(
          pitches.reduce((sum, pitch) => sum + (pitch - meanPitch) ** 2, 0) / pitches.length,
        ) * 100
      : null
  const cents =
    pitches.length > 0
      ? median(pitches.map((pitch, index) => (pitch - nearestMidi[index]) * 100))
      : null
  const enoughData = validSamples.length >= MIN_VALID_SAMPLES
  const insufficientReason: ExecutionRegionAnalysis['insufficientReason'] =
    analyzedSeconds <= 0
      ? 'no_capture'
      : validSamples.length === 0
        ? 'no_pitch'
        : enoughData
          ? null
          : 'too_short'

  return {
    startSeconds: start,
    endSeconds: end,
    durationSeconds: end - start,
    analyzedSeconds,
    validSeconds,
    validRatio: analyzedSeconds > 0 ? validSeconds / analyzedSeconds : 0,
    sampleCount: data.sampleCount,
    validSampleCount: validSamples.length,
    note: predominant === null ? null : midiToNoteLabel(predominant),
    octave: predominant === null ? null : Math.floor(predominant / 12) - 1,
    medianHz,
    minHz: frequencies.length > 0 ? Math.min(...frequencies) : null,
    maxHz: frequencies.length > 0 ? Math.max(...frequencies) : null,
    cents,
    stabilityCents,
    gaps: mergeGaps(data.intervals),
    reference: referenceComparison(validSamples, reference, confidenceThreshold, toleranceSeconds),
    enoughData,
    insufficientReason,
  }
}
