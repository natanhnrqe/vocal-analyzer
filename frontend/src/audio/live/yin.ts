import { LIVE_MIN_HZ } from './protocol.ts'

const QUIET_RMS = 10 ** (-65 / 20)
const MIN_PERIODICITY = 0.84

interface Candidate {
  state: 'tracking' | 'quiet' | 'uncertain'
  frequencyHz: number | null
  periodicity: number
}

// YIN cumulative mean normalized difference (de Cheveigné and Kawahara, 2002).
// Use the same number of sample pairs for each lag, and reuse the scratch array.
export function createYin(rate: number, windowSize: number, maxHz: number) {
  const firstLag = Math.max(2, Math.floor(rate / (1.15 * maxHz)))
  const lastLag = Math.ceil(rate / LIVE_MIN_HZ) + 1
  const pairs = windowSize - lastLag
  const differences = new Float64Array(lastLag + 1)
  const energyLength = Math.round(rate * 0.012)
  const energyStart = Math.floor((windowSize - energyLength) / 2)
  differences[0] = 1

  function estimate(window: Float32Array): Candidate {
    let energy = 0
    for (let i = energyStart; i < energyStart + energyLength; i++) {
      energy += window[i] * window[i]
    }
    if (!Number.isFinite(energy) || energy < energyLength * QUIET_RMS ** 2) {
      return { state: 'quiet', frequencyHz: null, periodicity: 0 }
    }

    let sum = 0
    for (let lag = 1; lag <= lastLag; lag++) {
      let difference = 0
      for (let i = 0; i < pairs; i++) {
        const delta = window[i] - window[i + lag]
        difference += delta * delta
      }
      sum += difference
      differences[lag] = sum > 0 ? (difference * lag) / sum : 1
    }

    let best = 1
    for (let lag = firstLag; lag < lastLag; lag++) {
      const left = differences[lag - 1]
      const center = differences[lag]
      const right = differences[lag + 1]
      best = Math.min(best, center)
      if (center >= left || center > right || center > 1 - MIN_PERIODICITY) continue

      const shift = (left - right) / (2 * (left - 2 * center + right))
      const hz = rate / (lag + shift)
      const periodicity = 1 - center
      // Inspect troughs above the visible range so an out-of-range tone is
      // rejected before a longer period can make it appear an octave lower.
      return hz >= LIVE_MIN_HZ && hz <= maxHz
        ? { state: 'tracking', frequencyHz: hz, periodicity }
        : { state: 'uncertain', frequencyHz: null, periodicity }
    }
    return { state: 'uncertain', frequencyHz: null, periodicity: 1 - best }
  }

  return estimate
}
