import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createStreamingPitch } from '../src/audio/live/streamingPitch.ts'
import { shouldResolvePeriodDoubling } from '../src/audio/live/yin.ts'

const RATE = 48000
const origin = 123456
const sessionId = 11

function block(first, samples, id = sessionId) {
  return { sessionId: id, origin, firstSample: origin + first, samples }
}

function replay(input, options = {}) {
  const {
    maxHz = 1000,
    sourceRate = RATE,
    blockSize = Math.round(sourceRate * 0.01),
    diagnostics = false,
  } = options
  const stream = createStreamingPitch(sessionId, sourceRate, maxHz, { diagnostics })
  const events = []
  for (let start = 0; start < input.length; start += blockSize) {
    const end = Math.min(input.length, start + blockSize)
    events.push(...stream.push(block(start, input.subarray(start, end))))
  }
  return {
    events: events.filter((event) => event.type === 'observation'),
    snapshot: stream.diagnosticsSnapshot(),
  }
}

function tone(seconds, hz, weights = [1], gain = 1) {
  return Float32Array.from({ length: Math.round(RATE * seconds) }, (_, i) => {
    let value = 0
    for (let h = 0; h < weights.length; h++) {
      value += weights[h] * Math.sin((2 * Math.PI * hz * (h + 1) * i) / RATE)
    }
    return gain * value
  })
}

function noise(seconds, dbfs, seed = 1) {
  let random = seed
  const rms = 10 ** (dbfs / 20)
  const scale = rms / Math.sqrt(1 / 12)
  return Float32Array.from({ length: Math.round(RATE * seconds) }, () => {
    random = (Math.imul(random, 1664525) + 1013904223) >>> 0
    return scale * (random / 2 ** 32 - 0.5)
  })
}

function sum(...signals) {
  const length = Math.min(...signals.map((signal) => signal.length))
  return Float32Array.from({ length }, (_, i) =>
    signals.reduce((total, signal) => total + signal[i], 0),
  )
}

function concat(...signals) {
  const length = signals.reduce((total, signal) => total + signal.length, 0)
  const out = new Float32Array(length)
  let offset = 0
  for (const signal of signals) {
    out.set(signal, offset)
    offset += signal.length
  }
  return out
}

function cents(hz, target) {
  return 1200 * Math.log2(hz / target)
}

function median(values) {
  const sorted = [...values].sort((a, b) => a - b)
  return sorted[Math.floor(sorted.length / 2)]
}

function ratio(events, state) {
  return events.filter((event) => event.state === state).length / events.length
}

function transitionCount(events) {
  let count = 0
  for (let i = 1; i < events.length; i++) {
    if (events[i].state !== events[i - 1].state) count++
  }
  return count
}

test('keeps pure tones at their own octave instead of inventing a lower fundamental', () => {
  for (const hz of [220, 440, 523.25, 880]) {
    const { events } = replay(tone(1, hz, [1], 0.5))
    const voiced = events.filter((event) => event.state === 'tracking')
    assert.ok(ratio(events, 'tracking') >= 0.95, `coverage at ${hz} Hz`)
    assert.ok(median(voiced.map((event) => Math.abs(cents(event.frame.frequencyHz, hz)))) < 10)
    assert.equal(
      voiced.filter((event) => Math.abs(cents(event.frame.frequencyHz, hz / 2)) < 60).length,
      0,
      `octave-down at ${hz} Hz`,
    )
  }
})

test('chooses the fundamental when the second harmonic is stronger', () => {
  for (const weights of [
    [0.2, 0.8, 0.1],
    [0.1, 0.9],
  ]) {
    const { events } = replay(tone(1.5, 220, weights))
    const voiced = events.filter((event) => event.state === 'tracking')
    assert.ok(ratio(events, 'tracking') >= 0.95, `coverage for ${weights}`)
    assert.ok(median(voiced.map((event) => Math.abs(cents(event.frame.frequencyHz, 220)))) < 20)
    assert.equal(
      voiced.filter((event) => Math.abs(cents(event.frame.frequencyHz, 440)) < 60).length,
      0,
      `octave-up for ${weights}`,
    )
  }
})

