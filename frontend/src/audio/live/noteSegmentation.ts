/**
 * Segmentação de notas para o monitor ao vivo.
 *
 * Espelha o algoritmo de `backend/app/audio_engine/segmentation.py` com os
 * mesmos parâmetros. O backend continua sendo a fonte autoritativa para a
 * análise offline; aqui o objetivo é desenhar blocos de nota no piano roll sem
 * depender de uma nova requisição.
 *
 * O resultado é derivado dos eventos brutos: o histórico e a curva contínua
 * nunca são alterados. A última nota em andamento é marcada como provisória
 * até que seu fim seja confirmado por silêncio, incerteza ou troca de pitch.
 */

import type { LiveEvent } from './protocol.ts'

export interface SegmentationConfig {
  minNoteSeconds: number
  minNoteSamples: number
  smoothingSeconds: number
  driftWindowSeconds: number
  maxDriftCentsPerSecond: number
  maxSpreadCents: number
  noteChangeCents: number
  maxInterruptionSeconds: number
}

/** Padrões idênticos aos do backend (voz cantada). */
export const DEFAULT_SEGMENTATION_CONFIG: SegmentationConfig = {
  minNoteSeconds: 0.12,
  minNoteSamples: 3,
  smoothingSeconds: 0.1,
  driftWindowSeconds: 0.2,
  maxDriftCentsPerSecond: 150,
  maxSpreadCents: 120,
  noteChangeCents: 100,
  maxInterruptionSeconds: 0.06,
}

const CENTS_PER_SEMITONE = 100
const TIME_EPSILON = 1e-9
/** Long enough to cover a full cycle of slow vibrato (1.5-3 Hz). */
const VIBRATO_WINDOW_SECONDS = 0.6
const A4_FREQUENCY_HZ = 440
const A4_MIDI = 69
const NOTE_NAMES = ['C', 'C♯', 'D', 'D♯', 'E', 'F', 'F♯', 'G', 'G♯', 'A', 'A♯', 'B'] as const

export interface SegmentedNote {
  startSeconds: number
  endSeconds: number
  frequencyHz: number
  midi: number
  name: string
  octave: number
  cents: number
  confidence: number
  /** A nota ainda pode crescer; o fim não foi confirmado. */
  provisional: boolean
}

interface Sample {
  timeSeconds: number
  frequencyHz: number | null
  midi: number | null
  confidence: number
  reliable: boolean
  hardBreak: boolean
}

interface Core {
  startIndex: number
  endIndex: number
  centerMidi: number
}

function frequencyToMidi(frequencyHz: number): number {
  return A4_MIDI + 12 * Math.log2(frequencyHz / A4_FREQUENCY_HZ)
}

function median(values: readonly number[]): number {
  if (values.length === 0) return 0
  const sorted = [...values].sort((a, b) => a - b)
  const middle = Math.floor(sorted.length / 2)
  return sorted.length % 2 === 1 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2
}

function lowerBound(times: readonly number[], value: number): number {
  let lo = 0
  let hi = times.length
  while (lo < hi) {
    const mid = (lo + hi) >> 1
    if (times[mid] < value) lo = mid + 1
    else hi = mid
  }
  return lo
}

function upperBound(times: readonly number[], value: number): number {
  let lo = 0
  let hi = times.length
  while (lo < hi) {
    const mid = (lo + hi) >> 1
    if (times[mid] <= value) lo = mid + 1
    else hi = mid
  }
  return lo
}

function toSamples(events: readonly LiveEvent[]): Sample[] {
  const samples: Sample[] = []
  for (const event of events) {
    if (event.type === 'gap') {
      // Duas quebras: uma encerra a nota anterior, outra garante que a
      // próxima observação comece uma sequência nova. Lacunas nunca são
      // atravessadas, mesmo que o pitch coincida.
      samples.push({
        timeSeconds: event.startSeconds,
        frequencyHz: null,
        midi: null,
        confidence: 0,
        reliable: false,
        hardBreak: true,
      })
      samples.push({
        timeSeconds: event.endSeconds,
        frequencyHz: null,
        midi: null,
        confidence: 0,
        reliable: false,
        hardBreak: true,
      })
      continue
    }
    const { frame, state } = event
    const frequencyHz = state === 'tracking' && frame.voiced ? frame.frequencyHz : null
    samples.push({
      timeSeconds: frame.timeSeconds,
      frequencyHz,
      midi: frequencyHz === null ? null : frequencyToMidi(frequencyHz),
      confidence: frame.confidence,
      reliable: frequencyHz !== null,
      hardBreak: false,
    })
  }
  return samples
}

