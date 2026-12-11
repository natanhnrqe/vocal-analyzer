import { segmentLiveNotes } from '../../audio/live/noteSegmentation.ts'
import type { LiveEvent } from '../../audio/live/protocol.ts'
import {
  buildPitchSegments,
  describePitch,
  frequencyToPitch,
  type PianoRollNote,
  type PianoRollPitchSample,
} from '../library/pianoRollModel.ts'

function eventTime(event: LiveEvent): number {
  return event.type === 'gap' ? event.startSeconds : event.frame.timeSeconds
}

function sample(event: LiveEvent): PianoRollPitchSample {
  if (event.type === 'gap') {
    return { timeSeconds: event.startSeconds, frequencyHz: null, confidence: 0 }
  }
  return {
    timeSeconds: event.frame.timeSeconds,
    // Keep the measured curve for display. Stable note blocks use the tracker output.
    frequencyHz:
      event.frame.voiced && event.state === 'tracking'
        ? (event.rawHz ?? event.frame.frequencyHz)
        : null,
    confidence: event.frame.confidence,
  }
}

export function createSongTake() {
  const events: LiveEvent[] = []
  let version = 0

  function lowerBound(seconds: number, includeEqual = false) {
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

  function breakAt(seconds: number) {
    const index = lowerBound(seconds)
    events.length = index
    const previous = events.at(-1)
    if (previous?.type === 'gap' && previous.endSeconds > seconds) {
      events[index - 1] = { ...previous, endSeconds: seconds }
    }
    events.push({ type: 'gap', startSeconds: seconds, endSeconds: seconds })
    version++
  }

  function append(next: readonly LiveEvent[]) {
    if (next.length === 0) return
    const last = events.at(-1)
    let after = last === undefined ? -Infinity : eventTime(last)
    for (const event of next) {
      const seconds = eventTime(event)
      if (seconds < after) continue
      events.push(event)
      after = seconds
    }
    version++
  }

  function inWindow(start: number, end: number) {
    // Context at the edges keeps notes and lines intact where they enter the view.
    return events.slice(Math.max(0, lowerBound(start) - 1), lowerBound(end, true) + 1)
  }

  return {
    append,
    breakAt,
    isEmpty: () => events.length === 0,
    version: () => version,
    segments: (start: number, end: number) => buildPitchSegments(inWindow(start, end).map(sample)),
    notes(start: number, end: number, recording: boolean): PianoRollNote[] {
      const last = events.at(-1)
      const now = recording && last ? eventTime(last) : Infinity
      return segmentLiveNotes(inWindow(start - 0.75, end + 0.75), now).map((note) => ({
        id: `mic-${note.startSeconds}`,
        midi: note.midi,
        startSeconds: note.startSeconds,
        endSeconds: note.endSeconds,
        dashed: note.provisional,
      }))
    },
    at(seconds: number, tolerance: number) {
      const event = events[lowerBound(seconds, true) - 1]
      if (!event) return null
      const point = sample(event)
      if (point.frequencyHz === null || seconds - point.timeSeconds > tolerance) return null
      return {
        seconds: point.timeSeconds,
        pitch: describePitch({
          ...point,
          frequencyHz: point.frequencyHz,
          pitch: frequencyToPitch(point.frequencyHz),
        }),
      }
    },
    clear() {
      events.length = 0
      version++
    },
  }
}
