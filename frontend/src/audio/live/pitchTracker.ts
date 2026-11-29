import type { LiveObservation } from './protocol.ts'

const OCTAVE_TOLERANCE_CENTS = 80
const AGREEMENT_CENTS = 60
const RESET_MEDIAN_CENTS = 200

export function createPitchTracker() {
  let previous: number | null = null
  let pendingOctave: number | null = null
  const recent: number[] = []

  function reset() {
    previous = null
    pendingOctave = null
    recent.length = 0
  }

  function observe(
    timeSeconds: number,
    state: LiveObservation['state'],
    rawHz: number | null,
    confidence: number,
  ): LiveObservation {
    const empty = (reason: 'quiet' | 'uncertain'): LiveObservation => ({
      type: 'observation',
      state: reason,
      rawHz,
      frame: { timeSeconds, confidence, voiced: false, frequencyHz: null },
    })
    if (rawHz === null) {
      reset()
      return empty(state === 'quiet' ? 'quiet' : 'uncertain')
    }

    const cents = 1200 * Math.log2(rawHz)
    const change = previous === null ? 0 : Math.abs(cents - previous)
    if (Math.abs(change - 1200) <= OCTAVE_TOLERANCE_CENTS) {
      if (pendingOctave === null || Math.abs(cents - pendingOctave) > AGREEMENT_CENTS) {
        pendingOctave = cents
        recent.length = 0
        return empty('uncertain')
      }
    }

    pendingOctave = null
    previous = cents
    if (change > RESET_MEDIAN_CENTS) recent.length = 0
    recent.push(cents)
    if (recent.length > 3) recent.shift()
    const sorted = [...recent].sort((a, b) => a - b)
    const middle = Math.floor(sorted.length / 2)
    const median = (sorted[middle] + sorted[Math.floor((sorted.length - 1) / 2)]) / 2
    return {
      type: 'observation',
      state: 'tracking',
      rawHz,
      frame: { timeSeconds, confidence, voiced: true, frequencyHz: 2 ** (median / 1200) },
    }
  }

  return { observe, reset }
}
