import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  clampViewStart,
  createPianoRollLayout,
  defaultWindowSeconds,
  followPlayhead,
  formatRollTime,
  midiToNoteLabel,
  rollRange,
  sourceTone,
  timeTicks,
  visibleNotes,
  zoomOptions,
} from '../src/features/library/pianoRollModel.ts'
import {
  buildComparisonOverlay,
  formatCents,
  formatPercent,
  formatScore,
  formatSignedSeconds,
  noteLabel,
} from '../src/features/library/comparisonFormat.ts'

test('calcula a faixa vertical com margem e largura mínima', () => {
  assert.deepEqual(rollRange([]), { minMidi: 55, maxMidi: 72 })

  const range = rollRange([
    { id: 'a', midi: 60, startSeconds: 0, endSeconds: 1 },
    { id: 'b', midi: 64, startSeconds: 1, endSeconds: 2 },
  ])
  assert.ok(range.minMidi <= 60)
  assert.ok(range.maxMidi >= 64)
  assert.ok(range.maxMidi - range.minMidi + 1 >= 12)

  assert.deepEqual(rollRange([{ id: 'low', midi: 0, startSeconds: 0, endSeconds: 1 }]), {
    minMidi: 0,
    maxMidi: 11,
  })
})

test('gera marcas de tempo redondas dentro da janela', () => {
  assert.deepEqual(timeTicks(0, 10), [0, 2, 4, 6, 8, 10])
  assert.deepEqual(timeTicks(3, 13, 5), [4, 6, 8, 10, 12])
  assert.deepEqual(timeTicks(50, 60), [50, 52, 54, 56, 58, 60])
})

test('limita o deslocamento da janela à duração', () => {
  assert.equal(clampViewStart(-5, 20, 100), 0)
  assert.equal(clampViewStart(50, 20, 100), 50)
  assert.equal(clampViewStart(90, 20, 100), 80)
  assert.equal(clampViewStart(10, 20, 10), 0)
})

test('recentraliza o playhead só ao cruzar as margens', () => {
  assert.equal(followPlayhead(0, 20, 2, 100), 0)
  assert.equal(followPlayhead(0, 20, 10, 100), 0)
  assert.equal(followPlayhead(0, 20, 18, 100), 8)
  assert.equal(followPlayhead(0, 20, 50, 100), 40)
  assert.equal(followPlayhead(0, 100, 50, 100), 0)
})

test('oferece opções de zoom coerentes com a duração', () => {
  assert.deepEqual(zoomOptions(30), [4, 8, 15, 30])
  assert.deepEqual(zoomOptions(5), [4, 5])
  assert.deepEqual(zoomOptions(3), [3])
  assert.equal(defaultWindowSeconds(10), 10)
  assert.equal(defaultWindowSeconds(300), 30)
})

test('mapeia origem das notas para tons do piano roll', () => {
  assert.equal(sourceTone('midi_import'), 'source_midi')
  assert.equal(sourceTone('audio_extraction'), 'source_extraction')
  assert.equal(sourceTone('manual'), 'source_manual')
  assert.equal(sourceTone('external'), 'source_external')
  assert.equal(sourceTone('desconhecido'), 'source_extraction')
})

test('constrói layout e converte coordenadas', () => {
  const layout = createPianoRollLayout(600, 240, 0, 10, { minMidi: 48, maxMidi: 72 })
  assert.equal(layout.startSeconds, 0)
  assert.equal(layout.endSeconds, 10)
  assert.ok(layout.plotWidth > 0)
  assert.ok(layout.plotHeight > 0)
  assert.ok(layout.rowHeight > 0)
})

test('filtra notas visíveis e formata tempo', () => {
  const notes = [
    { id: 'a', midi: 60, startSeconds: 0, endSeconds: 1 },
    { id: 'b', midi: 62, startSeconds: 5, endSeconds: 6 },
  ]
  assert.deepEqual(
    visibleNotes(notes, 4, 7).map((note) => note.id),
    ['b'],
  )
  assert.equal(formatRollTime(0), '0:00')
  assert.equal(formatRollTime(65), '1:05')
  assert.equal(midiToNoteLabel(60), 'C4')
  assert.equal(midiToNoteLabel(61), 'C♯4')
})

test('monta a sobreposição de referência e execução por veredito', () => {
  const result = {
    assessments: [
      { reference_note_id: 'r1', user_note_id: 'u1', verdict: 'correct' },
      { reference_note_id: 'r2', user_note_id: null, verdict: 'missed' },
      { reference_note_id: null, user_note_id: 'u2', verdict: 'extra' },
    ],
    reference_notes: [
      { id: 'r1', midi: 60, start_seconds: 0, end_seconds: 0.5 },
      { id: 'r2', midi: 62, start_seconds: 0.5, end_seconds: 1 },
    ],
    user_notes: [
      { id: 'u1', midi: 60, start_seconds: 0, end_seconds: 0.5 },
      { id: 'u2', midi: 65, start_seconds: 1, end_seconds: 1.5 },
    ],
  }

  const overlay = buildComparisonOverlay(result)

  assert.deepEqual(overlay, [
    {
      id: 'reference-r1',
      midi: 60,
      startSeconds: 0,
      endSeconds: 0.5,
      tone: 'reference',
      dashed: false,
    },
    {
      id: 'reference-r2',
      midi: 62,
      startSeconds: 0.5,
      endSeconds: 1,
      tone: 'missed',
      dashed: true,
    },
    {
      id: 'execution-u1',
      midi: 60,
      startSeconds: 0,
      endSeconds: 0.5,
      tone: 'correct',
    },
    {
      id: 'execution-u2',
      midi: 65,
      startSeconds: 1,
      endSeconds: 1.5,
      tone: 'extra',
    },
  ])
})

test('formata métricas e rótulos de nota', () => {
  assert.equal(formatScore(83.456), '83.5%')
  assert.equal(formatPercent(0.756), '76%')
  assert.equal(formatCents(12.4), '+12 ¢')
  assert.equal(formatCents(-3), '-3 ¢')
  assert.equal(formatCents(null), '—')
  assert.equal(formatSignedSeconds(-0.25), '-0.25 s')
  assert.equal(formatSignedSeconds(0.5), '+0.50 s')
  assert.equal(noteLabel(60), 'C4')
  assert.equal(noteLabel(null), '—')
})