test('keeps a tone near the configured maximum and rejects one above it', () => {
  const near = replay(tone(0.5, 987.7666, [1], 0.5)).events
  assert.ok(
    near.every(
      (event) =>
        event.state === 'tracking' && Math.abs(cents(event.frame.frequencyHz, 987.7666)) < 20,
    ),
  )

  const above = replay(tone(0.5, 1046.5023, [1], 0.5), { maxHz: 1000 })
  assert.ok(above.events.every((event) => event.state === 'uncertain' && !event.frame.voiced))
})

test('recovers an in-range fundamental under a strong out-of-range harmonic', () => {
  const { events } = replay(sum(tone(1, 523.2511, [1], 0.3), tone(1, 1046.5023, [1], 0.7)), {
    maxHz: 1000,
  })
  const voiced = events.filter((event) => event.state === 'tracking')
  assert.ok(ratio(events, 'tracking') >= 0.95)
  assert.ok(median(voiced.map((event) => Math.abs(cents(event.frame.frequencyHz, 523.2511)))) < 20)
})

test('tracks low notes at the 65 Hz boundary, including under noise', () => {
  for (const hz of [65, 82.4069, 98, 110]) {
    const { events } = replay(tone(1.5, hz, [1], 0.5))
    const voiced = events.filter((event) => event.state === 'tracking')
    assert.ok(ratio(events, 'tracking') >= 0.95, `coverage at ${hz} Hz`)
    assert.ok(median(voiced.map((event) => Math.abs(cents(event.frame.frequencyHz, hz)))) < 10)
  }

  const noisy = replay(sum(tone(2, 65, [1], 0.5), noise(2, -40, 6))).events
  assert.ok(ratio(noisy, 'tracking') >= 0.95)
  assert.equal(ratio(noisy, 'quiet'), 0)
})

// Evidência medida na gravação real (singing_notes_2026-12-01.wav) nos dois
// ataques que o detector mostrava uma oitava abaixo: 4,93 s e 11,34 s.
test('resolves the period-doubling evidence measured on real onsets', () => {
  const realOnsets = [
    {
      lowPeriodicity: 0.858,
      highPeriodicity: 0.786,
      lowMagnitude: 0.476,
      highMagnitude: 6.098,
      lowPeakRatio: 1.06,
      highPeakRatio: 2.76,
      oddRatio: 0.054,
    },
    {
      lowPeriodicity: 0.914,
      highPeriodicity: 0.818,
      lowMagnitude: 0.489,
      highMagnitude: 9.947,
      lowPeakRatio: 1.74,
      highPeakRatio: 3.12,
      oddRatio: 0.116,
    },
  ]
  for (const evidence of realOnsets) assert.equal(shouldResolvePeriodDoubling(evidence), true)

  // Nota grave legítima com fundamental fraca: o harmônico ímpar existe, então
  // o candidato grave é a nota e não um period doubling.
  assert.equal(
    shouldResolvePeriodDoubling({
      lowPeriodicity: 0.914,
      highPeriodicity: 0.832,
      lowMagnitude: 9.508,
      highMagnitude: 64.613,
      lowPeakRatio: 1.31,
      highPeakRatio: 3.79,
      oddRatio: 0.247,
    }),
    false,
  )

  // Tom puro perto do limite inferior: o candidato grave é um pico espectral.
  assert.equal(
    shouldResolvePeriodDoubling({
      lowPeriodicity: 0.9,
      highPeriodicity: 0.79,
      lowMagnitude: 100,
      highMagnitude: 400,
      lowPeakRatio: 6,
      highPeakRatio: 1.2,
      oddRatio: 0.01,
    }),
    false,
  )
})

test('does not lock onto the half frequency when an onset repeats every two periods', () => {
  const hz = 130.8128
  const carrier = tone(0.6, hz, [0.5, 0.6, 0.2])
  // Nos primeiros três ciclos o envelope oscila no dobro do período, como em
  // um ataque instável; depois a nota estabiliza.
  const attack = Float32Array.from(carrier, (value, i) => {
    const seconds = i / RATE
    if (seconds >= 3 / hz) return value
    return value * (1 + 0.9 * Math.cos(2 * Math.PI * (hz / 2) * seconds))
  })
  const { events } = replay(attack)
  assert.ok(events.length > 20)
  assert.equal(events[0].state, 'tracking')
  assert.ok(
    Math.abs(cents(events[0].frame.frequencyHz, hz)) < 50,
    `first frame at ${events[0].frame.frequencyHz} Hz`,
  )
  assert.equal(
    events.filter(
      (event) =>
        event.state === 'tracking' && Math.abs(cents(event.frame.frequencyHz, hz / 2)) < 80,
    ).length,
    0,
  )
  const voiced = events.filter((event) => event.state === 'tracking')
  assert.ok(median(voiced.map((event) => Math.abs(cents(event.frame.frequencyHz, hz)))) < 20)
})

