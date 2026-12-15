import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  MIN_FEEDBACK_CAPTURE_COVERAGE,
  occurrenceCounts,
  occurrenceRegion,
  occurrenceStep,
  practiceFeedbackAvailability,
  practiceOccurrenceCategory,
  practiceOccurrences,
} from '../src/features/studio/practiceNavigation.ts'
import {
  createPracticeConfig,
  normalizePracticeRegion,
  practiceExcerpt,
} from '../src/features/studio/practiceModel.ts'

const thresholds = {
  confidenceThreshold: 0.5,
  matchToleranceSeconds: 0.12,
  onsetToleranceMs: 80,
  earlyOnsetWindowSeconds: 0.2,
  maxLateEndSeconds: 0.5,
  minCoverageRatio: 0.5,
  sameNoteCents: 250,
  octaveToleranceCents: 50,
  minExtraSeconds: 0.12,
  minSamples: 4,
  bpm: null,
}

function reference(overrides = {}) {
  return {
    id: 'note-1',
    midi: 69,
    label: 'A4',
    startSeconds: 1,
    endSeconds: 1.5,
    durationSeconds: 0.5,
    frequencyHz: 440,
    ...overrides,
  }
}

function note(overrides = {}) {
  return {
    id: 'note-1',
    status: 'matched',
    reason: 'in_tune',
    reference: reference(),
    captured: null,
    pitch: { cents: 0, absCents: 0, direction: 'in_tune', octaveDifference: null },
    rhythm: null,
    stability: null,
    coverageRatio: 1,
    confidence: 0.9,
    explanation: '',
    ...overrides,
  }
}

function evaluation(notes, overrides = {}) {
  return {
    startSeconds: 0,
    endSeconds: 4,
    durationSeconds: 4,
    notes,
    summary: {
      referenceNotes: notes.length,
      evaluatedNotes: notes.length,
      reliableNotes: notes.length,
      captureSeconds: 1,
      voicedSeconds: 1,
      gapSeconds: 0,
      durationSeconds: 4,
      captureCoverageRatio: 0.8,
      analyzedCoverageRatio: 0.8,
      noteCoverageRatio: 0.8,
    },
    pitch: {},
    rhythm: {},
    stability: {},
    warnings: [],
    thresholds,
    ...overrides,
  }
}

test('navigation classifies only the diagnostic states already produced by the evaluation', () => {
  const notes = [
    note({
      id: 'in-tune',
      reason: 'sharp',
      pitch: { cents: 25, absCents: 25, direction: 'above', octaveDifference: 0 },
    }),
    note({ id: 'octave', status: 'octave', reason: 'octave_below' }),
    note({ id: 'different', status: 'different_note', reason: 'different_pitch' }),
    note({ id: 'omitted', status: 'omitted', reason: 'no_pitch' }),
    note({
      id: 'extra',
      status: 'extra',
      reason: 'outside_reference',
      reference: null,
      captured: { startSeconds: 1.6, endSeconds: 1.8, medianPitch: 72, label: 'C5' },
    }),
    note({ id: 'quiet', status: 'ambiguous', reason: 'low_confidence', confidence: 0.2 }),
    note({
      id: 'rhythm',
      rhythm: {
        onsetOffsetMs: 120,
        onsetOffsetBeats: null,
        onset: 'late',
        durationDeltaMs: 0,
        durationDeltaBeats: null,
        durationRatio: 1,
        duration: 'similar',
        sustained: true,
        interrupted: false,
      },
    }),
    note({
      id: 'duration',
      rhythm: {
        onsetOffsetMs: 0,
        onsetOffsetBeats: null,
        onset: 'on_time',
        durationDeltaMs: -150,
        durationDeltaBeats: null,
        durationRatio: 0.6,
        duration: 'short',
        sustained: false,
        interrupted: false,
      },
    }),
    note({
      id: 'stability',
      stability: {
        stabilityCents: 20,
        medianDeviationCents: 10,
        dispersionCents: 20,
        vibrato: true,
        vibratoRateHz: 5,
        vibratoExtentCents: 30,
        abruptChangeCents: 200,
        lowConfidenceRatio: 0.1,
      },
    }),
    note({
      id: 'vibrato',
      stability: {
        stabilityCents: 40,
        medianDeviationCents: 15,
        dispersionCents: 40,
        vibrato: true,
        vibratoRateHz: 5,
        vibratoExtentCents: 30,
        abruptChangeCents: null,
        lowConfidenceRatio: 0,
      },
    }),
  ]
  const occurrences = practiceOccurrences(evaluation(notes))
  assert.deepEqual(
    occurrences.map((occurrence) => occurrence.id),
    [
      'different:pitch',
      'duration:duration',
      'octave:octave',
      'omitted:coverage',
      'quiet:confidence',
      'rhythm:rhythm',
      'stability:stability',
      'extra:extra',
    ],
  )
  assert.equal(practiceOccurrenceCategory(notes[0], thresholds), null)
  assert.equal(practiceOccurrenceCategory(notes.at(-1), thresholds), null)
  assert.equal(occurrences.find((item) => item.id === 'octave:octave').tone, 'octave')
})

