import type { LiveEvent } from '../../audio/live/protocol.ts'
import { clamp } from '../library/pianoRollModel.ts'

export interface PlaybackInterval {
  startsAt: number
  offset: number
  duration: number
}

export interface PlaybackExcerpt {
  start: number
  end: number
  repeat: boolean
}

export function excerptPosition(elapsed: number, excerpt: PlaybackExcerpt): number {
  const length = excerpt.end - excerpt.start
  const position = Math.max(0, elapsed)
  return excerpt.start + (excerpt.repeat ? position % length : Math.min(position, length))
}

/** Resampling can change the decoded duration by a fraction of a millisecond. */
export function playbackDuration(decoded: number, reference: number): number {
  return Math.abs(decoded - reference) < 0.005 ? reference : decoded
}

/** Estimate the AudioContext frame currently reaching the output device. */
export function heardContextTime(
  context: Pick<
    AudioContext,
    'getOutputTimestamp' | 'currentTime' | 'baseLatency' | 'outputLatency'
  >,
  now: number,
): number {
  const timestamp = context.getOutputTimestamp?.()
  if (
    timestamp?.contextTime !== undefined &&
    timestamp.contextTime > 0 &&
    timestamp.performanceTime !== undefined &&
    timestamp.performanceTime > 0 &&
    Math.abs(now - timestamp.performanceTime) < 500
  ) {
    return clamp(
      timestamp.contextTime + (now - timestamp.performanceTime) / 1000,
      0,
      context.currentTime,
    )
  }
  const bufferedSeconds = (context.baseLatency || 0) + (context.outputLatency || 0)
  return Math.max(0, context.currentTime - bufferedSeconds)
}

export function songPosition(heardAt: number, interval: PlaybackInterval): number {
  return clamp(interval.offset + heardAt - interval.startsAt, interval.offset, interval.duration)
}

export interface CaptureAlignment {
  /** Ignore batches sampled before the microphone was armed for this interval. */
  armedAt: number
  delaySeconds: number
}

/** Worker times describe the center sample of the detector window, before any delivery delay. */
export function alignCapture(
  events: readonly LiveEvent[],
  contextOrigin: number,
  interval: PlaybackInterval,
  alignment: CaptureAlignment,
): LiveEvent[] {
  const { startsAt, offset, duration } = interval
  const correction = contextOrigin - startsAt + offset - alignment.delaySeconds
  const firstAllowed = Math.max(offset, alignment.armedAt - contextOrigin + correction)
  const aligned: LiveEvent[] = []
  for (const event of events) {
    if (event.type === 'gap') {
      const startSeconds = Math.max(firstAllowed, event.startSeconds + correction)
      const endSeconds = Math.min(duration, event.endSeconds + correction)
      if (endSeconds > startSeconds) aligned.push({ type: 'gap', startSeconds, endSeconds })
      continue
    }
    const seconds = event.frame.timeSeconds + correction
    if (seconds < firstAllowed || seconds > duration) continue
    aligned.push({ ...event, frame: { ...event.frame, timeSeconds: seconds } })
  }
  return aligned
}

/** A repeated excerpt displays the latest pass through its original song coordinates. */
export function alignCapturePass(
  events: readonly LiveEvent[],
  contextOrigin: number,
  interval: PlaybackInterval,
  alignment: CaptureAlignment,
  excerpt: PlaybackExcerpt | null,
) {
  let pass = 0
  let scope = interval
  if (excerpt) {
    const length = excerpt.end - excerpt.start
    const last = events.at(-1)
    if (!last) return null
    if (excerpt.repeat) {
      const seconds = last.type === 'gap' ? last.endSeconds : last.frame.timeSeconds
      const elapsed = contextOrigin + seconds - alignment.delaySeconds - interval.startsAt
      const cycle = elapsed / length
      pass = Math.max(0, last.type === 'gap' ? Math.ceil(cycle) - 1 : Math.floor(cycle))
    }
    scope = { ...interval, startsAt: interval.startsAt + pass * length, duration: excerpt.end }
  }

  const aligned = alignCapture(events, contextOrigin, scope, alignment)
  const first = aligned[0]
  if (!first) return null
  const firstSeconds = first.type === 'gap' ? first.startSeconds : first.frame.timeSeconds
  return {
    pass,
    start: Math.min(firstSeconds, songPosition(alignment.armedAt, scope)),
    events: aligned,
  }
}