test('keeps genuine low notes when the fundamental is weaker than the second harmonic', () => {
  for (const [hz, weights] of [
    [65.4064, [0.2, 1, 0.25]],
    [73.4162, [0.15, 1, 0.25]],
    [97.9989, [0.1, 1, 0.3]],
  ]) {
    const { events } = replay(tone(1.2, hz, weights))
    const voiced = events.filter((event) => event.state === 'tracking')
    assert.ok(ratio(events, 'tracking') >= 0.95, `coverage at ${hz} Hz`)
    assert.ok(
      median(voiced.map((event) => Math.abs(cents(event.frame.frequencyHz, hz)))) < 15,
      `accuracy at ${hz} Hz`,
    )
    assert.equal(
      voiced.filter((event) => Math.abs(cents(event.frame.frequencyHz, 2 * hz)) < 60).length,
      0,
      `octave-up at ${hz} Hz`,
    )
  }
})

test('classifies constant background noise as quiet after adaptation', () => {
  for (const db of [-80, -70, -60, -50]) {
    const { events } = replay(noise(2, db))
    const lastHalf = events.slice(Math.floor(events.length / 2))
    assert.ok(ratio(lastHalf, 'quiet') >= 0.9, `quiet at ${db} dBFS`)
  }
})

test('treats room noise at capture start as quiet instead of uncertain', () => {
  for (const db of [-60, -56, -50]) {
    const { events } = replay(noise(1.2, db, 13))
    assert.ok(
      events.filter((event) => event.state === 'uncertain').length <= 1,
      `uncertain frames at ${db} dBFS`,
    )
    assert.ok(
      events.slice(1).every((event) => event.state === 'quiet'),
      `quiet after the first frame at ${db} dBFS`,
    )
  }
})

test('keeps a clearly audible non-periodic burst uncertain', () => {
  const { events } = replay(noise(0.4, -30, 12))
  assert.ok(events.length > 10)
  assert.ok(events.every((event) => event.state === 'uncertain'))
})

test('tracks a sustained note over background noise and at low intensity', () => {
  const overNoise = replay(sum(tone(2, 220, [0.22, 0.31, 0.09], 0.05), noise(2, -60, 4))).events
  assert.ok(ratio(overNoise, 'tracking') >= 0.95)
  assert.ok(
    median(
      overNoise
        .filter((event) => event.state === 'tracking')
        .map((event) => Math.abs(cents(event.frame.frequencyHz, 220))),
    ) < 15,
  )

  const lowIntensity = replay(sum(tone(2, 220, [0.22, 0.31, 0.09], 0.005), noise(2, -70, 7))).events
  assert.ok(ratio(lowIntensity, 'tracking') >= 0.95)
  assert.equal(ratio(lowIntensity, 'quiet'), 0)
})

test('starts quietly in silence and tracks when capture begins with a note', () => {
  const silentStart = replay(new Float32Array(RATE)).events
  assert.ok(silentStart.length > 20)
  assert.ok(silentStart.every((event) => event.state === 'quiet'))

  const singingStart = replay(tone(1, 220, [0.22, 0.31, 0.09], 0.03)).events
  assert.ok(ratio(singingStart, 'tracking') >= 0.95)
  assert.equal(ratio(singingStart, 'quiet'), 0)
})

test('returns to quiet after a note and handles short pauses between notes', () => {
  const phrase = replay(
    concat(
      new Float32Array(RATE * 0.5),
      tone(1, 220, [0.22, 0.31, 0.09], 0.03),
      new Float32Array(RATE * 0.5),
    ),
  ).events
  assert.ok(phrase.slice(0, 20).every((event) => event.state === 'quiet'))
  assert.ok(phrase.slice(-20).every((event) => event.state === 'quiet'))
  assert.ok(phrase.some((event) => event.state === 'tracking'))

  const shortPause = replay(
    concat(
      tone(0.5, 220, [0.22, 0.31, 0.09], 0.03),
      new Float32Array(RATE * 0.1),
      tone(0.5, 220, [0.22, 0.31, 0.09], 0.03),
    ),
  ).events
  assert.ok(shortPause.filter((event) => event.state === 'quiet').length >= 2)
  assert.ok(ratio(shortPause, 'tracking') >= 0.85)
})

