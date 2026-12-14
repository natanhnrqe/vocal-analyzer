import assert from 'node:assert/strict'
import { test } from 'node:test'
import { analyzeExecutionRegion } from '../src/features/studio/executionAnalysis.ts'
import { createSongTake } from '../src/features/studio/songTake.ts'
import { frequencyToPitch } from '../src/features/library/pianoRollModel.ts'

function closeTo(actual, expected, tolerance = 1e-6) {
  assert.ok(
    Math.abs(actual - expected) <= tolerance,
    `${actual} differs from ${expected} by more than ${tolerance}`,
  )
}

function observation(timeSeconds, rawHz, frequencyHz = rawHz, confidence = 0.99) {
  return {
    type: 'observation',
    state: rawHz === null ? 'quiet' : 'tracking',
    rawHz,
    frame: {
      timeSeconds,
      voiced: rawHz !== null && frequencyHz !== null,
      frequencyHz,
      confidence,
    },
  }
}

function frames(start, end, step, frequencyHz, confidence = 0.99) {
  const events = []
  for (let time = start; time <= end + 1e-9; time += step) {
    events.push(observation(Number(time.toFixed(6)), frequencyHz, frequencyHz, confidence))
  }
  return events
}

function referenceSamples(start, end, step, frequencyHz) {
  const samples = []
  for (let time = start; time <= end + 1e-9; time += step) {
    samples.push({ timeSeconds: Number(time.toFixed(6)), frequencyHz, confidence: 0.9 })
  }
  return samples
}

test('keeps the captured octave and distinguishes cents to the nearest note from cents to the reference', () => {
  const take = createSongTake()
  take.append(frames(0.9, 1.1, 0.012, 220))
  const reference = referenceSamples(0.9, 1.1, 0.012, 440)

  const analysis = analyzeExecutionRegion(take, 0.9, 1.1, reference)

  assert.equal(analysis.enoughData, true)
  assert.equal(analysis.note, 'A3')
  assert.equal(analysis.octave, 3)
  closeTo(analysis.medianHz, 220, 1e-6)
  closeTo(analysis.cents, 0, 1e-6)
  assert.ok(analysis.reference)
  assert.equal(analysis.reference.note, 'A4')
  closeTo(analysis.reference.executionMedianHz, 220, 1e-6)
  closeTo(analysis.reference.cents, -1200, 1e-6)
  assert.equal(analysis.reference.octaveDifference, -1)
  closeTo(analysis.reference.matchedRatio, 1, 1e-6)
})

test('computes the sign and magnitude of corresponding frequencies in cents', () => {
  const take = createSongTake()
  take.append(frames(1, 1.12, 0.012, 445))
  const analysis = analyzeExecutionRegion(take, 1, 1.12, referenceSamples(1, 1.12, 0.012, 440))

  assert.ok(analysis.reference)
  closeTo(analysis.reference.cents, 1200 * Math.log2(445 / 440), 1e-6)
  assert.equal(analysis.reference.octaveDifference, 0)
  closeTo(analysis.cents, 1200 * Math.log2(445 / 440), 1e-6)
})

test('reports an inconsistent octave relation instead of shifting the execution', () => {
  const take = createSongTake()
  take.append(frames(1, 1.12, 0.012, 230))
  const analysis = analyzeExecutionRegion(take, 1, 1.12, referenceSamples(1, 1.12, 0.012, 440))

  assert.ok(analysis.reference)
  assert.equal(analysis.reference.octaveDifference, null)
  closeTo(analysis.medianHz, 230, 1e-6)
  closeTo(analysis.reference.cents, 1200 * Math.log2(230 / 440), 1e-6)
})

test('summarizes min/max frequency and continuous stability without changing samples', () => {
  const take = createSongTake()
  take.append([observation(1, 440), observation(1.02, 440), observation(1.04, 466.16)])
  const analysis = analyzeExecutionRegion(take, 0.98, 1.06)
  const pitches = [440, 440, 466.16].map(frequencyToPitch)
  const mean = pitches.reduce((sum, value) => sum + value, 0) / pitches.length
  const stability =
    Math.sqrt(pitches.reduce((sum, value) => sum + (value - mean) ** 2, 0) / pitches.length) * 100

  assert.equal(analysis.note, 'A4')
  assert.equal(analysis.octave, 4)
  assert.equal(analysis.minHz, 440)
  closeTo(analysis.maxHz, 466.16, 1e-9)
  closeTo(analysis.stabilityCents, stability, 1e-6)
  assert.equal(analysis.validSampleCount, 3)
})

