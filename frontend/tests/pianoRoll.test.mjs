import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  createPianoRollLayout,
  fitPitchWindow,
  followPitchWindow,
  frequencyToMidi,
  midiToNoteName,
  midiToY,
  pitchBoundsForMaxHz,
  timeToX,
} from '../src/features/live/pianoRoll.ts'

const close = (actual, expected, tolerance = 1e-9) => {
  assert.ok(Math.abs(actual - expected) <= tolerance, `${actual} != ${expected}`)
}

test('maps frequencies to MIDI notes logarithmically', () => {
  close(frequencyToMidi(440), 69)
  close(frequencyToMidi(220), 57)
  close(frequencyToMidi(880), 81)
  close(frequencyToMidi(65.406), 36, 0.001)
})

test('labels notes and octaves from MIDI numbers', () => {
  assert.deepEqual(midiToNoteName(60), { name: 'C', octave: 4, label: 'C4' })
  assert.deepEqual(midiToNoteName(61), { name: 'C♯', octave: 4, label: 'C♯4' })
  assert.deepEqual(midiToNoteName(69), { name: 'A', octave: 4, label: 'A4' })
  assert.deepEqual(midiToNoteName(35), { name: 'B', octave: 1, label: 'B1' })
  assert.deepEqual(midiToNoteName(36), { name: 'C', octave: 2, label: 'C2' })
  assert.deepEqual(midiToNoteName(84), { name: 'C', octave: 6, label: 'C6' })
})

test('covers the configured detection range without clipping', () => {
  const bounds = pitchBoundsForMaxHz(1000)
  assert.equal(bounds.minMidi, 35)
  assert.equal(bounds.maxMidi, 84)
  assert.ok(frequencyToMidi(65) >= bounds.minMidi)
  assert.ok(frequencyToMidi(1000) <= bounds.maxMidi)

  const high = pitchBoundsForMaxHz(1200)
  assert.equal(high.maxMidi, 87)
  assert.ok(frequencyToMidi(1200) <= high.maxMidi)
})

test('fits a zoomed window around a note and clamps it to the range', () => {
  const bounds = pitchBoundsForMaxHz(1000)
  const centered = fitPitchWindow(60, 36, bounds)
  assert.equal(centered.maxMidi - centered.minMidi + 1, 36)
  assert.ok(centered.minMidi <= 60 && centered.maxMidi >= 60)

  const low = fitPitchWindow(35, 36, bounds)
  assert.equal(low.minMidi, bounds.minMidi)
  assert.equal(low.maxMidi - low.minMidi + 1, 36)

  const high = fitPitchWindow(84, 36, bounds)
  assert.equal(high.maxMidi, bounds.maxMidi)
  assert.equal(high.maxMidi - high.minMidi + 1, 36)

  assert.deepEqual(fitPitchWindow(60, null, bounds), bounds)
  assert.deepEqual(fitPitchWindow(60, 100, bounds), bounds)
})

test('keeps the vertical window still until the note approaches an edge', () => {
  const bounds = pitchBoundsForMaxHz(1000)
  const previous = fitPitchWindow(60, 36, bounds)
  assert.equal(followPitchWindow(previous, 60, 36, bounds), previous)
  assert.equal(followPitchWindow(previous, null, 36, bounds), previous)

  const moved = followPitchWindow(previous, 84, 36, bounds)
  assert.notEqual(moved, previous)
  assert.ok(moved.minMidi <= 84 && moved.maxMidi >= 84)

  assert.deepEqual(followPitchWindow(previous, 60, null, bounds), bounds)
})

test('maps time to horizontal position with a scrolling window', () => {
  const layout = createPianoRollLayout(1000, 500, 10, { minMidi: 35, maxMidi: 84 })
  close(timeToX(0, layout), layout.left)
  close(timeToX(10.35, layout), layout.left + layout.plotWidth)
  close(timeToX(10, layout), layout.left + (10 / 10.35) * layout.plotWidth)
  assert.ok(timeToX(10, layout) < layout.left + layout.plotWidth)

  const later = createPianoRollLayout(1000, 500, 11, { minMidi: 35, maxMidi: 84 })
  assert.ok(timeToX(5, later) < timeToX(5, layout), 'an event should move left as time advances')
})

test('maps MIDI notes to vertical positions with higher notes above lower ones', () => {
  const layout = createPianoRollLayout(1000, 500, 10, { minMidi: 35, maxMidi: 84 })
  assert.ok(midiToY(84, layout) < midiToY(60, layout))
  assert.ok(midiToY(60, layout) < midiToY(48, layout))
  assert.ok(midiToY(48, layout) < midiToY(35, layout))
  close(midiToY(84, layout), layout.top + layout.rowHeight / 2)
  close(midiToY(35, layout), layout.plotBottom - layout.rowHeight / 2)
  close(midiToY(59.5, layout) - midiToY(60.5, layout), layout.rowHeight)
})

test('positions a continuous pitch inside its semitone row', () => {
  const layout = createPianoRollLayout(1000, 500, 10, { minMidi: 35, maxMidi: 84 })
  const a4 = midiToY(frequencyToMidi(440), layout)
  const slightlySharp = midiToY(frequencyToMidi(445), layout)
  assert.ok(slightlySharp < a4, 'a sharper pitch should sit above A4')
  assert.ok(a4 - slightlySharp < layout.rowHeight, 'cents must not move a full semitone')
})
