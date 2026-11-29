const TAPS = 63
const DELAY = (TAPS - 1) / 2

// A windowed-sinc filter before integer downsampling. Report centers in the
// input clock, so group delay changes availability without shifting timestamps.
export function createDecimator(inputRate: number, emit: (sample: number, index: number) => void) {
  const factor = inputRate > 32000 ? Math.round(inputRate / 24000) : 1
  const samples = new Float32Array(TAPS)
  const taps = new Float64Array(TAPS)
  const cutoff = 0.4 / factor
  let gain = 0
  for (let i = 0; i < TAPS; i++) {
    const distance = i - DELAY
    const sinc =
      distance === 0 ? 2 * cutoff : Math.sin(2 * Math.PI * cutoff * distance) / (Math.PI * distance)
    taps[i] = sinc * (0.54 - 0.46 * Math.cos((2 * Math.PI * i) / (TAPS - 1)))
    gain += taps[i]
  }
  for (let i = 0; i < TAPS; i++) taps[i] /= gain

  let position = 0
  let available = 0

  function push(sample: number, index: number) {
    if (factor === 1) {
      emit(sample, index)
      return
    }
    samples[position] = sample
    position = (position + 1) % TAPS
    if (available < TAPS) available++
    const center = index - DELAY
    if (available < TAPS || center % factor !== 0) return

    let value = 0
    let ring = position
    for (let i = 0; i < TAPS; i++) {
      value += samples[ring] * taps[i]
      ring++
      if (ring === TAPS) ring = 0
    }
    emit(value, center / factor)
  }

  return {
    factor,
    rate: inputRate / factor,
    push,
    reset() {
      position = 0
      available = 0
    },
  }
}