test('marks explicit gaps, low confidence and silence without inventing pitch values', () => {
  const take = createSongTake()
  take.append([
    observation(1, 440),
    { type: 'gap', startSeconds: 1.1, endSeconds: 1.25 },
    observation(1.3, 440),
    observation(1.4, 300, 300, 0.2),
  ])

  const analysis = analyzeExecutionRegion(take, 0.9, 1.6)
  assert.equal(analysis.enoughData, false)
  assert.equal(analysis.insufficientReason, 'too_short')
  assert.equal(analysis.validSampleCount, 2)
  assert.equal(analysis.sampleCount, 3)
  assert.deepEqual(
    analysis.gaps.map((gap) => gap.reason),
    ['capture', 'low_confidence'],
  )

  const silent = createSongTake()
  silent.append([observation(1, null, null, 0.9), observation(1.1, null, null, 0.9)])
  const silence = analyzeExecutionRegion(silent, 0.9, 1.2)
  assert.equal(silence.validSampleCount, 0)
  assert.equal(silence.insufficientReason, 'no_pitch')
  assert.deepEqual(
    silence.gaps.map((gap) => gap.reason),
    ['silence'],
  )

  const noPitch = analyzeExecutionRegion(take, 1.42, 1.48)
  assert.equal(noPitch.validSampleCount, 0)
  assert.equal(noPitch.insufficientReason, 'no_pitch')
  assert.equal(noPitch.medianHz, null)
  assert.equal(noPitch.note, null)

  const noCapture = analyzeExecutionRegion(take, 3, 4)
  assert.equal(noCapture.insufficientReason, 'no_capture')
  assert.equal(noCapture.analyzedSeconds, 0)
})

test('keeps seek passes separate and only matches reference samples on the shared timeline', () => {
  const take = createSongTake()
  take.append(frames(1, 1.18, 0.02, 220))
  take.breakPass()
  take.append(frames(1.5, 1.68, 0.02, 330))
  const reference = [
    ...referenceSamples(1, 1.1, 0.02, 220),
    { timeSeconds: 1.32, frequencyHz: 999, confidence: 0.9 },
    ...referenceSamples(1.5, 1.6, 0.02, 330),
  ]

  const analysis = analyzeExecutionRegion(take, 0.9, 1.7, reference)

  assert.equal(take.region(0.9, 1.7).length, 2)
  assert.equal(analysis.validSampleCount, 20)
  assert.equal(analysis.minHz, 220)
  assert.equal(analysis.maxHz, 330)
  assert.ok(analysis.analyzedSeconds < analysis.durationSeconds)
  assert.equal(analysis.gaps.length, 0)
  assert.ok(analysis.reference)
  assert.equal(analysis.reference.matchedSamples, 20)
  closeTo(analysis.reference.cents, 0, 1e-6)
})

test('reads only the requested window instead of rebuilding the whole trajectory', () => {
  let window = null
  const take = {
    region(startSeconds, endSeconds) {
      window = [startSeconds, endSeconds]
      return []
    },
  }

  const analysis = analyzeExecutionRegion(take, 12.5, 14)
  assert.deepEqual(window, [12.5, 14])
  assert.equal(analysis.insufficientReason, 'no_capture')
})

test('exposes objective metrics only: no score, ranking or automatic verdict', () => {
  const take = createSongTake()
  take.append(frames(1, 1.12, 0.012, 440))
  const analysis = analyzeExecutionRegion(take, 1, 1.12)
  const forbidden = /score|pontua|accuracy|acerto|rank|medal|verdict|aprov|reprov/i

  assert.deepEqual(
    Object.keys(analysis).filter((key) => forbidden.test(key)),
    [],
  )
  assert.deepEqual(
    Object.keys(analysis.reference ?? {}).filter((key) => forbidden.test(key)),
    [],
  )
})
