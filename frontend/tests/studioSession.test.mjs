import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  alignCapture,
  alignCapturePasses,
  excerptPosition,
  heardContextTime,
  playbackDuration,
  songPosition,
} from '../src/features/studio/sessionTiming.ts'
import { createSongTake } from '../src/features/studio/songTake.ts'

function frame(timeSeconds, rawHz = 443, frequencyHz = 440) {
  return {
    type: 'observation',
    state: rawHz === null ? 'quiet' : 'tracking',
    rawHz,
    frame: { timeSeconds, voiced: rawHz !== null, frequencyHz, confidence: 0.99 },
  }
}

test('keeps the reference timeline for rounding at decode while allowing different lengths', () => {
  assert.equal(playbackDuration(19.99998, 20), 20)
  assert.equal(playbackDuration(19.5, 20), 19.5)
})

test('stops an audition at its boundary and wraps a repeated excerpt on the audio clock', () => {
  assert.equal(excerptPosition(-0.045, { start: 8, end: 10, repeat: true }), 8)
  assert.equal(excerptPosition(1.5, { start: 8, end: 10, repeat: false }), 9.5)
  assert.equal(excerptPosition(6, { start: 8, end: 10, repeat: false }), 10)
  assert.equal(excerptPosition(6.5, { start: 8, end: 10, repeat: true }), 8.5)
})

test('capture follows the same excerpt boundary and preserves both sides of a repeated pass', () => {
  const interval = { startsAt: 30, offset: 12, duration: 100 }
  const alignment = { armedAt: 30, delaySeconds: 0.125 }
  const events = [frame(0.5), frame(1.125), frame(1.25)]

  const bounded = alignCapturePasses(events, 30, interval, alignment, {
    start: 12,
    end: 13,
    repeat: false,
  })
  assert.deepEqual(bounded, [{ pass: 0, events: [frame(12.375), frame(13)] }])

  const looped = alignCapturePasses(events, 30, interval, alignment, {
    start: 12,
    end: 13,
    repeat: true,
  })
  assert.deepEqual(looped, [
    { pass: 0, events: [frame(12.375)] },
    { pass: 1, events: [frame(12), frame(12.125)] },
  ])
})

test('uses the audible output clock, including when output timestamps are unavailable', () => {
  const context = { currentTime: 50, baseLatency: 0.01, outputLatency: 0.04 }
  const heard = heardContextTime(
    {
      ...context,
      getOutputTimestamp: () => ({ contextTime: 49.9, performanceTime: 1000 }),
    },
    1020,
  )
  assert.equal(heard, 49.92)
  assert.equal(heardContextTime(context, 1020), 49.95)
  assert.equal(songPosition(heard, { startsAt: 49.42, offset: 20, duration: 30 }), 20.5)
})

test('places capture center samples on the song after a seek and drops late batches from before it', () => {
  const events = [
    frame(0.125),
    { type: 'gap', startSeconds: 0.375, endSeconds: 0.625 },
    frame(0.75),
    frame(2),
  ]
  const mapped = alignCapture(
    events,
    100,
    { startsAt: 100.5, offset: 8, duration: 9 },
    {
      armedAt: 100.5,
      delaySeconds: 0.125,
    },
  )
  assert.deepEqual(mapped, [frame(8.125)])
  assert.equal(events[2].frame.timeSeconds, 0.75)
})

test('keeps both sides of a backward seek on separate passes and uses the latest capture for readout', () => {
  const take = createSongTake()
  take.append(Array.from({ length: 20 }, (_, i) => frame(1 + i * 0.012)))
  take.append([frame(1.25, null, null), frame(1.4, 444)])
  assert.equal(take.at(1.2, 0.1).pitch.frequencyHz, 443)
  assert.equal(take.at(1.28, 0.1), null)
  assert.equal(take.segments(0, 2).length, 2)
  take.breakPass()
  take.append([frame(1.1, 525, 523.25), frame(1.12, 526, 523.25), frame(1.14, null, null)])
  assert.equal(take.at(1.12, 0.005).pitch.label, 'C5')
  assert.equal(take.at(1.15, 0.02), null)
  assert.equal(take.at(1.2, 0.035).pitch.frequencyHz, 443)
  assert.equal(take.at(1.4, 0.035).pitch.frequencyHz, 444)
  assert.deepEqual(
    take.segments(0, 2).map((segment) => segment[0].timeSeconds),
    [1, 1.4, 1.1],
  )
  take.clear()
  assert.equal(take.isEmpty(), true)
})

test('updates the take incrementally and keeps sessions independent on clear', () => {
  const first = createSongTake()
  const second = createSongTake()
  const initial = first.version()

  first.append([frame(1)])
  assert.ok(first.version() > initial)
  const afterFirst = first.version()
  first.append([frame(1.012)])
  assert.ok(first.version() > afterFirst)
  assert.equal(second.isEmpty(), true)

  first.breakPass()
  first.append([frame(2)])
  assert.deepEqual(
    first.segments(0, 3).map((segment) => segment[0].timeSeconds),
    [1, 2],
  )
  assert.deepEqual(second.segments(0, 3), [])

  first.clear()
  assert.equal(first.isEmpty(), true)
  assert.deepEqual(first.segments(0, 3), [])
  assert.ok(first.version() > afterFirst)
})