function splitRuns(samples: readonly Sample[], config: SegmentationConfig): Sample[][] {
  const runs: Sample[][] = []
  let current: Sample[] = []
  let lastReliable: number | null = null

  function flush() {
    if (current.length > 0) runs.push(current)
    current = []
    lastReliable = null
  }

  for (const sample of samples) {
    if (sample.hardBreak) {
      flush()
      continue
    }
    if (sample.reliable) {
      if (
        current.length > 0 &&
        lastReliable !== null &&
        sample.timeSeconds - lastReliable > config.maxInterruptionSeconds + TIME_EPSILON
      ) {
        flush()
      }
      current.push(sample)
      lastReliable = sample.timeSeconds
    } else if (
      current.length > 0 &&
      lastReliable !== null &&
      sample.timeSeconds - lastReliable > config.maxInterruptionSeconds + TIME_EPSILON
    ) {
      flush()
    }
  }
  flush()
  return runs
}

function windowIndices(
  times: readonly number[],
  index: number,
  widthSeconds: number,
): [number, number] {
  const half = widthSeconds / 2
  let lo = lowerBound(times, times[index] - half)
  let hi = upperBound(times, times[index] + half)
  if (times[hi - 1] - times[lo] < widthSeconds * 0.6) {
    if (lo === 0) hi = upperBound(times, times[0] + widthSeconds)
    else if (hi === times.length) lo = lowerBound(times, times[times.length - 1] - widthSeconds)
  }
  return [lo, hi]
}

function medianSmooth(times: readonly number[], midis: readonly number[], width: number): number[] {
  return times.map((_, index) => {
    const [lo, hi] = windowIndices(times, index, width)
    return median(midis.slice(lo, hi))
  })
}

function stableFlags(
  times: readonly number[],
  smoothed: readonly number[],
  config: SegmentationConfig,
): boolean[] {
  return times.map((_, index) => {
    const stableAt = (widthSeconds: number) => {
      const [lo, hi] = windowIndices(times, index, widthSeconds)
      if (hi - lo < 2) return false
      const span = times[hi - 1] - times[lo]
      const drift = span > 0 ? ((smoothed[hi - 1] - smoothed[lo]) * CENTS_PER_SEMITONE) / span : 0
      const slice = smoothed.slice(lo, hi)
      const spread = (Math.max(...slice) - Math.min(...slice)) * CENTS_PER_SEMITONE
      return Math.abs(drift) <= config.maxDriftCentsPerSecond && spread <= config.maxSpreadCents
    }
    // A short window keeps the onset responsive; a longer one covers a full
    // cycle of slow vibrato (1.5-3 Hz), whose half-cycle otherwise looks like a
    // real pitch drift. Real ramps fail both because they never return.
    //
    // The third window is as short as the shortest note we accept. A brief
    // note between two longer ones has no span wide enough to satisfy either
    // window without also including its neighbours, so it used to be swallowed.
    // A plateau that lasts at least `minNoteSeconds` is itself evidence of a
    // note, and this only adds an acceptance path: vibrato and long notes stay
    // covered by the windows above.
    return (
      stableAt(config.driftWindowSeconds) ||
      stableAt(VIBRATO_WINDOW_SECONDS) ||
      stableAt(config.minNoteSeconds)
    )
  })
}

function findCores(
  times: readonly number[],
  midis: readonly number[],
  stable: readonly boolean[],
  config: SegmentationConfig,
): Core[] {
  const cores: Core[] = []
  let index = 0
  while (index < times.length) {
    if (!stable[index]) {
      index += 1
      continue
    }
    let end = index
    while (end + 1 < times.length && stable[end + 1]) end += 1
    cores.push({
      startIndex: index,
      endIndex: end,
      centerMidi: median(midis.slice(index, end + 1)),
    })
    index = end + 1
  }

  const merged: Core[] = []
  const mergeGap = Math.max(config.maxInterruptionSeconds, config.smoothingSeconds)
  for (const core of cores) {
    const previous = merged.at(-1)
    if (previous) {
      const gap = times[core.startIndex] - times[previous.endIndex]
      const distance = Math.abs(core.centerMidi - previous.centerMidi) * CENTS_PER_SEMITONE
      if (gap <= mergeGap + TIME_EPSILON && distance < config.noteChangeCents) {
        merged[merged.length - 1] = {
          startIndex: previous.startIndex,
          endIndex: core.endIndex,
          centerMidi: median(midis.slice(previous.startIndex, core.endIndex + 1)),
        }
        continue
      }
    }
    merged.push(core)
  }
  return merged
}

