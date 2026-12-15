import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  adjustPracticeBoundary,
  consecutiveNoteIds,
  consecutiveNoteRegion,
  createPracticeConfig,
  normalizePracticeRegion,
  practiceExcerpt,
  practiceRangeOf,
  regionFromEvaluation,
  regionFromNotes,
  samePracticeRegion,
  singlePracticeRange,
} from '../src/features/studio/practiceModel.ts'
import {
  buildPracticeEvolution,
  equivalentPracticeTakes,
} from '../src/features/studio/practiceEvolution.ts'

const notes = [
  { id: 'a', startSeconds: 1, endSeconds: 1.5 },
  { id: 'b', startSeconds: 1.5, endSeconds: 2 },
  { id: 'c', startSeconds: 2, endSeconds: 2.5 },
  { id: 'd', startSeconds: 3, endSeconds: 3.5 },
]

function observation(timeSeconds, frequencyHz, confidence = 0.98) {
  return {
    type: 'observation',
    time_seconds: timeSeconds,
    raw_hz: frequencyHz,
    smoothed_hz: frequencyHz,
    confidence,
    voiced: true,
    state: 'tracking',
  }
}

function frames(startSeconds, endSeconds, frequencyHz) {
  const events = []
  for (let time = startSeconds; time <= endSeconds + 1e-9; time += 0.05) {
    events.push(observation(Number(time.toFixed(3)), frequencyHz))
  }
  return events
}

function detail(id, createdAt, startSeconds, endSeconds, events) {
  return {
    id,
    reference_id: 'track-1',
    name: id,
    created_at: createdAt,
    duration_seconds: endSeconds,
    pass_count: 1,
    sample_count: events.length,
    voiced_sample_count: events.length,
    gap_count: 0,
    schema_version: 1,
    practice_start_seconds: startSeconds,
    practice_end_seconds: endSeconds,
    passes: [{ events }],
  }
}

const reference = [{ id: 'note-1', midi: 69, startSeconds: 1, endSeconds: 1.5 }]

test('normalizes practice bounds to the reference and rejects empty regions', () => {
  assert.deepEqual(normalizePracticeRegion({ startSeconds: -2, endSeconds: 3 }, 10), {
    startSeconds: 0,
    endSeconds: 3,
  })
  assert.deepEqual(normalizePracticeRegion({ startSeconds: 8, endSeconds: 20 }, 10), {
    startSeconds: 8,
    endSeconds: 10,
  })
  assert.equal(normalizePracticeRegion({ startSeconds: 2, endSeconds: 2.05 }, 10), null)
  assert.equal(normalizePracticeRegion({ startSeconds: Number.NaN, endSeconds: 2 }, 10), null)
})

test('builds a region from consecutive notes and keeps the reference order', () => {
  assert.deepEqual(regionFromNotes(notes, ['c', 'a']), { startSeconds: 1, endSeconds: 2.5 })
  assert.deepEqual(consecutiveNoteRegion(notes, 'c', 'a'), { startSeconds: 1, endSeconds: 2.5 })
  assert.deepEqual(consecutiveNoteIds(notes, 'c', 'b'), ['b', 'c'])
  assert.equal(consecutiveNoteRegion(notes, 'a', 'missing'), null)
})

test('adjusts each boundary without crossing the other or leaving the song', () => {
  const config = createPracticeConfig({ startSeconds: 1, endSeconds: 2 }, 10, {
    repeat: true,
    source: 'notes',
  })
  assert.ok(config)
  assert.deepEqual(config, {
    startSeconds: 1,
    endSeconds: 2,
    repeat: true,
    source: 'notes',
  })
  assert.equal(adjustPracticeBoundary(config, 'start', 1.95, 10).startSeconds, 1.88)
  assert.equal(adjustPracticeBoundary(config, 'start', -4, 10).startSeconds, 0)
  assert.equal(adjustPracticeBoundary(config, 'end', 0, 10).endSeconds, 1.12)
  assert.equal(adjustPracticeBoundary(config, 'end', 40, 10).endSeconds, 10)
})

test('practice excerpt preserves the region and repeat without changing pitch', () => {
  const config = createPracticeConfig({ startSeconds: 4, endSeconds: 6 }, 10, { repeat: true })
  assert.ok(config)
  assert.deepEqual(practiceExcerpt(config), { start: 4, end: 6, repeat: true })
  assert.equal('rate' in practiceExcerpt(config), false)
})

