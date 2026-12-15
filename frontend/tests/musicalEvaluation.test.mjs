import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  compareExecutionEvaluations,
  evaluateExecutionRegion,
  evaluationTone,
} from '../src/features/studio/musicalEvaluation.ts'
import { createSongTake } from '../src/features/studio/songTake.ts'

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

function silence(start, end, step = 0.04) {
  const events = []
  for (let time = start; time <= end + 1e-9; time += step) {
    events.push(observation(Number(time.toFixed(6)), null, null, 0.9))
  }
  return events
}

function note(id, midi, startSeconds, endSeconds) {
  return { id, midi, startSeconds, endSeconds }
}

function takeOf(...passes) {
  const take = createSongTake()
  passes.forEach((events, index) => {
    if (index > 0) take.breakPass()
    take.append(events)
  })
  return take
}

test('classifies in-tune, sharp and flat notes in cents against the reference frequency', () => {
  const reference = [note('a4', 69, 1, 1.4)]
  const inTune = evaluateExecutionRegion(takeOf(frames(1, 1.38, 0.02, 440)), reference, 0.9, 1.5)
  const sharp = evaluateExecutionRegion(takeOf(frames(1, 1.38, 0.02, 460)), reference, 0.9, 1.5)
  const flat = evaluateExecutionRegion(takeOf(frames(1, 1.38, 0.02, 420)), reference, 0.9, 1.5)

  assert.equal(inTune.notes[0].status, 'matched')
  assert.equal(inTune.notes[0].reason, 'in_tune')
  closeTo(inTune.notes[0].pitch.cents, 0, 1e-6)
  closeTo(inTune.notes[0].captured.medianHz, 440, 1e-6)

  assert.equal(sharp.notes[0].status, 'matched')
  assert.equal(sharp.notes[0].reason, 'sharp')
  closeTo(sharp.notes[0].pitch.cents, 1200 * Math.log2(460 / 440), 1e-6)

  assert.equal(flat.notes[0].status, 'matched')
  assert.equal(flat.notes[0].reason, 'flat')
  closeTo(flat.notes[0].pitch.cents, 1200 * Math.log2(420 / 440), 1e-6)

  assert.equal(inTune.pitch.inTuneCount, 1)
  assert.equal(sharp.pitch.aboveCount, 1)
  assert.equal(flat.pitch.belowCount, 1)
})

test('detects an octave difference without shifting the captured frequency', () => {
  const reference = [note('a4', 69, 1, 1.4)]
  const evaluation = evaluateExecutionRegion(
    takeOf(frames(1, 1.38, 0.02, 880)),
    reference,
    0.9,
    1.5,
  )
  const result = evaluation.notes[0]

  assert.equal(result.status, 'octave')
  assert.equal(result.reason, 'octave_above')
  assert.equal(result.pitch.octaveDifference, 1)
  closeTo(result.captured.medianHz, 880, 1e-6)
  closeTo(result.pitch.cents, 1200, 1e-6)
  assert.equal(evaluation.pitch.octaveAboveCount, 1)
  assert.equal(evaluation.pitch.matchedNotes, 0)
  assert.ok(evaluation.warnings.some((warning) => /oitava/i.test(warning)))
})

test('does not treat a different pitch as out-of-tune cents on the expected note', () => {
  const reference = [note('a4', 69, 1, 1.4)]
  const evaluation = evaluateExecutionRegion(
    takeOf(frames(1, 1.38, 0.02, 330)),
    reference,
    0.9,
    1.5,
  )
  const result = evaluation.notes[0]

  assert.equal(result.status, 'different_note')
  assert.equal(result.reason, 'different_pitch')
  assert.equal(result.pitch.octaveDifference, null)
  assert.ok(Math.abs(result.pitch.cents) > 250)
  assert.equal(evaluation.pitch.differentNotes, 1)
  assert.ok(
    evaluation.warnings.some((warning) => /não foram tratadas como desafinação/i.test(warning)),
  )
})

test('reports rhythm offsets and duration in milliseconds and beats when BPM is available', () => {
  const reference = [note('a4', 69, 1, 1.4)]
  const late = evaluateExecutionRegion(takeOf(frames(1.12, 1.36, 0.02, 440)), reference, 0.9, 1.5, {
    bpm: 120,
  })
  const short = evaluateExecutionRegion(takeOf(frames(1, 1.14, 0.02, 440)), reference, 0.9, 1.5, {
    bpm: 120,
  })
  const long = evaluateExecutionRegion(takeOf(frames(1, 1.9, 0.02, 440)), reference, 0.9, 2.1, {
    bpm: 120,
  })

  closeTo(late.notes[0].rhythm.onsetOffsetMs, 120, 1e-6)
  closeTo(late.notes[0].rhythm.onsetOffsetBeats, 0.24, 1e-6)
  assert.equal(late.notes[0].rhythm.onset, 'late')
  assert.equal(late.rhythm.lateCount, 1)
  closeTo(late.rhythm.beatMs, 500, 1e-6)

  assert.equal(short.notes[0].rhythm.duration, 'short')
  assert.equal(short.notes[0].rhythm.sustained, false)
  assert.equal(short.rhythm.shortCount, 1)

  assert.equal(long.notes[0].rhythm.duration, 'long')
  assert.equal(long.notes[0].rhythm.sustained, true)
  assert.equal(long.rhythm.longCount, 1)
})

