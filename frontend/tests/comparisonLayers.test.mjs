import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  buildComparisonLayers,
  describeSelection,
  formatDurationDelta,
  formatTimeRange,
  indexComparison,
} from '../src/features/library/comparisonFormat.ts'
import {
  autoPitchRange,
  clampPitchWindow,
  fitPitchWindow,
  noteAtPoint,
  noteAtTime,
  noteRect,
  panPitchWindow,
  pitchWindowCenter,
  robustPitchValues,
  rollRange,
  zoomWindowStart,
  createPianoRollLayout,
} from '../src/features/library/pianoRollModel.ts'
import { comparisonResult } from './comparisonFixture.mjs'

test('enquadramento automático ignora saltos isolados de oitava', () => {
  const trajectory = []
  for (let index = 0; index < 200; index += 1) trajectory.push(60 + (index % 5))
  trajectory.push(120)

  const bounds = autoPitchRange([], trajectory)
  assert.ok(bounds.maxMidi < 80)
  assert.ok(bounds.minMidi >= 55 && bounds.minMidi <= 60)

  const plain = rollRange([], trajectory)
  assert.ok(plain.maxMidi >= 120)
})

test('mantém a trajetória curta intacta mesmo com valores extremos', () => {
  assert.deepEqual(robustPitchValues([60, 61, 72]), [60, 61, 72])
})

test('zoom vertical fecha a janela em torno do foco e respeita limites', () => {
  const bounds = { minMidi: 40, maxMidi: 80 }
  const window = fitPitchWindow(60, 24, bounds)
  assert.equal(window.maxMidi - window.minMidi + 1, 24)
  assert.ok(window.minMidi >= bounds.minMidi)
  assert.ok(window.maxMidi <= bounds.maxMidi)
  assert.ok(window.minMidi <= 60 && window.maxMidi >= 60)

  const low = fitPitchWindow(0, 12, bounds)
  assert.equal(low.minMidi, bounds.minMidi)
  assert.equal(low.maxMidi, bounds.minMidi + 11)

  assert.deepEqual(fitPitchWindow(60, null, bounds), bounds)
  assert.deepEqual(fitPitchWindow(60, 200, bounds), bounds)
})

test('navegação vertical preserva o tamanho e não sai dos limites', () => {
  const bounds = { minMidi: 40, maxMidi: 80 }
  const window = { minMidi: 50, maxMidi: 61 }
  assert.deepEqual(panPitchWindow(window, 4, bounds), { minMidi: 54, maxMidi: 65 })
  assert.deepEqual(panPitchWindow(window, -40, bounds), { minMidi: 40, maxMidi: 51 })
  assert.deepEqual(panPitchWindow(window, 90, bounds), { minMidi: 69, maxMidi: 80 })

  assert.deepEqual(clampPitchWindow({ minMidi: 10, maxMidi: 21 }, bounds), {
    minMidi: 40,
    maxMidi: 51,
  })
  assert.deepEqual(clampPitchWindow({ minMidi: 90, maxMidi: 101 }, bounds), {
    minMidi: 69,
    maxMidi: 80,
  })
})

test('centraliza a janela no playhead ao trocar o zoom horizontal', () => {
  assert.equal(zoomWindowStart(0, 30, 10, 100, 300), 95)
  assert.equal(zoomWindowStart(0, 30, 10, 2, 300), 0)
  assert.equal(zoomWindowStart(100, 30, 10, 290, 300), 285)
  assert.equal(zoomWindowStart(0, 30, 60, null, 300), 0)
  assert.equal(pitchWindowCenter({ minMidi: 48, maxMidi: 60 }), 54)
})

test('associa camadas e vereditos pelos IDs, não pela posição', () => {
  const layers = buildComparisonLayers(comparisonResult())

  assert.equal(layers.referenceNotes.length, 3)
  assert.equal(layers.executionNotes.length, 2)

  const reference = layers.referenceNotes.find((note) => note.sourceId === 'ref-a')
  assert.equal(reference?.layer, 'reference')
  assert.equal(reference?.verdict, 'correct')
  assert.equal(reference?.id, 'reference-ref-a')

  const missed = layers.referenceNotes.find((note) => note.sourceId === 'ref-missed')
  assert.equal(missed?.verdict, 'missed')
  assert.equal(missed?.dashed, true)

  const sharp = layers.referenceNotes.find((note) => note.sourceId === 'ref-b')
  assert.equal(sharp?.verdict, 'sharp')

  const execution = layers.executionNotes.find((note) => note.sourceId === 'take-a')
  assert.equal(execution?.layer, 'identified')
  assert.equal(execution?.verdict, 'correct')

  const extra = layers.executionNotes.find((note) => note.sourceId === 'take-extra')
  assert.equal(extra?.verdict, 'extra')
})

