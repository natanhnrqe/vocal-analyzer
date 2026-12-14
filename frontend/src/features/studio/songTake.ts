import type { LiveEvent } from '../../audio/live/protocol.ts'
import {
  buildPitchSegments,
  describePitch,
  frequencyToPitch,
  type PianoRollPitchSample,
  type PianoRollPitchSegment,
} from '../library/pianoRollModel.ts'

export function eventTime(event: LiveEvent): number {
  return event.type === 'gap' ? event.startSeconds : event.frame.timeSeconds
}

export function eventEnd(event: LiveEvent): number {
  return event.type === 'gap' ? event.endSeconds : event.frame.timeSeconds
}

export function sample(event: LiveEvent): PianoRollPitchSample {
  if (event.type === 'gap') {
    return { timeSeconds: event.startSeconds, frequencyHz: null, confidence: 0 }
  }
  return {
    timeSeconds: event.frame.timeSeconds,
    frequencyHz:
      event.frame.voiced && event.state === 'tracking'
        ? (event.rawHz ?? event.frame.frequencyHz)
        : null,
    confidence: event.frame.confidence,
  }
}

function lowerBound(events: readonly LiveEvent[], seconds: number, includeEqual = false) {
  let low = 0
  let high = events.length
  while (low < high) {
    const middle = (low + high) >> 1
    const time = eventTime(events[middle])
    if (time < seconds || (includeEqual && time === seconds)) low = middle + 1
    else high = middle
  }
  return low
}

/** Fim estimado da passagem: última amostra mais o intervalo local entre amostras. */
function passTailEnd(events: readonly LiveEvent[]): number {
  const last = events.at(-1)!
  if (last.type === 'gap') return last.endSeconds
  const previous = events[events.length - 2]
  const step =
    previous && previous.type !== 'gap'
      ? Math.max(0.005, Math.min(0.25, last.frame.timeSeconds - previous.frame.timeSeconds))
      : 0.05
  return last.frame.timeSeconds + step
}

export interface TakeRegion {
  pass: number
  events: LiveEvent[]
}

export interface TakePassRange {
  pass: number
  startSeconds: number
  endSeconds: number
}

export function createSongTake() {
  const passes: LiveEvent[][] = []
  let pass: LiveEvent[] | null = null
  let version = 0
  let voiced = false

  function append(next: readonly LiveEvent[]) {
    if (next.length === 0) return
    if (!pass) {
      pass = []
      passes.push(pass)
    }
    for (const event of next) {
      const previous = pass.at(-1)
      if (previous && eventTime(event) < eventTime(previous)) continue
      pass.push(event)
      if (!voiced) voiced = sample(event).frequencyHz !== null
    }
    version++
  }

  return {
    append,
    breakPass() {
      pass = null
    },
    isEmpty: () => !voiced,
    version: () => version,
    /** Eventos brutos que tocam a janela, separados por passagem. */
    region(startSeconds: number, endSeconds: number): TakeRegion[] {
      const result: TakeRegion[] = []
      for (let passIndex = 0; passIndex < passes.length; passIndex++) {
        const events = passes[passIndex]
        if (eventTime(events[0]) > endSeconds || passTailEnd(events) < startSeconds) continue
        const visible = events.slice(
          Math.max(0, lowerBound(events, startSeconds) - 2),
          lowerBound(events, endSeconds, true) + 1,
        )
        if (visible.length > 0) result.push({ pass: passIndex, events: visible })
      }
      return result
    },
    /** Intervalos de cada passagem, para navegação na revisão. */
    passRanges(): TakePassRange[] {
      return passes.map((events, pass) => ({
        pass,
        startSeconds: eventTime(events[0]),
        endSeconds: passTailEnd(events),
      }))
    },
    segments(start: number, end: number): PianoRollPitchSegment[] {
      const result: PianoRollPitchSegment[] = []
      for (const events of passes) {
        if (eventTime(events[0]) > end || eventEnd(events.at(-1)!) < start) continue
        // Keep one sample on each edge for clipping, without joining distinct passes.
        const visible = events.slice(
          Math.max(0, lowerBound(events, start) - 1),
          lowerBound(events, end, true) + 1,
        )
        for (const segment of buildPitchSegments(visible.map(sample))) result.push(segment)
      }
      return result
    },
    /** Cópia ordenada das passagens para salvamento explícito. */
    snapshot(): LiveEvent[][] {
      return passes.map((events) => [...events])
    },
    /** Substitui a captura em memória por uma execução persistida. */
    load(next: readonly (readonly LiveEvent[])[]) {
      passes.length = 0
      pass = null
      voiced = false
      for (const events of next) {
        if (events.length === 0) continue
        const copy = [...events]
        passes.push(copy)
        if (!voiced && copy.some((event) => sample(event).frequencyHz !== null)) voiced = true
      }
      version++
    },
    at(seconds: number, tolerance: number) {
      for (let i = passes.length - 1; i >= 0; i--) {
        const events = passes[i]
        const event = events[lowerBound(events, seconds, true) - 1]
        if (!event || seconds - eventEnd(event) > tolerance) continue
        const point = sample(event)
        if (point.frequencyHz === null) return null
        return {
          seconds: point.timeSeconds,
          pitch: describePitch({
            ...point,
            frequencyHz: point.frequencyHz,
            pitch: frequencyToPitch(point.frequencyHz),
          }),
        }
      }
      return null
    },
    clear() {
      passes.length = 0
      pass = null
      voiced = false
      version++
    },
  }
}