test('keeps rhythm in milliseconds only when BPM is not provided', () => {
  const reference = [note('a4', 69, 1, 1.4)]
  const evaluation = evaluateExecutionRegion(
    takeOf(frames(1.12, 1.36, 0.02, 440)),
    reference,
    0.9,
    1.5,
  )

  closeTo(evaluation.notes[0].rhythm.onsetOffsetMs, 120, 1e-6)
  assert.equal(evaluation.notes[0].rhythm.onsetOffsetBeats, null)
  assert.equal(evaluation.rhythm.medianOnsetOffsetBeats, null)
  assert.ok(evaluation.warnings.some((warning) => /BPM não informado/i.test(warning)))
})

test('recognizes natural vibrato without turning it into an error', () => {
  const reference = [note('a4', 69, 1, 2)]
  const events = []
  for (let time = 1; time <= 1.98 + 1e-9; time += 0.02) {
    const cents = 20 * Math.sin(2 * Math.PI * 5 * (time - 1))
    const frequency = 440 * 2 ** (cents / 1200)
    events.push(observation(Number(time.toFixed(6)), frequency))
  }
  const evaluation = evaluateExecutionRegion(takeOf(events), reference, 0.9, 2.1)
  const result = evaluation.notes[0]

  assert.equal(result.status, 'matched')
  assert.equal(result.stability.vibrato, true)
  assert.ok(result.stability.vibratoRateHz >= 3 && result.stability.vibratoRateHz <= 10)
  assert.equal(evaluation.stability.vibratoNotes, 1)
})

test('marks an unstable pitch as ambiguous instead of forcing a tuning verdict', () => {
  const reference = [note('a4', 69, 1, 1.6)]
  const events = []
  let index = 0
  for (let time = 1; time <= 1.58 + 1e-9; time += 0.02) {
    const cents = index++ % 2 === 0 ? -250 : 250
    events.push(observation(Number(time.toFixed(6)), 440 * 2 ** (cents / 1200)))
  }
  const evaluation = evaluateExecutionRegion(takeOf(events), reference, 0.9, 1.7)

  assert.equal(evaluation.notes[0].status, 'ambiguous')
  assert.equal(evaluation.notes[0].reason, 'unstable_pitch')
  assert.equal(evaluation.pitch.ambiguousNotes, 1)
})

test('reports an omitted note when the whole note has silence, without calling it a mistake', () => {
  const reference = [note('a4', 69, 1, 1.4)]
  const evaluation = evaluateExecutionRegion(takeOf(silence(1, 1.36)), reference, 0.9, 1.5)
  const result = evaluation.notes[0]

  assert.equal(result.status, 'omitted')
  assert.equal(result.reason, 'no_pitch')
  assert.equal(result.captured, null)
  assert.equal(evaluation.pitch.omittedNotes, 1)
  assert.ok(result.explanation.includes('pausa'))
})

test('never treats low confidence, capture gaps or missing capture as user errors', () => {
  const reference = [note('a4', 69, 1, 1.4)]
  const lowConfidence = evaluateExecutionRegion(
    takeOf(frames(1, 1.38, 0.02, 440, 0.2)),
    reference,
    0.9,
    1.5,
  )
  const gapTake = takeOf([{ type: 'gap', startSeconds: 0.9, endSeconds: 1.5 }])
  const captureGap = evaluateExecutionRegion(gapTake, reference, 0.9, 1.5)
  const noCapture = evaluateExecutionRegion(takeOf([]), reference, 0.9, 1.5)

  assert.equal(lowConfidence.notes[0].status, 'not_evaluable')
  assert.equal(lowConfidence.notes[0].reason, 'low_confidence')
  assert.equal(captureGap.notes[0].status, 'not_evaluable')
  assert.equal(captureGap.notes[0].reason, 'capture_gap')
  assert.equal(noCapture.notes[0].status, 'not_evaluable')
  assert.equal(noCapture.notes[0].reason, 'no_pitch')
  assert.equal(noCapture.pitch.omittedNotes, 0)
  assert.ok(noCapture.warnings.some((warning) => /Sem captura/i.test(warning)))
})