test('monta detalhe da seleção pelo ID em qualquer lado', () => {
  const index = indexComparison(comparisonResult())

  const fromReference = describeSelection(index, 'reference', 'ref-a')
  assert.equal(fromReference?.reference?.id, 'ref-a')
  assert.equal(fromReference?.execution?.id, 'take-a')
  assert.equal(fromReference?.assessment?.verdict, 'correct')

  const fromExecution = describeSelection(index, 'identified', 'take-a')
  assert.equal(fromExecution?.reference?.id, 'ref-a')
  assert.equal(fromExecution?.execution?.id, 'take-a')

  const missed = describeSelection(index, 'reference', 'ref-missed')
  assert.equal(missed?.execution, null)
  assert.equal(missed?.assessment?.verdict, 'missed')

  const extra = describeSelection(index, 'identified', 'take-extra')
  assert.equal(extra?.reference, null)
  assert.equal(extra?.assessment?.verdict, 'extra')

  assert.equal(describeSelection(index, 'reference', 'desconhecida'), null)
})

test('localiza blocos por ponto e por tempo', () => {
  const layout = createPianoRollLayout(600, 240, 0, 10, { minMidi: 48, maxMidi: 72 })
  const note = {
    id: 'n1',
    midi: 60,
    startSeconds: 2,
    endSeconds: 4,
    layer: 'identified',
  }
  const rect = noteRect(note, layout)
  assert.ok(rect.width > 0 && rect.height > 0)
  assert.equal(noteAtPoint([note], layout, rect.x + 1, rect.y + 1)?.id, 'n1')
  assert.equal(noteAtPoint([note], layout, rect.x - 4, rect.y + 1), null)
  assert.equal(noteAtTime([note], 3)?.id, 'n1')
  assert.equal(noteAtTime([note], 5), null)
})

test('readout usa a nota de referência vigente e limpa a lacuna', () => {
  const layers = buildComparisonLayers(comparisonResult())

  assert.equal(noteAtTime(layers.referenceNotes, 0.25)?.sourceId, 'ref-a')
  assert.equal(noteAtTime(layers.referenceNotes, 0.75)?.sourceId, 'ref-b')
  assert.equal(noteAtTime(layers.referenceNotes, 1.25)?.sourceId, 'ref-missed')
  assert.equal(noteAtTime(layers.referenceNotes, 1.75), null)

  assert.equal(formatDurationDelta(1), '0%')
  assert.equal(formatDurationDelta(1.5), '+50%')
  assert.equal(formatDurationDelta(0.8), '-20%')
  assert.equal(formatDurationDelta(null), '—')
  assert.equal(formatTimeRange(1.234, 2.345), '1.23–2.35 s')
  assert.equal(formatTimeRange(null, 2), '—')
})

test('reconstrói as camadas ao trocar a referência sem reutilizar IDs antigos', () => {
  const first = buildComparisonLayers(comparisonResult())
  const next = comparisonResult()
  next.reference_notes = [
    {
      ...next.reference_notes[0],
      id: 'ref-z',
      midi: 67,
      name: 'G',
      start_seconds: 3,
      end_seconds: 3.5,
    },
  ]
  next.user_notes = [
    {
      ...next.user_notes[0],
      id: 'take-z',
      midi: 67,
      name: 'G',
      start_seconds: 3,
      end_seconds: 3.5,
    },
  ]
  next.assessments = [
    {
      ...next.assessments[0],
      reference_note_id: 'ref-z',
      user_note_id: 'take-z',
      reference_midi: 67,
      user_midi: 67,
      reference_start_seconds: 3,
      reference_end_seconds: 3.5,
      user_start_seconds: 3,
      user_end_seconds: 3.5,
    },
  ]

  const second = buildComparisonLayers(next)
  assert.deepEqual(
    second.referenceNotes.map((note) => note.sourceId),
    ['ref-z'],
  )
  assert.deepEqual(
    second.executionNotes.map((note) => note.sourceId),
    ['take-z'],
  )
  assert.equal(describeSelection(first.index, 'identified', 'take-z'), null)
  assert.equal(describeSelection(second.index, 'identified', 'take-a'), null)
  assert.equal(
    describeSelection(second.index, 'reference', 'ref-z')?.assessment?.verdict,
    'correct',
  )
})