test('recognizes a real octave change', () => {
  const { events } = replay(
    concat(tone(0.5, 220, [0.22, 0.31, 0.09], 0.03), tone(0.5, 440, [0.22, 0.31, 0.09], 0.03)),
  )
  const tail = events.slice(-20)
  assert.ok(
    tail.every(
      (event) => event.state === 'tracking' && Math.abs(cents(event.frame.frequencyHz, 440)) < 20,
    ),
  )
})

test('keeps tracking through a noisy periodicity dip without accepting noise as pitch', () => {
  const { events } = replay(sum(tone(2, 220, [0.22, 0.31, 0.09]), noise(2, -14, 11)))
  assert.ok(ratio(events, 'tracking') >= 0.5)
  assert.equal(ratio(events, 'quiet'), 0)
  assert.ok(transitionCount(events) <= 60)
})

test('attaches per-frame diagnostics and aggregates a session only when enabled', () => {
  const enabled = replay(tone(0.5, 220, [0.22, 0.31, 0.09], 0.03), { diagnostics: true })
  assert.ok(enabled.events.length > 10)
  for (const event of enabled.events) {
    const diagnostics = event.diagnostics
    assert.ok(diagnostics)
    assert.equal(diagnostics.maxHz, 1000)
    assert.equal(diagnostics.trackerState, event.state)
    assert.equal(typeof diagnostics.rmsDbfs, 'number')
    assert.equal(typeof diagnostics.centralRmsDbfs, 'number')
    assert.equal(typeof diagnostics.fullRmsDbfs, 'number')
    assert.equal(typeof diagnostics.periodicity, 'number')
    assert.equal(typeof diagnostics.noiseFloorDbfs, 'number')
    assert.ok(
      diagnostics.reason === null ||
        [
          'quiet-energy',
          'no-trough',
          'out-of-range',
          'low-periodicity',
          'pitch-change',
          'confirming',
          'octave-pending',
        ].includes(diagnostics.reason),
    )
    assert.equal(typeof diagnostics.candidatePeriodicity, 'number')
    assert.equal(typeof diagnostics.chosenPeriodicity, 'number')
    assert.ok(
      diagnostics.acceptedBy === null ||
        ['strong', 'confirmed', 'confirming'].includes(diagnostics.acceptedBy),
    )
    assert.ok(diagnostics.previousHz === null || typeof diagnostics.previousHz === 'number')
    if (event.state === 'tracking') assert.equal(typeof diagnostics.candidateHz, 'number')
  }

  const snapshot = enabled.snapshot
  assert.equal(snapshot.frames, enabled.events.length)
  assert.equal(
    snapshot.states.tracking + snapshot.states.quiet + snapshot.states.uncertain,
    snapshot.frames,
  )
  assert.ok(snapshot.periodicity.tracking.count > 0)
  assert.ok(snapshot.noiseFloorDbfs.min <= snapshot.noiseFloorDbfs.max)

  const disabled = replay(tone(0.5, 220, [0.22, 0.31, 0.09], 0.03))
  assert.ok(disabled.events.every((event) => !('diagnostics' in event)))
  assert.equal(disabled.snapshot, null)
})

test('diagnostics explain silence, out-of-range tones, and the longest uncertain run', () => {
  const silence = replay(new Float32Array(RATE * 0.5), { diagnostics: true }).events
  assert.ok(
    silence.every(
      (event) => event.state === 'quiet' && event.diagnostics.reason === 'quiet-energy',
    ),
  )

  const above = replay(tone(0.5, 1046.5023, [1], 0.5), {
    maxHz: 1000,
    diagnostics: true,
  })
  assert.ok(
    above.events.every(
      (event) => event.state === 'uncertain' && event.diagnostics.reason === 'out-of-range',
    ),
  )
  assert.ok(above.snapshot.longestUncertainRun >= above.events.length - 1)
  assert.equal(above.snapshot.transitions.uncertainToTracking, 0)
})