test('marks overlapping reference notes as ambiguous instead of guessing one of them', () => {
  const reference = [note('a4', 69, 1, 1.5), note('b4', 71, 1.2, 1.7)]
  const evaluation = evaluateExecutionRegion(
    takeOf(frames(1, 1.68, 0.02, 440)),
    reference,
    0.9,
    1.8,
  )

  assert.deepEqual(
    evaluation.notes.map((item) => item.status),
    ['ambiguous', 'ambiguous'],
  )
  assert.ok(evaluation.notes.every((item) => item.reason === 'overlapping_reference'))
})

test('keeps seek passes separate and evaluates each phrase on its own timeline', () => {
  const reference = [note('a4', 69, 1, 1.2), note('a4', 69, 1.6, 1.8)]
  const evaluation = evaluateExecutionRegion(
    takeOf(frames(1, 1.18, 0.02, 440), frames(1.6, 1.78, 0.02, 440)),
    reference,
    0.9,
    1.9,
  )

  assert.deepEqual(
    evaluation.notes.map((item) => item.status),
    ['matched', 'matched'],
  )
  assert.equal(evaluation.pitch.extraNotes, 0)
  assert.equal(evaluation.summary.reliableNotes, 2)
})

test('reports extra notes only when pitch is captured between reference notes', () => {
  const reference = [note('a4', 69, 1, 1.4), note('a4', 69, 2, 2.4)]
  const evaluation = evaluateExecutionRegion(
    takeOf([
      ...frames(1, 1.38, 0.02, 440),
      ...frames(1.6, 1.8, 0.02, 523.25),
      ...frames(2, 2.38, 0.02, 440),
    ]),
    reference,
    0.9,
    2.5,
  )
  const extras = evaluation.notes.filter((item) => item.status === 'extra')

  assert.equal(extras.length, 1)
  assert.equal(extras[0].reference, null)
  assert.equal(extras[0].reason, 'no_reference_note')
  assert.equal(evaluation.pitch.extraNotes, 1)
})

test('describes evolution only for the same region and never ranks the executions', () => {
  const reference = [note('a4', 69, 1, 1.4)]
  const first = evaluateExecutionRegion(takeOf(frames(1, 1.38, 0.02, 440)), reference, 0.9, 1.5)
  const second = evaluateExecutionRegion(takeOf(frames(1, 1.38, 0.02, 460)), reference, 0.9, 1.5)
  const other = evaluateExecutionRegion(
    takeOf(frames(2.1, 2.38, 0.02, 440)),
    [note('a4', 69, 2.1, 2.5)],
    2,
    2.6,
  )

  const evolution = compareExecutionEvaluations(
    { id: 'first', name: 'Primeira', evaluation: first },
    { id: 'second', name: 'Segunda', evaluation: second },
  )
  assert.equal(evolution.comparable, true)
  assert.equal(evolution.sameRegion, true)
  const centsDelta = evolution.deltas.find((item) => item.id === 'median-abs-cents')
  assert.ok(centsDelta)
  closeTo(centsDelta.delta, 1200 * Math.log2(460 / 440), 1e-6)

  const incompatible = compareExecutionEvaluations(
    { id: 'first', name: 'Primeira', evaluation: first },
    { id: 'other', name: 'Outra', evaluation: other },
  )
  assert.equal(incompatible.comparable, false)
  assert.equal(incompatible.deltas.length, 0)
  assert.ok(incompatible.warnings.some((warning) => /regiões diferentes/i.test(warning)))
})

test('returns warnings and no note diagnosis when the reference has no notes', () => {
  const evaluation = evaluateExecutionRegion(takeOf(frames(1, 1.38, 0.02, 440)), [], 0.9, 1.5)

  assert.equal(evaluation.summary.referenceNotes, 0)
  assert.equal(evaluation.notes.length, 0)
  assert.ok(evaluation.warnings.some((warning) => /não tem notas/i.test(warning)))
})

test('is deterministic for the same take, reference and options', () => {
  const reference = [note('a4', 69, 1, 1.4)]
  const take = takeOf(frames(1, 1.38, 0.02, 445))
  const first = evaluateExecutionRegion(take, reference, 0.9, 1.5, { bpm: 90 })
  const second = evaluateExecutionRegion(take, reference, 0.9, 1.5, { bpm: 90 })

  assert.deepEqual(first, second)
})

test('exposes descriptive statuses only: no score, ranking, medal or automatic verdict', () => {
  const reference = [note('a4', 69, 1, 1.4)]
  const evaluation = evaluateExecutionRegion(
    takeOf(frames(1.12, 1.36, 0.02, 460)),
    reference,
    0.9,
    1.5,
    {
      bpm: 100,
    },
  )
  const forbidden = /score|pontua|accuracy|acerto|rank|medal|verdict|aprov|reprov|nota final/i
  assert.deepEqual(
    Object.keys(evaluation).filter((key) => forbidden.test(key)),
    [],
  )
  assert.deepEqual(
    Object.keys(evaluation.notes[0]).filter((key) => forbidden.test(key)),
    [],
  )
  assert.equal(evaluationTone(evaluation.notes[0]), 'above')
})
