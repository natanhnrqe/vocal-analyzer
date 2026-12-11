import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  buildPitchSegments,
  createPianoRollLayout,
} from '../src/features/library/pianoRollModel.ts'
import {
  assignPitchToNotes,
  editorNoteShapes,
  firstPhraseTime,
  hitEditorNote,
  readReferencePitch,
} from '../src/features/library/referenceBlobs.ts'

const a3 = { id: 'a3', midi: 57, startSeconds: 0, endSeconds: 0.24 }
const sample = (timeSeconds, frequencyHz) => ({ timeSeconds, frequencyHz, confidence: 1 })

test('the initial view prefers sustained pitch to weak detections during the introduction', () => {
  const weak = Array.from({ length: 40 }, (_, index) => ({
    ...sample(1 + index * 0.01, 70),
    confidence: 0.18,
  }))
  const strong = Array.from({ length: 50 }, (_, index) => sample(12 + index * 0.01, 220))
  assert.equal(
    firstPhraseTime([], buildPitchSegments([...weak, sample(2, null), ...strong]), 25),
    11.35,
  )
})

test('note silhouettes keep silent gaps and leave ambiguous MIDI overlaps as nominal notes', () => {
  const samples = [
    sample(0.02, 220),
    sample(0.03, 222),
    sample(0.04, null),
    sample(0.1, 218),
    sample(0.11, 220),
  ]
  const segments = buildPitchSegments(samples)
  const assigned = assignPitchToNotes([a3], segments)
  assert.deepEqual(
    assigned.get(a3.id).map((part) => part.length),
    [2, 2],
  )
  const overlap = { ...a3, id: 'same-midi' }
  const ambiguous = assignPitchToNotes([a3, overlap], segments)
  assert.equal(ambiguous.size, 0)

  const layout = createPianoRollLayout(400, 200, 0, 0.24, { minMidi: 52, maxMidi: 64 })
  const [shape] = editorNoteShapes([a3], assigned, layout)
  const [first, second] = shape.ribbons
  assert.equal(hitEditorNote([shape], first[0].x, first[0].y)?.id, 'a3')
  assert.equal(hitEditorNote([shape], (first.at(-1).x + second[0].x) / 2, first[0].y), null)
  assert.ok(editorNoteShapes([a3], ambiguous, layout)[0].nominal)
})

test('reference inspection derives cents from the inspected F0 and selected note', () => {
  const samples = [sample(0, 220), sample(0.02, null)]
  assert.equal(readReferencePitch(samples, 0.01, 56).cents, 100)
  assert.equal(readReferencePitch(samples, 0.03, 56), null)
})
