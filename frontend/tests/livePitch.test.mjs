import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createLiveHistory } from '../src/audio/live/history.ts'
import { createPitchTracker } from '../src/audio/live/pitchTracker.ts'
import { createStreamingPitch } from '../src/audio/live/streamingPitch.ts'

const origin = 123456
const sessionId = 7

function block(first, samples, id = sessionId) {
  return { sessionId: id, origin, firstSample: origin + first, samples }
}

function replay(rate, input, sizes = [479, 511, 193], maxHz = 1200) {
  const stream = createStreamingPitch(sessionId, rate, maxHz)
  const events = []
  let i = 0
  for (let start = 0; start < input.length; i++) {
    const end = Math.min(input.length, start + sizes[i % sizes.length])
    events.push(...stream.push(block(start, input.subarray(start, end))))
    start = end
  }
  return events
}

function harmonic(rate, seconds, hz, gain = 1) {
  return Float32Array.from({ length: Math.round(rate * seconds) }, (_, i) => {
    const angle = (2 * Math.PI * hz * i) / rate
    return gain * (0.22 * Math.sin(angle) + 0.31 * Math.sin(2 * angle) + 0.09 * Math.sin(3 * angle))
  })
}

const cents = (hz, target) => 1200 * Math.log2(hz / target)
const median = (values) => [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)]

test('estimates quiet and harmonic tones across the live range with the accuracy and coverage gates', () => {
  const frequencies = [82.4069, 110, 130.8128, 220, 261.6256, 440, 880, 987.7666, 1046.5023]
  for (const rate of [44100, 48000, 96000]) {
    for (const hz of frequencies) {
      const frames = replay(rate, harmonic(rate, 0.26, hz, hz === 110 ? 0.008 : 1)).map(
        (event) => event.frame,
      )
      const errors = frames
        .filter((frame) => frame.voiced)
        .map((frame) => cents(frame.frequencyHz, hz))
      assert.ok(errors.length / frames.length >= 0.95, `coverage at ${rate} Hz, tone ${hz}`)
      assert.ok(median(errors.map(Math.abs)) <= 15, `error at ${rate} Hz, tone ${hz}`)
      assert.ok(
        errors.filter((err) => Math.abs(Math.abs(err) - 1200) <= 50).length / errors.length <= 0.01,
      )
    }
  }
  const nearLimit = replay(48000, harmonic(48000, 0.24, 987.7666), [480], 1000)
  assert.ok(
    nearLimit.every(
      ({ frame }) => frame.voiced && Math.abs(cents(frame.frequencyHz, 987.7666)) < 15,
    ),
  )
  const aboveLimit = replay(48000, harmonic(48000, 0.24, 1046.5023), [480], 1000)
  assert.ok(aboveLimit.every(({ state, frame }) => state === 'uncertain' && !frame.voiced))
})

test('distinguishes digital silence from audible noise without assigning either a pitch', () => {
  const rate = 48000
  let random = 9287
  const noise = Float32Array.from({ length: rate / 2 }, () => {
    random = (Math.imul(random, 1664525) + 1013904223) >>> 0
    return random / 2 ** 32 - 0.5
  })
  const silence = replay(rate, new Float32Array(rate / 2))
  const noisy = replay(rate, noise)
  assert.ok(silence.length > 30)
  assert.ok(silence.every(({ state, frame }) => state === 'quiet' && frame.frequencyHz === null))
  assert.ok(noisy.every(({ state, frame }) => state === 'uncertain' && frame.frequencyHz === null))
})