function assignSamples(
  midis: readonly number[],
  cores: readonly Core[],
  config: SegmentationConfig,
): number[][] {
  const assigned: number[][] = cores.map(() => [])
  const radius = config.noteChangeCents / CENTS_PER_SEMITONE
  let previous = -1
  let next = 0

  midis.forEach((midi, index) => {
    // Core runs are disjoint in time. A frame inside a run belongs to that
    // note even if another run of the same pitch exists seconds later; without
    // this locality, repeated notes shared a center and produced overlapping
    // blocks spanning the whole phrase. Transition frames go to the closest
    // neighbouring run by pitch.
    while (next < cores.length && cores[next].endIndex < index) next += 1
    if (next < cores.length && cores[next].startIndex <= index) {
      previous = next
      next += 1
    }
    if (previous >= 0 && index <= cores[previous].endIndex) {
      if (Math.abs(midi - cores[previous].centerMidi) <= radius) assigned[previous].push(index)
      return
    }
    const candidates: number[] = []
    if (previous >= 0) candidates.push(previous)
    if (next < cores.length) candidates.push(next)
    if (candidates.length === 0) return

    let chosen = candidates[0]
    let chosenDistance = Math.abs(midi - cores[chosen].centerMidi)
    for (const candidate of candidates.slice(1)) {
      const distance = Math.abs(midi - cores[candidate].centerMidi)
      if (distance < chosenDistance) {
        chosen = candidate
        chosenDistance = distance
      }
    }
    if (chosenDistance <= radius) assigned[chosen].push(index)
  })
  return assigned
}

function describeNote(frequencyHz: number) {
  const exactMidi = frequencyToMidi(frequencyHz)
  const midi = Math.round(exactMidi)
  const pitchClass = ((midi % 12) + 12) % 12
  return {
    midi,
    name: NOTE_NAMES[pitchClass],
    octave: Math.floor(midi / 12) - 1,
    cents: (exactMidi - midi) * CENTS_PER_SEMITONE,
  }
}

function segmentRun(run: readonly Sample[], config: SegmentationConfig): SegmentedNote[] {
  if (run.length < config.minNoteSamples) return []

  const times = run.map((sample) => sample.timeSeconds)
  const midis = run.map((sample) => sample.midi as number)
  const smoothed = medianSmooth(times, midis, config.smoothingSeconds)
  const stable = stableFlags(times, smoothed, config)
  const cores = findCores(times, midis, stable, config)
  if (cores.length === 0) return []

  const assigned = assignSamples(midis, cores, config)
  const notes: SegmentedNote[] = []
  for (const indices of assigned) {
    // Assignment can jump over a deep excursion and come back to the same
    // center. A note must cover only its own contiguous frames; otherwise one
    // block would swallow an intervening phrase (or a different note).
    for (const group of splitAssignedRuns(indices, times, config)) {
      if (group.length < config.minNoteSamples) continue
      const first = group[0]
      const last = group[group.length - 1]
      if (times[last] - times[first] < config.minNoteSeconds) continue
      const frequencies = group.map((index) => run[index].frequencyHz as number)
      const frequencyHz = median(frequencies)
      const description = describeNote(frequencyHz)
      if (description.midi < 0 || description.midi > 127) continue
      const confidence = group.reduce((sum, index) => sum + run[index].confidence, 0) / group.length
      notes.push({
        startSeconds: times[first],
        endSeconds: times[last],
        frequencyHz,
        ...description,
        confidence,
        provisional: false,
      })
    }
  }
  return notes
}

function splitAssignedRuns(
  indices: readonly number[],
  times: readonly number[],
  config: SegmentationConfig,
): number[][] {
  const groups: number[][] = []
  let current: number[] = []
  for (const index of indices) {
    if (current.length > 0) {
      const previous = current[current.length - 1]
      if (times[index] - times[previous] > config.maxInterruptionSeconds + TIME_EPSILON) {
        groups.push(current)
        current = []
      }
    }
    current.push(index)
  }
  if (current.length > 0) groups.push(current)
  return groups
}

/**
 * Segmenta os eventos visíveis. O histórico não é modificado.
 *
 * @param events eventos brutos, em ordem cronológica
 * @param now instante atual da captura, para decidir se a última nota segue aberta
 */
export function segmentLiveNotes(
  events: readonly LiveEvent[],
  now: number,
  config: SegmentationConfig = DEFAULT_SEGMENTATION_CONFIG,
): SegmentedNote[] {
  const samples = toSamples(events)
  const notes: SegmentedNote[] = []
  for (const run of splitRuns(samples, config)) notes.push(...segmentRun(run, config))
  notes.sort((a, b) => a.startSeconds - b.startSeconds)

  let lastReliable: number | null = null
  for (const sample of samples) {
    if (sample.reliable) lastReliable = sample.timeSeconds
  }
  const last = notes.at(-1)
  if (
    last &&
    lastReliable !== null &&
    last.endSeconds >= lastReliable - TIME_EPSILON &&
    now - lastReliable <= config.maxInterruptionSeconds + TIME_EPSILON
  ) {
    last.provisional = true
  }
  return notes
}