test('occurrence navigation wraps in both directions and maps back to the note region', () => {
  const occurrences = practiceOccurrences(
    evaluation([
      note({ id: 'a', status: 'different_note', reason: 'different_pitch' }),
      note({
        id: 'b',
        startSeconds: undefined,
        reference: reference({ id: 'b', startSeconds: 2, endSeconds: 2.5 }),
        status: 'octave',
        reason: 'octave_above',
        captured: { startSeconds: 2.02, endSeconds: 2.48, medianPitch: 69, label: 'A4' },
      }),
      note({
        id: 'c',
        reference: reference({ id: 'c', startSeconds: 3, endSeconds: 3.5 }),
        status: 'omitted',
        reason: 'no_pitch',
      }),
    ]),
  )
  assert.equal(occurrenceStep([], null, 1), null)
  assert.equal(occurrenceStep(occurrences, null, 1).occurrence.id, 'a:pitch')
  assert.equal(occurrenceStep(occurrences, null, -1).occurrence.id, 'c:coverage')
  assert.equal(occurrenceStep(occurrences, 'c:coverage', 1).index, 0)
  assert.equal(occurrenceStep(occurrences, 'a:pitch', -1).index, 2)
  assert.deepEqual(occurrenceRegion(occurrences[1]), { startSeconds: 2, endSeconds: 2.5 })
  assert.deepEqual(occurrenceCounts(occurrences), {
    pitch: 1,
    octave: 1,
    rhythm: 0,
    duration: 0,
    stability: 0,
    confidence: 0,
    coverage: 1,
    extra: 0,
  })
})

test('feedback availability follows the same sufficiency rule and updates with capture', () => {
  assert.equal(
    practiceFeedbackAvailability(null, { hasTake: false, referenceAvailable: true }),
    'none',
  )
  assert.equal(
    practiceFeedbackAvailability(null, { hasTake: true, referenceAvailable: false }),
    'limited',
  )
  const thin = evaluation([], {
    summary: {
      referenceNotes: 1,
      evaluatedNotes: 1,
      reliableNotes: 0,
      captureSeconds: 0.1,
      voicedSeconds: 0.1,
      gapSeconds: 0,
      durationSeconds: 1,
      captureCoverageRatio: MIN_FEEDBACK_CAPTURE_COVERAGE - 0.01,
      analyzedCoverageRatio: 0.1,
      noteCoverageRatio: 0,
    },
  })
  assert.equal(
    practiceFeedbackAvailability(thin, { hasTake: true, referenceAvailable: true }),
    'limited',
  )
  const enough = evaluation([note()], {
    summary: { ...thin.summary, reliableNotes: 1, captureCoverageRatio: 0.8 },
  })
  assert.equal(
    practiceFeedbackAvailability(enough, { hasTake: true, referenceAvailable: true }),
    'available',
  )
})

test('a diagnosed occurrence becomes a practice config for exactly that region', () => {
  const occurrences = practiceOccurrences(
    evaluation([
      note({
        id: 'late',
        status: 'different_note',
        reason: 'different_pitch',
        reference: reference({ id: 'late', startSeconds: 2.4, endSeconds: 3.1 }),
      }),
    ]),
  )
  assert.equal(occurrences.length, 1)
  const region = occurrenceRegion(occurrences[0])
  const config = createPracticeConfig(region, 10, { repeat: false, source: 'diagnostic' })
  assert.ok(config)
  assert.equal(config.source, 'diagnostic')
  assert.deepEqual(normalizePracticeRegion(region, 10), {
    startSeconds: 2.4,
    endSeconds: 3.1,
  })
  assert.deepEqual(practiceExcerpt(config), { start: 2.4, end: 3.1, repeat: false })
})