test('preserves vibrato direction and a rising glissando without octave jumps', () => {
  const rate = 24000
  let phase = 0
  const vibrato = Float32Array.from({ length: rate }, (_, i) => {
    const hz = 440 * 2 ** ((50 * Math.sin((2 * Math.PI * 5.5 * i) / rate)) / 1200)
    phase += (2 * Math.PI * hz) / rate
    return 0.5 * Math.sin(phase)
  })
  const deviations = replay(rate, vibrato, [240]).map(({ frame }) => cents(frame.frequencyHz, 440))
  assert.ok(Math.min(...deviations) < -35)
  assert.ok(Math.max(...deviations) > 35)
  assert.ok(deviations.every((value) => Math.abs(value) < 65))

  phase = 0
  const glide = Float32Array.from({ length: rate / 2 }, (_, i) => {
    const hz = 220 * 2 ** (i / (rate / 2))
    phase += (2 * Math.PI * hz) / rate
    return 0.5 * Math.sin(phase)
  })
  const pitches = replay(rate, glide).map(({ frame }) => frame.frequencyHz)
  assert.ok(pitches[0] < 240 && pitches.at(-1) > 408)
  assert.ok(pitches.slice(1).every((hz, i) => hz > pitches[i] && cents(hz, pitches[i]) < 60))
})

test('rejects an isolated octave change and accepts a confirmed one without smoothing across it', () => {
  const tracker = createPitchTracker()
  const observe = (hz) => tracker.observe(0, 'tracking', hz, 0.99)
  assert.equal(observe(220).state, 'tracking')
  assert.equal(observe(440).state, 'uncertain')
  assert.ok(Math.abs(observe(220).frame.frequencyHz - 220) < 0.01)
  assert.equal(observe(440).frame.frequencyHz, null)
  assert.ok(Math.abs(observe(441).frame.frequencyHz - 441) < 0.01)
  tracker.reset()
  assert.equal(observe(220).state, 'tracking')
})

test('stitches arbitrary blocks identically and uses frame centers on the input clock', () => {
  const rate = 44100
  const data = harmonic(rate, 0.4, 440)
  const irregular = replay(rate, data)
  assert.deepEqual(irregular, replay(rate, data, [data.length]))
  const first = irregular[0].frame.timeSeconds
  const analysisRate = rate / 2
  const hop = Math.round(analysisRate * 0.012) / analysisRate
  const halfWindow = Math.round(analysisRate * 0.048) / (2 * analysisRate)
  assert.ok(Math.abs(first - hop - halfWindow) < 1e-12)
  for (let i = 1; i < irregular.length; i++) {
    assert.ok(Math.abs(irregular[i].frame.timeSeconds - first - hop * i) < 1e-12)
  }
})

test('marks dropped samples, ignores stale or duplicate blocks, and warms up after a gap', () => {
  const rate = 48000
  const stream = createStreamingPitch(sessionId, rate, 1000)
  const tone = harmonic(rate, 0.12, 220)
  assert.ok(stream.push(block(0, tone)).length)
  assert.deepEqual(stream.push(block(0, tone)), [])
  assert.deepEqual(stream.push(block(tone.length, tone, 999)), [])
  const resumedAt = rate / 4
  const gap = stream.push(block(resumedAt, tone.subarray(0, rate / 50)))
  assert.deepEqual(gap, [{ type: 'gap', startSeconds: 0.12, endSeconds: 0.25 }])
  const recovered = stream.push(block(resumedAt + rate / 50, tone.subarray(rate / 50)))
  assert.ok(recovered.length && recovered[0].frame.timeSeconds >= 0.25 + 0.024)
  assert.ok(
    recovered.every(({ frame }) => frame.voiced && Math.abs(cents(frame.frequencyHz, 220)) < 15),
  )
})

test('bounds a 30-minute history and clears pitch when the capture stops producing frames', () => {
  const rate = 16000
  const stream = createStreamingPitch(sessionId, rate, 1000)
  const history = createLiveHistory()
  const quiet = new Float32Array(rate / 10)
  for (let i = 0; i < 18000; i++) {
    history.append(stream.push(block(i * quiet.length, quiet)), (i + 1) / 10)
    assert.ok(history.events.length < 850)
  }
  assert.ok(history.events[0].frame.timeSeconds >= 1790)
  assert.ok(history.events.at(-1).frame.timeSeconds >= 1799.95)
  assert.equal(history.current(1800).state, 'quiet')
  assert.equal(history.current(1800.2), 'missing')
})
