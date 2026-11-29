import type { LiveReadout } from './history.ts'
import type { LiveObservation } from './protocol.ts'

/**
 * How long a reliable pitch may stay on screen after detection becomes
 * uncertain. This is a presentation choice, not a detection threshold, so it
 * must never be used to change the raw pitch estimate.
 */
export const DEFAULT_PITCH_RETENTION_SECONDS = 0.2

export type PitchPresentationState =
  'idle' | 'tracking' | 'retained' | 'uncertain' | 'quiet' | 'missing'

export interface PitchPresentation {
  /**
   * Presentation state. Only `tracking` is a fresh measurement; `retained`
   * reuses an earlier one and must be shown as such.
   */
  state: PitchPresentationState
  /** Latest raw readout, unmodified, keeping detection and presentation apart. */
  raw: LiveReadout
  /** Frequency the UI may show, or null when nothing reliable is available. */
  frequencyHz: number | null
  /** Raw observation that produced `frequencyHz`; null when there is none. */
  source: LiveObservation | null
  /** Seconds between the source measurement and the presentation time. */
  ageSeconds: number
}

export interface PitchPresenterOptions {
  /** Retention window for uncertain frames. Defaults to 0.2 s. */
  retentionSeconds?: number
}

type ReliableObservation = LiveObservation & {
  state: 'tracking'
  frame: {
    timeSeconds: number
    confidence: number
    voiced: true
    frequencyHz: number
  }
}

function isReliable(readout: LiveReadout): readout is ReliableObservation {
  return (
    readout !== null &&
    readout !== 'missing' &&
    readout.state === 'tracking' &&
    readout.frame.voiced &&
    readout.frame.frequencyHz !== null
  )
}

export function createPitchPresenter(options: PitchPresenterOptions = {}) {
  const retentionSeconds = options.retentionSeconds ?? DEFAULT_PITCH_RETENTION_SECONDS
  if (!Number.isFinite(retentionSeconds) || retentionSeconds < 0) {
    throw new Error('retentionSeconds must be a finite, non-negative number')
  }

  let lastReliable: ReliableObservation | null = null

  function reset() {
    lastReliable = null
  }

  function present(readout: LiveReadout, now: number): PitchPresentation {
    if (readout === null) {
      return { state: 'idle', raw: readout, frequencyHz: null, source: null, ageSeconds: 0 }
    }
    if (readout === 'missing') {
      // A capture gap or stalled stream breaks continuity; never bridge it.
      reset()
      return { state: 'missing', raw: readout, frequencyHz: null, source: null, ageSeconds: 0 }
    }
    if (isReliable(readout)) {
      lastReliable = readout
      return {
        state: 'tracking',
        raw: readout,
        frequencyHz: readout.frame.frequencyHz,
        source: readout,
        ageSeconds: 0,
      }
    }
    if (readout.state === 'quiet') {
      // Actual silence is its own state; do not mask it with an old pitch.
      reset()
      return { state: 'quiet', raw: readout, frequencyHz: null, source: null, ageSeconds: 0 }
    }

    // The tracker marks low periodicity and octave ambiguity as uncertain.
    // Hold the last reliable pitch only for the configured window.
    if (lastReliable !== null) {
      const ageSeconds = now - lastReliable.frame.timeSeconds
      if (ageSeconds >= 0 && ageSeconds <= retentionSeconds) {
        return {
          state: 'retained',
          raw: readout,
          frequencyHz: lastReliable.frame.frequencyHz,
          source: lastReliable,
          ageSeconds,
        }
      }
    }
    reset()
    return { state: 'uncertain', raw: readout, frequencyHz: null, source: null, ageSeconds: 0 }
  }

  return { present, reset, retentionSeconds }
}
