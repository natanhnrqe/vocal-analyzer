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

export function songPosition(
  heardAt: number,
  interval: PlaybackInterval,
  excerpt: PlaybackExcerpt | null = null,
): number {
  const elapsed = Math.max(0, heardAt - interval.startsAt)
  if (excerpt) return excerptPosition(interval.offset - excerpt.start + elapsed, excerpt)
  return clamp(interval.offset + elapsed, interval.offset, interval.duration)
}

export interface CaptureAlignment {
  /** Ignore batches sampled before the microphone was armed for this interval. */
  armedAt: number
  delaySeconds: number
  /** Playback graph time of an interruption, independent of device latency. */
  endedAt?: number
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
  const lastAllowed = Math.min(duration, offset + (alignment.endedAt ?? Infinity) - startsAt)
  const aligned: LiveEvent[] = []
  for (const event of events) {
    if (event.type === 'gap') {
      const startSeconds = Math.max(firstAllowed, event.startSeconds + correction)
      const endSeconds = Math.min(lastAllowed, event.endSeconds + correction)
      if (endSeconds > startSeconds) aligned.push({ type: 'gap', startSeconds, endSeconds })
      continue
    }
    const seconds = event.frame.timeSeconds + correction
    if (seconds < firstAllowed || seconds > lastAllowed) continue
    aligned.push({ ...event, frame: { ...event.frame, timeSeconds: seconds } })
  }
  return aligned
}

/** Partition a batch at loop boundaries while preserving the captured side of each pass. */
export function alignCapturePasses(
  events: readonly LiveEvent[],
  contextOrigin: number,
  interval: PlaybackInterval,
  alignment: CaptureAlignment,
  excerpt: PlaybackExcerpt | null,
) {
  if (!excerpt?.repeat) {
    const scope = excerpt ? { ...interval, duration: excerpt.end } : interval
    const aligned = alignCapture(events, contextOrigin, scope, alignment)
    return aligned.length ? [{ pass: 0, events: aligned }] : []
  }

  const length = excerpt.end - excerpt.start
  // A resumed loop starts inside the first pass. Later passes begin at its left edge.
  const origin = interval.startsAt - (interval.offset - excerpt.start)
  const elapsed = (seconds: number) => contextOrigin + seconds - alignment.delaySeconds - origin
  const groups = new Map<number, LiveEvent[]>()
  function add(pass: number, event: LiveEvent) {
    const group = groups.get(pass)
    if (group) group.push(event)
    else groups.set(pass, [event])
  }
  for (const event of events) {
    if (event.type === 'gap') {
      const first = Math.max(0, Math.floor(elapsed(event.startSeconds) / length))
      const last = Math.max(first, Math.ceil(elapsed(event.endSeconds) / length) - 1)
      add(first, event)
      if (last > first) add(last, event)
    } else {
      const pass = Math.floor(elapsed(event.frame.timeSeconds) / length)
      if (pass >= 0) add(pass, event)
    }
  }
  const result: { pass: number; events: LiveEvent[] }[] = []
  for (const [pass, group] of groups) {
    const passStart = origin + pass * length
    const startsAt = Math.max(interval.startsAt, passStart)
    const scope = { startsAt, offset: excerpt.start + startsAt - passStart, duration: excerpt.end }
    const aligned = alignCapture(group, contextOrigin, scope, alignment)
    if (aligned.length) result.push({ pass, events: aligned })
  }
  return result
}
