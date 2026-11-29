import {
  HISTORY_SECONDS,
  STALE_PITCH_SECONDS,
  type LiveEvent,
  type LiveObservation,
} from './protocol.ts'

export type LiveReadout = LiveObservation | 'missing' | null

export function eventEnd(event: LiveEvent): number {
  return event.type === 'gap' ? event.endSeconds : event.frame.timeSeconds
}

export function createLiveHistory() {
  const events: LiveEvent[] = []

  function trim(now: number) {
    const first = events.findIndex((event) => eventEnd(event) >= now - HISTORY_SECONDS)
    if (first === -1) events.length = 0
    else if (first > 0) events.splice(0, first)
  }

  return {
    events,
    append(batch: LiveEvent[], now: number) {
      events.push(...batch)
      trim(now)
    },
    trim,
    current(now: number): LiveReadout {
      const latest = events.at(-1)
      if (!latest) return now >= STALE_PITCH_SECONDS ? 'missing' : null
      if (latest.type === 'gap' || now - eventEnd(latest) >= STALE_PITCH_SECONDS) return 'missing'
      return latest
    },
    finish(now: number) {
      const latest = events.at(-1)
      const end = latest ? eventEnd(latest) : 0
      if (now - end >= STALE_PITCH_SECONDS) {
        events.push({ type: 'gap', startSeconds: end, endSeconds: now })
      }
      trim(now)
    },
    clear() {
      events.length = 0
    },
  }
}

export type LiveHistory = ReturnType<typeof createLiveHistory>