test('associates only equivalent practiced regions', () => {
  assert.equal(
    samePracticeRegion(
      { startSeconds: 1, endSeconds: 2 },
      { startSeconds: 1.02, endSeconds: 1.98 },
    ),
    true,
  )
  assert.equal(
    samePracticeRegion({ startSeconds: 1, endSeconds: 2 }, { startSeconds: 1.2, endSeconds: 2 }),
    false,
  )
  assert.deepEqual(singlePracticeRange([{ startSeconds: 1, endSeconds: 2 }]), {
    startSeconds: 1,
    endSeconds: 2,
  })
  assert.equal(
    singlePracticeRange([
      { startSeconds: 1, endSeconds: 2 },
      { startSeconds: 3, endSeconds: 4 },
    ]),
    null,
  )
  assert.deepEqual(practiceRangeOf({ practice_start_seconds: 1, practice_end_seconds: 2 }), {
    startSeconds: 1,
    endSeconds: 2,
  })
  assert.equal(practiceRangeOf({ practice_start_seconds: 2, practice_end_seconds: 1 }), null)
  assert.equal(practiceRangeOf({}), null)
})

test('diagnostic region prefers the selected reference note', () => {
  const evaluation = {
    startSeconds: 0,
    endSeconds: 4,
    notes: [
      {
        id: 'note-1',
        reference: { startSeconds: 1, endSeconds: 1.5 },
        captured: { startSeconds: 1.02, endSeconds: 1.55 },
      },
    ],
  }
  assert.deepEqual(regionFromEvaluation(evaluation, 'note-1'), {
    startSeconds: 1,
    endSeconds: 1.5,
  })
  assert.deepEqual(regionFromEvaluation(evaluation), { startSeconds: 0, endSeconds: 4 })
})

test('evolution only includes saved takes with the same practiced region', () => {
  const takes = [
    detail('old', '2026-12-01T10:00:00Z', 1, 1.5, frames(1, 1.5, 440)),
    detail('near', '2026-12-02T10:00:00Z', 1.02, 1.48, frames(1.02, 1.48, 452)),
    detail('other', '2026-12-03T10:00:00Z', 3, 3.5, frames(3, 3.5, 440)),
    { ...detail('plain', '2026-12-04T10:00:00Z', null, null, frames(1, 1.5, 440)) },
  ]
  const equivalent = equivalentPracticeTakes(takes, { startSeconds: 1, endSeconds: 1.5 })
  assert.deepEqual(
    equivalent.map((take) => take.id),
    ['old', 'near'],
  )
})

test('evolution aggregates only attempts with enough coverage and keeps chronology descriptive', () => {
  const takes = [
    detail('old', '2026-12-01T10:00:00Z', 1, 1.5, frames(1, 1.5, 440)),
    detail('near', '2026-12-02T10:00:00Z', 1, 1.5, frames(1, 1.5, 452)),
    detail('thin', '2026-12-03T10:00:00Z', 1, 1.5, [observation(1, 440)]),
  ]
  const evolution = buildPracticeEvolution(takes, reference, {
    startSeconds: 1,
    endSeconds: 1.5,
  })
  assert.equal(evolution.attemptCount, 3)
  assert.equal(evolution.sufficientCount, 2)
  assert.equal(evolution.insufficientCount, 1)
  assert.deepEqual(
    evolution.attempts.map((attempt) => attempt.id),
    ['old', 'near', 'thin'],
  )
  assert.equal(evolution.attempts[2].coverageSufficient, false)
  assert.ok(evolution.attempts[2].insufficientReasons.length > 0)
  assert.ok(evolution.medianAbsCents.min !== null)
  assert.ok(evolution.medianAbsCents.max !== null)
  assert.ok(evolution.medianAbsCents.max > evolution.medianAbsCents.min)
  assert.ok(evolution.p10Cents.min !== null)
  assert.ok(evolution.p90Cents.min !== null)
  assert.ok(evolution.p10Cents.min <= evolution.p90Cents.max)
  assert.equal(evolution.chronological, true)
  assert.match(evolution.warning ?? '', /cobertura insuficiente/)
  assert.equal('best' in evolution, false)
  assert.equal('score' in evolution, false)
})

test('evolution reports insufficient data without inventing a ranking', () => {
  const evolution = buildPracticeEvolution([], reference, { startSeconds: 1, endSeconds: 1.5 })
  assert.equal(evolution.attemptCount, 0)
  assert.equal(evolution.sufficientCount, 0)
  assert.equal(evolution.medianAbsCents.min, null)
  assert.match(evolution.warning ?? '', /ao menos duas tentativas/)
})
